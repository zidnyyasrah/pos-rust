//! Reports, recipe bundles and label printing.
use crate::db::{self, Res, Shop};
use crate::sell::{find, num};
use crate::{Fail, bad};
use chrono::NaiveDate;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// Rows between two moments, as objects with the given names.
pub fn rows(c: &Connection, sql: &str, span: &[i64; 2], names: &[&str]) -> Res<Vec<Value>> {
    c.prepare(sql)?
        .query_map(*span, |r| {
            let mut o = serde_json::Map::new();
            for (i, n) in names.iter().enumerate() {
                let v = match r.get_ref(i)? {
                    rusqlite::types::ValueRef::Integer(n) => n.into(),
                    rusqlite::types::ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned().into(),
                    _ => Value::Null,
                };
                o.insert((*n).into(), v);
            }
            Ok(Value::Object(o))
        })?
        .collect()
}

/// What sells most often this month, for a shortcut on the sell screen.
pub fn popular(c: &Connection) -> Result<Vec<i64>, Fail> {
    let since = db::now() - 30 * 86_400_000;
    Ok(c.prepare("SELECT l.product_id FROM sale_lines l JOIN sales s ON s.id=l.sale_id WHERE s.at>=?1 AND s.voided_at IS NULL GROUP BY 1 ORDER BY COUNT(*) DESC,1 LIMIT 24")?
        .query_map([since], |r| r.get(0))?
        .collect::<Res<_>>()?)
}

/// Where the period before this one stops: while today is not over, at the same
/// time of day, or every morning would look like a bad day.
pub fn earlier_end(from: NaiveDate, to: NaiveDate, now: i64) -> i64 {
    let (start, end) = (db::day_start(from), db::day_start(to + chrono::Days::new(1)));
    if (start..end).contains(&now) { start - (end - now) } else { start }
}

/// Sales between two local days, both included. Voided sales are left out.
pub fn report(c: &Connection, from: NaiveDate, to: NaiveDate) -> Result<Value, Fail> {
    let days = (to - from).num_days() + 1;
    if !(1..=3660).contains(&days) {
        return Err(bad("Rentang tanggal salah"));
    }
    let after = |d: NaiveDate| db::day_start(d + chrono::Days::new(1));
    let span = [db::day_start(from), after(to)];
    let rows = |sql: &str, names: &[&str]| rows(c, sql, &span, names);
    const LIVE: &str = "s.at>=?1 AND s.at<?2 AND s.voided_at IS NULL";
    let total = |from: i64, to: i64| -> Res<(i64, i64)> {
        c.query_row(&format!("SELECT COALESCE(SUM(total),0),COUNT(*) FROM sales s WHERE {LIVE}"), params![from, to], |r| Ok((r.get(0)?, r.get(1)?)))
    };
    let (sold, count) = total(span[0], span[1])?;
    let earlier = from - chrono::Days::new(days as u64);
    let (before, _) = total(db::day_start(earlier), earlier_end(from, to, db::now()))?;
    let one = |sql: &str| -> Res<i64> { c.query_row(sql, span, |r| r.get(0)) };
    Ok(json!({
        "total": sold, "count": count, "before": before,
        "discount": one(&format!("SELECT COALESCE(SUM(s.discount),0)+COALESCE(SUM((SELECT SUM(disc) FROM sale_lines WHERE sale_id=s.id)),0) FROM sales s WHERE {LIVE}"))?,
        "voided": one("SELECT COUNT(*) FROM sales s WHERE s.at>=?1 AND s.at<?2 AND s.voided_at IS NOT NULL")?,
        "bought": one("SELECT COALESCE(SUM(total),0) FROM stock_docs WHERE kind='beli' AND voided_at IS NULL AND at>=?1 AND at<?2")?,
        "days": rows(&format!("SELECT date(s.at/1000,'unixepoch','localtime') d,SUM(s.total),COUNT(*) FROM sales s WHERE {LIVE} GROUP BY 1 ORDER BY 1"), &["day", "total", "count"])?,
        "hours": rows(&format!("SELECT CAST(strftime('%H',s.at/1000,'unixepoch','localtime') AS INTEGER),SUM(s.total),COUNT(*) FROM sales s WHERE {LIVE} GROUP BY 1 ORDER BY 1"), &["hour", "total", "count"])?,
        "methods": rows(&format!("SELECT s.method,SUM(s.total),COUNT(*) FROM sales s WHERE {LIVE} GROUP BY 1 ORDER BY 2 DESC"), &["name", "total", "count"])?,
        "cashiers": rows(&format!("SELECT COALESCE(u.name,h.cashier),SUM(s.total),COUNT(*) FROM sales s JOIN shifts h ON h.id=s.shift_id LEFT JOIN users u ON u.id=s.user_id WHERE {LIVE} GROUP BY 1 ORDER BY 2 DESC"), &["name", "total", "count"])?,
        "cats": rows(&format!("SELECT p.cat,SUM(l.total),COUNT(DISTINCT s.id) FROM sale_lines l JOIN sales s ON s.id=l.sale_id JOIN products p ON p.id=l.product_id WHERE {LIVE} GROUP BY 1 ORDER BY 2 DESC"), &["name", "total", "count"])?,
        "products": rows(&format!("SELECT p.id,p.name,p.kind,p.unit,SUM(l.qty),SUM(l.total),COUNT(DISTINCT s.id) FROM sale_lines l JOIN sales s ON s.id=l.sale_id JOIN products p ON p.id=l.product_id WHERE {LIVE} GROUP BY p.id ORDER BY 6 DESC,2"), &["id", "name", "kind", "unit", "qty", "total", "count"])?,
    }))
}

