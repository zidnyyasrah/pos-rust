//! Stock documents: purchases (beli), repacking (kemas), counts (hitung) and
//! throwing away (buang). Every change to stock also goes through batches, so
//! the oldest goods leave first and expiry dates stay known.
//!
//! Rule kept everywhere: the batches of a product add up to its stock, or to
//! nothing when stock is negative.
use crate::db::{Res, now};
use crate::sell::{MAX, Product, find};
use crate::{Fail, bad};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Deserialize;
use serde_json::{Value, json};

/// What caused a change: a sale or a stock document.
#[derive(Clone, Copy)]
pub enum By {
    Sale(i64),
    Doc(i64),
}
impl By {
    fn ids(self) -> (Option<i64>, Option<i64>) {
        match self {
            By::Sale(id) => (Some(id), None),
            By::Doc(id) => (None, Some(id)),
        }
    }
}

/// Prices are per piece, or per 1000 grams.
fn per(p: &Product) -> i64 {
    if p.kind == "curah" { 1000 } else { 1 }
}
pub fn value(p: &Product, qty: i64) -> i64 {
    let (n, d) = (p.cost as i128 * qty as i128, per(p) as i128);
    ((n + d / 2) / d) as i64
}

/// New average cost after `qty` arrives for `total`. Stock of unknown cost is left out.
pub fn average(p: &Product, qty: i64, total: i64) -> i64 {
    let old = if p.cost == 0 { 0 } else { p.stock.max(0) as i128 };
    let n = old + qty as i128;
    ((old * p.cost as i128 + total as i128 * per(p) as i128 + n / 2) / n) as i64
}

pub fn log(t: &Transaction, id: i64, qty: i64, reason: &str, by: Option<By>) -> Res<()> {
    let (sale, doc) = by.map_or((None, None), By::ids);
    t.prepare_cached("INSERT INTO stock_moves (product_id,at,qty,reason,sale_id,doc_id) VALUES (?1,?2,?3,?4,?5,?6)")?
        .execute(params![id, now(), qty, reason, sale, doc])?;
    Ok(())
}

/// Uses up batches: undated ones first (they were here before dates were kept),
/// then the nearest expiry. Returns the nearest expiry date it touched.
fn drain(t: &Transaction, id: i64, mut qty: i64, by: Option<By>) -> Res<Option<String>> {
    let rows: Vec<(i64, i64, Option<String>)> = t
        .prepare_cached("SELECT id,left,expires FROM batches WHERE product_id=?1 AND left>0 ORDER BY expires IS NOT NULL, expires, id")?
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<Res<_>>()?;
    let mut soonest = None;
    for (batch, left, expires) in rows {
        if qty == 0 {
            break;
        }
        let n = left.min(qty);
        qty -= n;
        use_batch(t, batch, n, by)?;
        soonest = soonest.or(expires);
    }
    Ok(soonest)
}
fn use_batch(t: &Transaction, batch: i64, n: i64, by: Option<By>) -> Res<()> {
    t.prepare_cached("UPDATE batches SET left=left-?2 WHERE id=?1")?.execute([batch, n])?;
    if let Some(by) = by {
        let (sale, doc) = by.ids();
        t.prepare_cached("INSERT INTO batch_moves (batch_id,qty,sale_id,doc_id) VALUES (?1,?2,?3,?4)")?.execute(params![batch, n, sale, doc])?;
    }
    Ok(())
}

/// Brings batches back in line with products.stock.
pub fn settle(t: &Transaction, id: i64) -> Res<()> {
    let gap: i64 = t
        .prepare_cached("SELECT MAX(stock,0)-(SELECT COALESCE(SUM(left),0) FROM batches WHERE product_id=?1 AND left>0) FROM products WHERE id=?1")?
        .query_row([id], |r| r.get(0))?;
    if gap > 0 {
        t.prepare_cached("INSERT INTO batches (product_id,at,qty,left) VALUES (?1,?2,?3,?3)")?.execute([id, now(), gap])?;
    } else if gap < 0 {
        drain(t, id, -gap, None)?;
    }
    Ok(())
}

