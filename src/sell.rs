//! Products, sales and cashier shifts. Prices are always worked out here again:
//! the screen's total is only accepted when it matches.
use crate::db::{Res, Shop, now};
use crate::stock::{self, By};
use crate::{Fail, bad};
use chrono::{Local, TimeZone};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Tier {
    pub min: i64,
    pub price: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Product {
    #[serde(default)]
    pub id: i64,
    pub barcode: Option<String>,
    pub name: String,
    pub cat: String,
    pub kind: String,
    pub price: i64,
    #[serde(default)]
    pub cost: i64,
    pub unit: String,
    pub stock: i64,
    #[serde(default)]
    pub tiers: Vec<Tier>,
    #[serde(default)]
    pub shape: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub alias: String,
    #[serde(default)]
    pub photo: i64,
    /// Reorder at or below this; 0 lets recent sales decide.
    #[serde(default)]
    pub min_stock: i64,
    /// Net weight of one piece in grams, 0 when unknown. Repacking needs it.
    #[serde(default)]
    pub grams: i64,
    /// Nearest expiry date still in stock. Worked out, never saved from here.
    #[serde(default)]
    pub expires: Option<String>,
}

impl Product {
    /// Whether everything a person can type about it is the same. Stock moves by itself.
    pub fn same_card(&self, o: &Product) -> bool {
        let card = |p: &Product| (p.barcode.clone(), p.name.clone(), p.cat.clone(), p.price, p.unit.clone(), p.alias.clone(), p.min_stock, p.grams);
        card(self) == card(o) && self.tiers == o.tiers
    }
}

const COLS: &str = "id,barcode,name,cat,kind,price,cost,unit,stock,tiers,shape,color,label,alias,photo,min_stock,grams,
  (SELECT MIN(expires) FROM batches WHERE product_id=products.id AND left>0)";

fn product(r: &Row) -> Res<Product> {
    Ok(Product {
        id: r.get(0)?,
        barcode: r.get(1)?,
        name: r.get(2)?,
        cat: r.get(3)?,
        kind: r.get(4)?,
        price: r.get(5)?,
        cost: r.get(6)?,
        unit: r.get(7)?,
        stock: r.get(8)?,
        tiers: serde_json::from_str(&r.get::<_, String>(9)?).unwrap_or_default(),
        shape: r.get(10)?,
        color: r.get(11)?,
        label: r.get(12)?,
        alias: r.get(13)?,
        photo: r.get(14)?,
        min_stock: r.get(15)?,
        grams: r.get(16)?,
        expires: r.get(17)?,
    })
}

pub fn products(c: &Connection) -> Res<Vec<Product>> {
    c.prepare_cached(&format!("SELECT {COLS} FROM products WHERE active=1 ORDER BY id"))?
        .query_map([], product)?
        .collect()
}

pub fn find(c: &Connection, id: i64) -> Res<Option<Product>> {
    c.prepare_cached(&format!("SELECT {COLS} FROM products WHERE id=?1 AND active=1"))?
        .query_row([id], product)
        .optional()
}

/// Picks a stand-in drawing until the product has a photo.
fn dress(p: &mut Product) {
    if p.shape.is_empty() {
        let n = p.name.to_lowercase();
        let has = |w: &[&str]| w.iter().any(|w| n.contains(w));
        p.shape = if p.kind == "curah" {
            "heap"
        } else if has(&["minyak", "kecap", "sirup", "saus", "cuka"]) {
            "bottle"
        } else if has(&["pasta", "pewarna", "perisa", "essen"]) {
            "dropper"
        } else if has(&["selai", "powder", "botol", "toples"]) {
            "jar"
        } else if has(&["keju", "butter", "santan", "cokelat", "coklat"]) {
            "box"
        } else if has(&["dus", "kotak", "mika"]) {
            "carton"
        } else if has(&["cup", "plastik"]) {
            "cups"
        } else {
            "pouch"
        }
        .into();
    }
    if p.color.is_empty() {
        const C: [&str; 8] = ["#d4483b", "#3f8f5a", "#e08b2c", "#3c79c2", "#8a5a2b", "#d95f8a", "#7c67b5", "#d8a329"];
        let h = p.name.bytes().fold(7usize, |a, b| a.wrapping_mul(31).wrapping_add(b as usize));
        p.color = C[h % C.len()].into();
    }
    if p.label.is_empty() {
        p.label = p.name.split_whitespace().next().unwrap_or("").to_uppercase().chars().take(10).collect();
    }
}

/// "Tepung Tapioka 500 g" weighs 500 grams.
fn grams_in(name: &str) -> i64 {
    let words: Vec<String> = name.to_lowercase().split_whitespace().map(|w| w.replace(',', ".")).collect();
    let unit = |u: &str| match u {
        "g" | "gr" | "gram" => Some(1.0),
        "kg" | "kilo" => Some(1000.0),
        _ => None,
    };
    for (i, w) in words.iter().enumerate() {
        let cut = w.find(|c: char| !c.is_ascii_digit() && c != '.').unwrap_or(w.len());
        let (n, tail) = w.split_at(cut);
        let k = if tail.is_empty() { words.get(i + 1).and_then(|u| unit(u)) } else { unit(tail) };
        if let (Ok(n), Some(k)) = (n.parse::<f64>(), k) {
            return (n * k).round() as i64;
        }
    }
    0
}
pub fn fill_grams(t: &Transaction) -> Res<()> {
    let all: Vec<(i64, String)> = t.prepare("SELECT id,name FROM products WHERE kind='pcs'")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Res<_>>()?;
    for (id, name) in all {
        t.execute("UPDATE products SET grams=?2 WHERE id=?1", [id, grams_in(&name)])?;
    }
    Ok(())
}

pub const MAX: i64 = 1_000_000_000;

pub fn save(t: &Transaction, mut p: Product, sample: bool, reason: &str) -> Result<i64, Fail> {
    p.name = p.name.split_whitespace().collect::<Vec<_>>().join(" ");
    p.barcode = p.barcode.map(|b| b.trim().to_string()).filter(|b| !b.is_empty());
    p.cat = if p.cat.trim().is_empty() { "Lainnya".into() } else { p.cat.trim().into() };
    p.tiers.sort_by_key(|t| t.min);
    if p.name.is_empty() {
        return Err(bad("Nama barang belum diisi"));
    }
    if !(1..=MAX).contains(&p.price) || !(0..=MAX).contains(&p.cost) || p.stock.abs() > MAX || !(0..=MAX).contains(&p.min_stock) || !(0..=1_000_000).contains(&p.grams) {
        return Err(bad("Harga atau stok tidak masuk akal"));
    }
    if !matches!(p.kind.as_str(), "pcs" | "curah") {
        return Err(bad("Jenis jual harus pcs atau curah"));
    }
    if p.kind == "curah" {
        p.unit = "kg".into();
        p.tiers.clear();
        p.grams = 0;
    } else {
        if p.unit.trim().is_empty() {
            p.unit = "pcs".into();
        }
        if p.grams == 0 {
            p.grams = grams_in(&p.name);
        }
    }
    if p.tiers.iter().any(|t| t.min < 2 || !(1..=MAX).contains(&t.price)) {
        return Err(bad("Harga grosir harus mulai dari 2 atau lebih"));
    }
    if let Some(b) = &p.barcode {
        let taken: Option<(i64, String, bool)> = t
            .query_row("SELECT id,name,active FROM products WHERE barcode=?1 AND id<>?2", params![b, p.id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .optional()?;
        match taken {
            Some((_, name, true)) => return Err(bad(format!("Barcode {b} sudah dipakai {name}"))),
            // A removed product gives its barcode back.
            Some((id, ..)) => drop(t.execute("UPDATE products SET barcode=NULL WHERE id=?1", [id])?),
            None => {}
        }
    }
    dress(&mut p);
    let tiers = serde_json::to_string(&p.tiers).unwrap();
    let before = if p.id == 0 {
        t.execute(
            "INSERT INTO products (barcode,name,cat,kind,price,cost,unit,stock,tiers,shape,color,label,alias,sample,min_stock,grams)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
            params![p.barcode, p.name, p.cat, p.kind, p.price, p.cost, p.unit, p.stock, tiers, p.shape, p.color, p.label, p.alias, sample, p.min_stock, p.grams],
        )?;
        p.id = t.last_insert_rowid();
        0
    } else {
        let old = find(t, p.id)?.ok_or_else(|| bad("Barang tidak ditemukan"))?;
        if old.kind != p.kind {
            return Err(bad("Jenis jual tidak bisa diubah. Hapus barang ini lalu buat yang baru."));
        }
        t.execute(
            "UPDATE products SET barcode=?2,name=?3,cat=?4,price=?5,cost=?6,unit=?7,stock=?8,tiers=?9,shape=?10,color=?11,label=?12,alias=?13,min_stock=?14,grams=?15 WHERE id=?1",
            params![p.id, p.barcode, p.name, p.cat, p.price, p.cost, p.unit, p.stock, tiers, p.shape, p.color, p.label, p.alias, p.min_stock, p.grams],
        )?;
        old.stock
    };
    if p.stock != before {
        stock::log(t, p.id, p.stock - before, reason, None)?;
        stock::settle(t, p.id)?;
    }
    Ok(p.id)
}

pub fn unit_price(p: &Product, qty: i64) -> i64 {
    p.tiers.iter().filter(|t| qty >= t.min).next_back().map_or(p.price, |t| t.price)
}
pub fn grams_to_rupiah(per_kg: i64, g: i64) -> i64 {
    ((per_kg * g + 50_000) / 100_000 * 100).max(100)
}
pub fn rupiah_to_grams(per_kg: i64, r: i64) -> i64 {
    (2000 * r + per_kg) / (2 * per_kg)
}

#[derive(Deserialize, Clone)]
pub struct LineIn {
    pub id: i64,
    pub qty: i64,
    pub total: Option<i64>,
    /// Rupiah off this line.
    #[serde(default)]
    pub disc: i64,
}
#[derive(Deserialize, Clone)]
pub struct SaleIn {
    /// Made by the screen; sending the same sale twice records it once.
    pub key: String,
    pub lines: Vec<LineIn>,
    /// Rupiah off the whole sale, after line discounts.
    #[serde(default)]
    pub discount: i64,
    pub total: i64,
    pub method: String,
    pub paid: i64,
}

pub fn open_shift(c: &Connection, register: i64) -> Res<Option<i64>> {
    c.query_row("SELECT id FROM shifts WHERE register_id=?1 AND closed_at IS NULL", [register], |r| r.get(0)).optional()
}
fn need_shift(c: &Connection, register: i64) -> Result<i64, Fail> {
    open_shift(c, register)?.ok_or_else(|| bad("Buka kasir dulu"))
}

/// Who is selling and how much discount they may give.
#[derive(Default)]
pub struct Who {
    pub user: Option<i64>,
    /// Discount allowed to this person, in percent.
    pub free: i64,
    /// Someone who approved a larger one.
    pub approver: Option<i64>,
}
impl SaleIn {
    pub fn off(&self) -> i64 {
        self.lines.iter().map(|l| l.disc).fold(self.discount, i64::saturating_add)
    }
}
fn same_lines(t: &Transaction, id: i64, lines: &[LineIn]) -> Res<bool> {
    let old: Vec<(i64, i64)> = t.prepare("SELECT product_id,qty FROM sale_lines WHERE sale_id=?1 ORDER BY rowid")?.query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Res<_>>()?;
    Ok(old.iter().copied().eq(lines.iter().map(|l| (l.id, l.qty))))
}
pub fn sell(c: &mut Connection, register: i64, s: SaleIn, who: &Who) -> Result<i64, Fail> {
    let t = c.transaction()?;
    let old: Option<(i64, i64, i64, String)> = t.query_row("SELECT id,total,paid,method FROM sales WHERE key=?1", [&s.key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).optional()?;
    match old {
        Some((id, total, paid, method)) if total == s.total && paid == s.paid && method == s.method && same_lines(&t, id, &s.lines)? => return Ok(id),
        Some(_) => return Err(bad("Belanjaan ini sudah tersimpan sebelum diubah. Cek di Riwayat, lalu kosongkan keranjang.")),
        None => {}
    }
    let shift = need_shift(&t, register)?;
    if s.lines.is_empty() || s.key.len() < 8 {
        return Err(bad("Keranjang kosong"));
    }
    let mut done = Vec::with_capacity(s.lines.len());
    for l in &s.lines {
        let p = find(&t, l.id)?.ok_or_else(|| Fail::stale("Ada barang yang sudah dihapus dari daftar"))?;
        let (price, total) = if p.kind == "curah" {
            let total = l.total.unwrap_or(0);
            let sane = (1..=1_000_000).contains(&l.qty) && (1..=MAX).contains(&total);
            if !sane || (total != grams_to_rupiah(p.price, l.qty) && l.qty != rupiah_to_grams(p.price, total)) {
                return Err(Fail::stale(format!("Harga {} sudah berubah", p.name)));
            }
            (p.price, total)
        } else {
            if !(1..=9999).contains(&l.qty) {
                return Err(bad(format!("Jumlah {} tidak masuk akal", p.name)));
            }
            let u = unit_price(&p, l.qty);
            (u, u * l.qty)
        };
        if !(0..=total).contains(&l.disc) {
            return Err(bad(format!("Diskon {} lebih besar dari harganya", p.name)));
        }
        done.push((p, l.qty, price, total - l.disc, l.disc));
    }
    let net: i64 = done.iter().map(|d| d.3).sum();
    let line_disc: i64 = done.iter().map(|d| d.4).sum();
    if !(0..=net).contains(&s.discount) {
        return Err(bad("Diskon lebih besar dari belanjaan"));
    }
    let total = net - s.discount;
    if total != s.total {
        return Err(Fail::stale("Ada harga yang berubah"));
    }
    let over = crate::extras::over_limit(net + line_disc, line_disc + s.discount, who.free);
    if over && who.approver.is_none() {
        return Err(Fail::approve("Diskon ini perlu persetujuan"));
    }
    match s.method.as_str() {
        "Tunai" if s.paid < total || s.paid > 10 * MAX => return Err(bad("Uang yang diterima kurang")),
        "Tunai" => {}
        "QRIS" | "Transfer" if s.paid == total => {}
        _ => return Err(bad("Cara bayar tidak dikenal")),
    }
    let seq: i64 = t.query_row("SELECT COALESCE(MAX(seq),0)+1 FROM sales WHERE register_id=?1", [register], |r| r.get(0))?;
    t.execute(
        "INSERT INTO sales (key,register_id,seq,shift_id,at,method,total,paid,discount,user_id,approved_by) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
        params![s.key, register, seq, shift, now(), s.method, total, s.paid, s.discount, who.user, who.approver.filter(|_| over)],
    )?;
    let id = t.last_insert_rowid();
    for (p, qty, price, total, disc) in &done {
        let cost = stock::value(p, *qty);
        t.prepare_cached("INSERT INTO sale_lines (sale_id,product_id,name,kind,qty,price,total,cost,disc) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)")?
            .execute(params![id, p.id, p.name, p.kind, qty, price, total, cost, disc])?;
        stock::take(&t, p.id, *qty, "jual", By::Sale(id))?;
    }
    t.commit()?;
    Ok(id)
}

pub fn void(c: &mut Connection, register: i64, id: i64, reason: &str, by: Option<i64>) -> Result<(), Fail> {
    let t = c.transaction()?;
    let shift = need_shift(&t, register)?;
    if reason.trim().is_empty() {
        return Err(bad("Tulis alasan pembatalan"));
    }
    let n = t.execute(
        "UPDATE sales SET voided_at=?2,void_shift=?3,void_reason=?4,void_by=?5 WHERE id=?1 AND voided_at IS NULL",
        params![id, now(), shift, reason.trim(), by],
    )?;
    if n == 0 {
        return Err(bad("Transaksi tidak ada atau sudah dibatalkan"));
    }
    let lines: Vec<(i64, i64)> = t
        .prepare("SELECT product_id,SUM(qty) FROM sale_lines WHERE sale_id=?1 GROUP BY 1")?
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Res<_>>()?;
    for (p, qty) in lines {
        stock::give_back(&t, p, qty, "batal", By::Sale(id))?;
    }
    t.commit()?;
    Ok(())
}

pub fn summary(c: &Connection, shift: i64) -> Res<Value> {
    // A void takes money out of the drawer that is open now, which may not be
    // the shift that made the sale.
    let net = |m: &str| -> Res<i64> {
        c.query_row(
            "SELECT (SELECT COALESCE(SUM(total),0) FROM sales WHERE shift_id=?1 AND method=?2)
                  - (SELECT COALESCE(SUM(total),0) FROM sales WHERE void_shift=?1 AND method=?2)",
            params![shift, m],
            |r| r.get(0),
        )
    };
    let (cash, qris, transfer) = (net("Tunai")?, net("QRIS")?, net("Transfer")?);
    let moves: Vec<Value> = c
        .prepare("SELECT at,amount,note FROM cash_moves WHERE shift_id=?1 ORDER BY id")?
        .query_map([shift], |r| Ok(json!({"at": r.get::<_, i64>(0)?, "amount": r.get::<_, i64>(1)?, "note": r.get::<_, String>(2)?})))?
        .collect::<Res<_>>()?;
    let moved: i64 = moves.iter().map(|m| m["amount"].as_i64().unwrap()).sum();
    let count: i64 = c.query_row("SELECT COUNT(*) FROM sales WHERE shift_id=?1 AND voided_at IS NULL", [shift], |r| r.get(0))?;
    c.query_row("SELECT cashier,opened_at,opening,closed_at,counted,expected FROM shifts WHERE id=?1", [shift], |r| {
        let opening: i64 = r.get(2)?;
        Ok(json!({
            "id": shift, "cashier": r.get::<_, String>(0)?, "opened_at": r.get::<_, i64>(1)?, "opening": opening,
            "closed_at": r.get::<_, Option<i64>>(3)?, "counted": r.get::<_, Option<i64>>(4)?,
            "cash": cash, "qris": qris, "transfer": transfer, "moves": moves, "count": count,
            "expected": r.get::<_, Option<i64>>(5)?.unwrap_or(opening + cash + moved),
        }))
    })
}

pub fn start_shift(c: &Connection, register: i64, cashier: &str, opening: i64) -> Result<i64, Fail> {
    if cashier.trim().is_empty() || !(0..=MAX).contains(&opening) {
        return Err(bad("Isi nama kasir dan uang awal"));
    }
    if open_shift(c, register)?.is_some() {
        return Err(bad("Kasir sudah dibuka"));
    }
    c.execute("INSERT INTO shifts (register_id,cashier,opened_at,opening) VALUES (?1,?2,?3,?4)", params![register, cashier.trim(), now(), opening])?;
    Ok(c.last_insert_rowid())
}

pub fn cash_move(c: &Connection, register: i64, amount: i64, note: &str) -> Result<i64, Fail> {
    let shift = need_shift(c, register)?;
    if amount == 0 || amount.abs() > MAX || note.trim().is_empty() {
        return Err(bad("Isi jumlah dan keterangan"));
    }
    c.execute("INSERT INTO cash_moves (shift_id,at,amount,note) VALUES (?1,?2,?3,?4)", params![shift, now(), amount, note.trim()])?;
    Ok(shift)
}

pub fn end_shift(c: &Connection, register: i64, counted: i64) -> Result<Value, Fail> {
    let shift = need_shift(c, register)?;
    if !(0..=10 * MAX).contains(&counted) {
        return Err(bad("Hitung dulu uang di laci"));
    }
    let expected = summary(c, shift)?["expected"].as_i64().unwrap();
    c.execute("UPDATE shifts SET closed_at=?2,counted=?3,expected=?4 WHERE id=?1", params![shift, now(), counted, expected])?;
    Ok(summary(c, shift)?)
}

const SALE: &str = "SELECT s.id,s.register_id,s.seq,s.at,s.method,s.total,s.paid,s.voided_at,s.void_reason,COALESCE(u.name,h.cashier),
  (SELECT group_concat(name, ', ') FROM sale_lines WHERE sale_id=s.id),s.discount,v.name FROM sales s
  JOIN shifts h ON h.id=s.shift_id LEFT JOIN users u ON u.id=s.user_id LEFT JOIN users v ON v.id=s.void_by";

fn sale_row(r: &Row) -> Res<Value> {
    Ok(json!({
        "id": r.get::<_, i64>(0)?, "register": r.get::<_, i64>(1)?,
        "no": format!("K{}-{:06}", r.get::<_, i64>(1)?, r.get::<_, i64>(2)?),
        "at": r.get::<_, i64>(3)?, "method": r.get::<_, String>(4)?, "total": r.get::<_, i64>(5)?,
        "paid": r.get::<_, i64>(6)?, "voided_at": r.get::<_, Option<i64>>(7)?,
        "void_reason": r.get::<_, Option<String>>(8)?, "cashier": r.get::<_, String>(9)?, "items": r.get::<_, String>(10)?, "discount": r.get::<_, i64>(11)?,
        "void_by": r.get::<_, Option<String>>(12)?,
    }))
}

pub fn sales(c: &Connection, from: i64, to: i64) -> Res<Vec<Value>> {
    c.prepare_cached(&format!("{SALE} WHERE s.at>=?1 AND s.at<?2 ORDER BY s.id DESC"))?.query_map([from, to], sale_row)?.collect()
}

/// One sale with its receipt text.
pub fn sale(c: &Connection, id: i64, shop: &Shop) -> Result<Value, Fail> {
    let mut s = c.query_row(&format!("{SALE} WHERE s.id=?1"), [id], sale_row).optional()?.ok_or_else(|| bad("Transaksi tidak ditemukan"))?;
    s["lines"] = c
        .prepare_cached("SELECT product_id,qty,kind,total,disc FROM sale_lines WHERE sale_id=?1 ORDER BY rowid")?
        .query_map([id], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "qty": r.get::<_, i64>(1)?, "kind": r.get::<_, String>(2)?, "total": r.get::<_, i64>(3)? + r.get::<_, i64>(4)?, "disc": r.get::<_, i64>(4)?})))?
        .collect::<Res<Vec<Value>>>()?
        .into();
    let lines: Vec<SoldLine> = c
        .prepare_cached("SELECT name,kind,qty,price,total,disc FROM sale_lines WHERE sale_id=?1 ORDER BY rowid")?
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?
        .collect::<Res<_>>()?;
    s["receipt"] = receipt(shop, &s, &lines).into();
    Ok(s)
}

pub fn num(n: i64) -> String {
    let d = n.abs().to_string();
    let mut out = String::new();
    for (i, ch) in d.chars().enumerate() {
        if i > 0 && (d.len() - i) % 3 == 0 {
            out.push('.');
        }
        out.push(ch);
    }
    if n < 0 { format!("-{out}") } else { out }
}

pub fn wrap(s: &str, width: usize) -> Vec<String> {
    let mut out = vec![String::new()];
    for w in s.split_whitespace() {
        let chars: Vec<char> = w.chars().collect();
        for part in chars.chunks(width) {
            let last = out.last_mut().unwrap();
            let used = last.chars().count();
            if used > 0 && used + 1 + part.len() > width {
                out.push(part.iter().collect());
            } else {
                if used > 0 {
                    last.push(' ');
                }
                last.extend(part);
            }
        }
    }
    out
}

type SoldLine = (String, String, i64, i64, i64, i64);
/// Two texts at the two edges of the paper.
fn pair(w: usize, a: &str, b: &str) -> String {
    let gap = w.saturating_sub(a.chars().count() + b.chars().count()).max(1);
    format!("{a}{}{b}", " ".repeat(gap))
}

/// A closed shift on paper, to keep with the money.
pub fn shift_text(shop: &Shop, s: &Value) -> String {
    let w = shop.printer.width();
    let n = |k: &str| s[k].as_i64().unwrap_or(0);
    let time = |k: &str| Local.timestamp_millis_opt(n(k)).unwrap().format("%d/%m/%Y %H:%M").to_string();
    let rule = "-".repeat(w);
    let mut out = wrap(&shop.name, w);
    out.extend(["TUTUP KASIR".into(), rule.clone(), pair(w, "Kasir", &s["cashier"].as_str().unwrap_or("").chars().take(w - 8).collect::<String>())]);
    out.extend([pair(w, "Buka", &time("opened_at")), pair(w, "Tutup", &time("closed_at")), pair(w, "Transaksi", &num(n("count"))), rule.clone()]);
    out.extend([pair(w, "Uang awal", &num(n("opening"))), pair(w, "Penjualan tunai", &num(n("cash")))]);
    for m in s["moves"].as_array().into_iter().flatten() {
        let note: String = m["note"].as_str().unwrap_or("").chars().take(w - 14).collect();
        out.push(pair(w, &note, &num(m["amount"].as_i64().unwrap_or(0))));
    }
    out.extend([pair(w, "Seharusnya", &num(n("expected"))), pair(w, "Dihitung", &num(n("counted"))), pair(w, "Selisih", &num(n("counted") - n("expected"))), rule]);
    out.extend([pair(w, "QRIS", &num(n("qris"))), pair(w, "Transfer", &num(n("transfer")))]);
    out.join("\n")
}

/// Closed shifts, newest first.
pub fn shifts(c: &Connection) -> Res<Vec<Value>> {
    c.prepare("SELECT id,cashier,opened_at,closed_at,counted,expected FROM shifts WHERE closed_at IS NOT NULL ORDER BY id DESC LIMIT 100")?
        .query_map([], |r| {
            Ok(json!({"id": r.get::<_, i64>(0)?, "cashier": r.get::<_, String>(1)?, "opened_at": r.get::<_, i64>(2)?,
                "closed_at": r.get::<_, i64>(3)?, "counted": r.get::<_, i64>(4)?, "expected": r.get::<_, i64>(5)?}))
        })?
        .collect()
}

fn receipt(shop: &Shop, s: &Value, lines: &[SoldLine]) -> String {
    let w = shop.printer.width();
    let mid = |t: &str| format!("{}{t}", " ".repeat(w.saturating_sub(t.chars().count()) / 2));
    let pair = |a: &str, b: &str| pair(w, a, b);
    let rule = "-".repeat(w);
    let at = Local.timestamp_millis_opt(s["at"].as_i64().unwrap()).unwrap();
    let mut out: Vec<String> = Vec::new();
    for t in [&shop.name, &shop.address] {
        out.extend(wrap(t, w).iter().filter(|l| !l.is_empty()).map(|l| mid(l)));
    }
    let cashier: String = s["cashier"].as_str().unwrap().chars().take(w - 12).collect();
    out.extend([
        rule.clone(),
        pair(&at.format("%d/%m/%Y").to_string(), &at.format("%H:%M").to_string()),
        pair(s["no"].as_str().unwrap(), &cashier),
        rule.clone(),
    ]);
    for (name, kind, qty, price, total, disc) in lines {
        out.extend(wrap(name, w));
        let left = if kind == "curah" { format!("  {} g ({}/kg)", num(*qty), num(*price)) } else { format!("  {} x {}", num(*qty), num(*price)) };
        out.push(pair(&left, &num(total + disc)));
        if *disc > 0 {
            out.push(pair("  Diskon", &num(-disc)));
        }
    }
    let (total, paid) = (s["total"].as_i64().unwrap(), s["paid"].as_i64().unwrap());
    out.push(rule.clone());
    let discount = s["discount"].as_i64().unwrap();
    if discount > 0 {
        out.extend([pair("Subtotal", &num(total + discount)), pair("Diskon", &num(-discount))]);
    }
    out.extend([pair("TOTAL", &format!("Rp{}", num(total))), pair(s["method"].as_str().unwrap(), &num(paid))]);
    if s["method"] == "Tunai" {
        out.push(pair("Kembalian", &num(paid - total)));
    }
    if !s["voided_at"].is_null() {
        out.extend([rule.clone(), mid("*** DIBATALKAN ***")]);
    }
    out.push(rule);
    out.extend(wrap(&shop.footer, w).iter().map(|l| mid(l)));
    out.join("\n")
}