#[derive(Serialize, Deserialize)]
pub struct Part {
    pub id: i64,
    pub qty: i64,
}
#[derive(Serialize, Deserialize)]
pub struct Bundle {
    #[serde(default)]
    pub id: i64,
    pub name: String,
    pub lines: Vec<Part>,
}
pub fn bundles(c: &Connection) -> Res<Vec<Bundle>> {
    let mut parts = c.prepare("SELECT product_id,qty FROM bundle_lines JOIN products p ON p.id=product_id WHERE bundle_id=?1 AND p.active=1 ORDER BY bundle_lines.rowid")?;
    c.prepare("SELECT id,name FROM bundles ORDER BY name")?
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
        .map(|x| {
            let (id, name) = x?;
            let lines = parts.query_map([id], |r| Ok(Part { id: r.get(0)?, qty: r.get(1)? }))?.collect::<Res<_>>()?;
            Ok(Bundle { id, name, lines })
        })
        .collect()
}
pub fn save_bundle(c: &mut Connection, b: Bundle) -> Result<i64, Fail> {
    let t = c.transaction()?;
    let name = b.name.trim();
    if name.is_empty() || b.lines.is_empty() {
        return Err(bad("Isi nama paket dan bahannya"));
    }
    let id = if b.id == 0 {
        t.execute("INSERT INTO bundles (name) VALUES (?1)", [name])?;
        t.last_insert_rowid()
    } else {
        if t.execute("UPDATE bundles SET name=?2 WHERE id=?1", params![b.id, name])? == 0 {
            return Err(bad("Paket tidak ditemukan"));
        }
        t.execute("DELETE FROM bundle_lines WHERE bundle_id=?1", [b.id])?;
        b.id
    };
    for l in &b.lines {
        if find(&t, l.id)?.is_none() || !(1..=1_000_000).contains(&l.qty) {
            return Err(bad("Jumlah salah satu bahan tidak masuk akal"));
        }
        t.execute("INSERT INTO bundle_lines (bundle_id,product_id,qty) VALUES (?1,?2,?3)", [id, l.id, l.qty])?;
    }
    t.commit()?;
    Ok(id)
}
pub fn delete_bundle(c: &mut Connection, id: i64) -> Res<()> {
    let t = c.transaction()?;
    t.execute("DELETE FROM bundle_lines WHERE bundle_id=?1", [id])?;
    t.execute("DELETE FROM bundles WHERE id=?1", [id])?;
    t.commit()
}