pub fn take(t: &Transaction, id: i64, qty: i64, reason: &str, by: By) -> Res<Option<String>> {
    let soonest = drain(t, id, qty, Some(by))?;
    t.prepare_cached("UPDATE products SET stock=stock-?2 WHERE id=?1")?.execute([id, qty])?;
    log(t, id, -qty, reason, Some(by))?;
    Ok(soonest)
}

/// Undoes `take` for one product, into the batches it came from.
pub fn give_back(t: &Transaction, id: i64, qty: i64, reason: &str, by: By) -> Res<()> {
    let (sale, doc) = by.ids();
    t.execute(
        "UPDATE batches SET left=left+COALESCE((SELECT SUM(qty) FROM batch_moves WHERE batch_id=batches.id AND (sale_id=?2 OR doc_id=?3)),0) WHERE product_id=?1",
        params![id, sale, doc],
    )?;
    t.execute(
        "DELETE FROM batch_moves WHERE (sale_id=?2 OR doc_id=?3) AND batch_id IN (SELECT id FROM batches WHERE product_id=?1)",
        params![id, sale, doc],
    )?;
    t.execute("UPDATE products SET stock=stock+?2 WHERE id=?1", [id, qty])?;
    log(t, id, qty, reason, Some(by))?;
    settle(t, id)
}

struct Line<'a> {
    p: &'a Product,
    qty: i64,
    total: i64,
    expires: Option<&'a str>,
    cost_after: i64,
    batch: Option<i64>,
}
fn write_line(t: &Transaction, doc: i64, l: Line) -> Res<()> {
    t.execute(
        "INSERT INTO stock_doc_lines (doc_id,product_id,name,qty,total,expires,cost_before,cost_after,batch_id) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![doc, l.p.id, l.p.name, l.qty, l.total, l.expires, l.p.cost, l.cost_after, l.batch],
    )?;
    Ok(())
}

/// Goods arriving: a new batch, more stock and, when `average_in`, a new average cost.
fn put(t: &Transaction, doc: i64, p: &Product, qty: i64, total: i64, expires: Option<&str>, reason: &str, average_in: bool) -> Res<()> {
    t.execute("INSERT INTO batches (product_id,doc_id,at,qty,left,expires) VALUES (?1,?2,?3,?4,?4,?5)", params![p.id, doc, now(), qty, expires])?;
    let batch = t.last_insert_rowid();
    let cost_after = if average_in { average(p, qty, total) } else { p.cost };
    t.execute("UPDATE products SET stock=stock+?2,cost=?3 WHERE id=?1", [p.id, qty, cost_after])?;
    log(t, p.id, qty, reason, Some(By::Doc(doc)))?;
    write_line(t, doc, Line { p, qty, total, expires, cost_after, batch: Some(batch) })?;
    settle(t, p.id)
}
fn take_line(t: &Transaction, doc: i64, p: &Product, qty: i64, reason: &str) -> Res<Option<String>> {
    let soonest = take(t, p.id, qty, reason, By::Doc(doc))?;
    write_line(t, doc, Line { p, qty: -qty, total: -value(p, qty), expires: soonest.as_deref(), cost_after: p.cost, batch: None })?;
    Ok(soonest)
}

/// Starts a document, or finds the one already saved under this key.
fn doc(t: &Transaction, key: &str, kind: &str, supplier: &str) -> Result<Result<i64, i64>, Fail> {
    if key.len() < 8 {
        return Err(bad("Permintaan tidak lengkap"));
    }
    if let Some(id) = t.query_row("SELECT id FROM stock_docs WHERE key=?1", [key], |r| r.get(0)).optional()? {
        return Ok(Err(id));
    }
    t.execute("INSERT INTO stock_docs (key,kind,at,supplier) VALUES (?1,?2,?3,?4)", params![key, kind, now(), supplier.trim()])?;
    Ok(Ok(t.last_insert_rowid()))
}
fn need(t: &Transaction, id: i64) -> Result<Product, Fail> {
    find(t, id)?.ok_or_else(|| bad("Ada barang yang sudah dihapus dari daftar"))
}
fn date(s: &Option<String>) -> Result<Option<&str>, Fail> {
    match s.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(d) if d.len() == 10 && d.parse::<chrono::NaiveDate>().is_ok() => Ok(Some(d)),
        Some(_) => Err(bad("Tanggal kedaluwarsa salah")),
        None => Ok(None),
    }
}

#[derive(Deserialize, Clone)]
pub struct BuyLine {
    pub id: i64,
    pub qty: i64,
    pub total: i64,
    pub expires: Option<String>,
}
#[derive(Deserialize, Clone)]
pub struct Buy {
    pub key: String,
    pub supplier: String,
    pub lines: Vec<BuyLine>,
}
pub fn buy(c: &mut Connection, b: Buy) -> Result<i64, Fail> {
    let t = c.transaction()?;
    let id = match doc(&t, &b.key, "beli", &b.supplier)? {
        Ok(id) => id,
        Err(old) => return Ok(old),
    };
    if b.lines.is_empty() {
        return Err(bad("Belum ada barang"));
    }
    for l in &b.lines {
        let p = need(&t, l.id)?;
        if !(1..=MAX).contains(&l.qty) || !(0..=MAX).contains(&l.total) {
            return Err(bad(format!("Jumlah atau harga {} tidak masuk akal", p.name)));
        }
        // A price left open says nothing about the cost.
        put(&t, id, &p, l.qty, l.total, date(&l.expires)?, "beli", l.total > 0)?;
    }
    finish(&t, id, 0)?;
    t.commit()?;
    Ok(id)
}
fn finish(t: &Transaction, id: i64, loss: i64) -> Res<()> {
    t.execute("UPDATE stock_docs SET loss=?2,total=(SELECT COALESCE(SUM(total),0) FROM stock_doc_lines WHERE doc_id=?1) WHERE id=?1", [id, loss])?;
    Ok(())
}

#[derive(Deserialize, Clone)]
pub struct PackLine {
    pub id: i64,
    pub qty: i64,
}
#[derive(Deserialize, Clone)]
pub struct Repack {
    pub key: String,
    pub from: i64,
    /// Grams for loose goods, pieces for sacks.
    pub used: i64,
    pub lines: Vec<PackLine>,
}
fn grams(p: &Product, qty: i64) -> Result<i64, Fail> {
    match p.kind.as_str() {
        "curah" => Ok(qty),
        _ if p.grams > 0 => Ok(p.grams * qty),
        _ => Err(bad(format!("Isi bersih {} belum diisi. Lengkapi di halaman Barang.", p.name))),
    }
}
pub fn repack(c: &mut Connection, r: Repack) -> Result<i64, Fail> {
    let t = c.transaction()?;
    let id = match doc(&t, &r.key, "kemas", "")? {
        Ok(id) => id,
        Err(old) => return Ok(old),
    };
    let from = need(&t, r.from)?;
    if !(1..=MAX).contains(&r.used) || r.lines.is_empty() || r.lines.iter().any(|l| !(1..=1_000_000).contains(&l.qty)) {
        return Err(bad("Isi jumlah yang dibuka dan hasil kemasannya"));
    }
    if r.used > from.stock {
        return Err(bad(format!("Stok {} yang tercatat tidak cukup. Catat pembeliannya atau hitung stok dulu.", from.name)));
    }
    let opened = grams(&from, r.used)?;
    let mut made = Vec::new();
    for l in &r.lines {
        let p = need(&t, l.id)?;
        if p.id == from.id || made.iter().any(|(q, ..): &(Product, i64, i64)| q.id == p.id) {
            return Err(bad(format!("{} dipilih dua kali", p.name)));
        }
        let g = grams(&p, l.qty)?;
        made.push((p, l.qty, g));
    }
    let packed: i64 = made.iter().map(|m| m.2).sum();
    if packed > opened {
        return Err(bad("Hasil kemasan lebih berat dari yang dibuka"));
    }
    // What was lost is paid for by the packs that remain.
    let worth = value(&from, r.used);
    let expires = take_line(&t, id, &from, r.used, "kemas")?;
    let (mut weight_left, mut worth_left) = (packed as i128, worth as i128);
    for (p, qty, g) in &made {
        let share = worth_left * *g as i128 / weight_left;
        weight_left -= *g as i128;
        worth_left -= share;
        // Repacking goods of unknown cost must not make the packs look free.
        put(&t, id, p, *qty, share as i64, expires.as_deref(), "kemas", from.cost > 0)?;
    }
    finish(&t, id, opened - packed)?;
    t.commit()?;
    Ok(id)
}