/// The shop's own EAN-13 codes start with 20, which no manufacturer uses.
/// 29 is on receipts (see receipt.rs); 21 to 28 stay free for a scale.
pub fn own_barcode(id: i64) -> String {
    let body = format!("20{id:010}");
    format!("{body}{}", check_digit(&body))
}
/// Printers refuse, or silently correct, an EAN-13 with a wrong last digit.
fn is_ean13(s: &str) -> bool {
    s.len() == 13 && s.bytes().all(|b| b.is_ascii_digit()) && s[12..] == check_digit(&s[..12]).to_string()
}
pub fn check_digit(body: &str) -> u32 {
    let sum: u32 = body.bytes().enumerate().map(|(i, b)| (b - b'0') as u32 * if i % 2 == 1 { 3 } else { 1 }).sum();
    (10 - sum % 10) % 10
}
pub fn give_barcodes(c: &mut Connection, ids: &[i64]) -> Result<usize, Fail> {
    let t = c.transaction()?;
    let mut n = 0;
    for &id in ids {
        n += t.execute("UPDATE products SET barcode=?2 WHERE id=?1 AND active=1 AND barcode IS NULL", params![id, own_barcode(id)])?;
    }
    t.commit()?;
    Ok(n)
}

#[derive(Deserialize)]
pub struct Label {
    pub id: i64,
    pub copies: i64,
}
/// Price labels on receipt paper, for shops without a label printer.
pub fn labels(c: &Connection, shop: &Shop, list: &[Label], dates: bool) -> Result<Vec<u8>, Fail> {
    if list.iter().map(|l| l.copies.max(0)).sum::<i64>() > 200 {
        return Err(bad("Paling banyak 200 label sekali cetak"));
    }
    let w = shop.printer.width();
    let mut out = vec![0x1b, b'@'];
    for l in list {
        let Some(p) = find(c, l.id)? else { continue };
        let mut one = vec![0x1b, b'a', 1, 0x1b, b'E', 1];
        for t in crate::sell::wrap(&p.name, w) {
            one.extend(crate::printer::ascii(&t));
            one.push(b'\n');
        }
        // Double size for the price.
        one.extend([0x1b, b'E', 0, 0x1d, b'!', 0x11]);
        one.extend(format!("Rp{}{}\n", num(p.price), if p.kind == "curah" { "/kg" } else { "" }).bytes());
        one.extend([0x1d, b'!', 0]);
        if let Some(d) = p.expires.as_deref().filter(|_| dates).and_then(|d| d.parse::<NaiveDate>().ok()) {
            one.extend(format!("Baik sebelum {}\n", d.format("%d/%m/%Y")).bytes());
        }
        if let Some(code) = p.barcode.as_deref().filter(|b| b.is_ascii() && b.len() <= 20) {
            one.extend([0x1d, b'H', 2, 0x1d, b'h', 60, 0x1d, b'w', 2, 0x1d, b'k']);
            if is_ean13(code) {
                one.extend([67, 13]);
            } else {
                one.extend([73, code.len() as u8 + 2, b'{', b'B']);
            }
            one.extend(code.bytes());
            one.push(b'\n');
        }
        one.extend([0x1b, b'd', 2]);
        if shop.printer.cut {
            one.extend([0x1b, b'd', 2, 0x1d, b'V', 1]);
        }
        for _ in 0..l.copies.max(0) {
            out.extend(&one);
        }
    }
    out.extend([0x1b, b'a', 0]);
    Ok(out)
}

/// How much discount a cashier may give alone, in percent of the full price.
pub fn over_limit(gross: i64, off: i64, percent: i64) -> bool {
    // Up to the next Rp100: a percent discount is rounded that way on the screen too.
    let free = (gross as i128 * percent.clamp(0, 100) as i128 + 9_999) / 10_000 * 100;
    off as i128 > free
}