#[derive(Deserialize, Clone)]
pub struct CountLine {
    pub id: i64,
    pub counted: i64,
    /// Milliseconds since it was counted. Goods that moved after that are kept.
    pub ago: i64,
}
#[derive(Deserialize, Clone)]
pub struct Count {
    pub key: String,
    pub lines: Vec<CountLine>,
}
pub fn count(c: &mut Connection, x: Count) -> Result<i64, Fail> {
    let t = c.transaction()?;
    let id = match doc(&t, &x.key, "hitung", "")? {
        Ok(id) => id,
        Err(old) => return Ok(old),
    };
    let started = now();
    if x.lines.is_empty() {
        return Err(bad("Belum ada barang yang dihitung"));
    }
    for l in &x.lines {
        let p = need(&t, l.id)?;
        if !(0..=MAX).contains(&l.counted) || l.ago < 0 {
            return Err(bad(format!("Hasil hitung {} tidak masuk akal", p.name)));
        }
        let moved: i64 = t
            .prepare_cached("SELECT COALESCE(SUM(qty),0) FROM stock_moves WHERE product_id=?1 AND at>?2")?
            .query_row(params![p.id, started - l.ago], |r| r.get(0))?;
        match l.counted - (p.stock - moved) {
            0 => write_line(&t, id, Line { p: &p, qty: 0, total: 0, expires: None, cost_after: p.cost, batch: None })?,
            d if d > 0 => put(&t, id, &p, d, value(&p, d), None, "hitung", false)?,
            d => drop(take_line(&t, id, &p, -d, "hitung")?),
        }
    }
    finish(&t, id, 0)?;
    t.commit()?;
    Ok(id)
}

/// Throws away what is left of one batch.
pub fn discard(c: &mut Connection, key: &str, batch: i64) -> Result<i64, Fail> {
    let t = c.transaction()?;
    let id = match doc(&t, key, "buang", "")? {
        Ok(id) => id,
        Err(old) => return Ok(old),
    };
    let (product, left, expires): (i64, i64, Option<String>) = t
        .query_row("SELECT product_id,left,expires FROM batches WHERE id=?1 AND left>0", [batch], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?
        .ok_or_else(|| bad("Barang ini sudah habis"))?;
    let p = need(&t, product)?;
    use_batch(&t, batch, left, Some(By::Doc(id)))?;
    t.execute("UPDATE products SET stock=stock-?2 WHERE id=?1", [product, left])?;
    log(&t, product, -left, "buang", Some(By::Doc(id)))?;
    write_line(&t, id, Line { p: &p, qty: -left, total: -value(&p, left), expires: expires.as_deref(), cost_after: p.cost, batch: None })?;
    finish(&t, id, 0)?;
    t.commit()?;
    Ok(id)
}

/// Undoes a whole document, as long as none of the goods it brought in have left.
pub fn cancel(c: &mut Connection, id: i64) -> Result<(), Fail> {
    let t = c.transaction()?;
    if t.execute("UPDATE stock_docs SET voided_at=?2 WHERE id=?1 AND voided_at IS NULL", [id, now()])? == 0 {
        return Err(bad("Catatan tidak ada atau sudah dibatalkan"));
    }
    type Row = (i64, String, i64, i64, i64, Option<i64>);
    let lines: Vec<Row> = t
        .prepare("SELECT product_id,name,qty,cost_before,cost_after,batch_id FROM stock_doc_lines WHERE doc_id=?1 ORDER BY rowid DESC")?
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?
        .collect::<Res<_>>()?;
    for (p, name, qty, before, after, batch) in lines {
        if let Some(batch) = batch {
            if t.execute("UPDATE batches SET left=0 WHERE id=?1 AND left=?2", [batch, qty])? == 0 {
                return Err(bad(format!("{name} dari catatan ini sudah ada yang keluar. Perbaiki lewat Hitung stok.")));
            }
            t.execute("UPDATE products SET stock=stock-?2 WHERE id=?1", [p, qty])?;
            log(&t, p, -qty, "batal", Some(By::Doc(id)))?;
            settle(&t, p)?;
        } else if qty < 0 {
            give_back(&t, p, -qty, "batal", By::Doc(id))?;
        }
        // Only when nothing has changed the cost since.
        t.execute("UPDATE products SET cost=?2 WHERE id=?1 AND cost=?3", [p, before, after])?;
    }
    t.commit()?;
    Ok(())
}

/// Notes who saved or cancelled a document.
pub fn sign(c: &Connection, id: i64, user: i64, cancelled: bool) -> Res<()> {
    let col = if cancelled { "void_by" } else { "user_id" };
    c.execute(&format!("UPDATE stock_docs SET {col}=?2 WHERE id=?1 AND {col} IS NULL"), [id, user])?;
    Ok(())
}

pub fn docs(c: &Connection, kind: &str) -> Res<Vec<Value>> {
    let mut lines = c.prepare(
        "SELECT l.product_id,l.name,l.qty,l.total,l.expires,p.kind,p.unit FROM stock_doc_lines l JOIN products p ON p.id=l.product_id WHERE l.doc_id=?1 ORDER BY l.rowid",
    )?;
    let heads: Vec<(i64, i64, String, i64, i64, Option<i64>, Option<String>)> = c
        .prepare("SELECT d.id,at,supplier,total,loss,voided_at,u.name FROM stock_docs d LEFT JOIN users u ON u.id=d.user_id WHERE kind=?1 ORDER BY d.id DESC LIMIT 100")?
        .query_map([kind], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)))?
        .collect::<Res<_>>()?;
    heads
        .into_iter()
        .map(|(id, at, supplier, total, loss, voided, by)| {
            let l: Vec<Value> = lines
                .query_map([id], |r| {
                    Ok(json!({"id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?, "qty": r.get::<_, i64>(2)?, "total": r.get::<_, i64>(3)?,
                        "expires": r.get::<_, Option<String>>(4)?, "kind": r.get::<_, String>(5)?, "unit": r.get::<_, String>(6)?}))
                })?
                .collect::<Res<_>>()?;
            Ok(json!({"id": id, "at": at, "supplier": supplier, "total": total, "loss": loss, "voided_at": voided, "by": by, "lines": l}))
        })
        .collect()
}

const DAY: i64 = 86_400_000;

/// What to reorder and what is about to expire.
pub fn alerts(c: &Connection, today: chrono::NaiveDate, warn_days: i64) -> Res<Value> {
    let now = now();
    // A shop that opened last week has no month of sales to average over.
    let first: Option<i64> = c.query_row("SELECT MIN(at) FROM sales", [], |r| r.get(0))?;
    let days = first.map_or(28, |f| (now - f) / DAY + 1).clamp(7, 28);
    let low: Vec<Value> = c
        .prepare(
            "WITH sold AS (SELECT l.product_id id, SUM(l.qty) n FROM sale_lines l JOIN sales s ON s.id=l.sale_id
                           WHERE s.at>=?1 AND s.voided_at IS NULL GROUP BY 1)
             SELECT p.id, COALESCE(sold.n,0) FROM products p LEFT JOIN sold ON sold.id=p.id WHERE p.active=1",
        )?
        .query_map([now - days * DAY], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?
        .collect::<Res<Vec<_>>>()?
        .into_iter()
        .filter_map(|(id, sold)| Some((find(c, id).ok()??, sold)))
        // The owner's minimum decides; without one, less than a week of sales is low.
        .filter(|(p, sold)| if p.min_stock > 0 { p.stock <= p.min_stock } else { p.stock <= 0 || p.stock * days < sold * 7 })
        .map(|(p, sold)| json!({"id": p.id, "week": (sold * 7 + days / 2) / days, "days": (sold > 0).then(|| p.stock.max(0) * days / sold)}))
        .collect();
    let limit = (today + chrono::Days::new(warn_days.clamp(0, 3650) as u64)).to_string();
    let expiring: Vec<Value> = c
        .prepare("SELECT b.id,b.product_id,b.left,b.expires FROM batches b JOIN products p ON p.id=b.product_id WHERE b.left>0 AND b.expires<=?1 AND p.active=1 ORDER BY b.expires,p.name")?
        .query_map([limit], |r| Ok(json!({"batch": r.get::<_, i64>(0)?, "id": r.get::<_, i64>(1)?, "left": r.get::<_, i64>(2)?, "expires": r.get::<_, String>(3)?})))?
        .collect::<Res<_>>()?;
    Ok(json!({"low": low, "expiring": expiring}))
}
