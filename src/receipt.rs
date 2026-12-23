//! What goes on paper. The screen shows the same rows, so the preview is what prints.
use crate::db::Shop;
use crate::sell::{num, wrap};
use chrono::{Local, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// How the shop wants its receipts.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Design {
    /// Print after every sale without being asked.
    pub auto: bool,
    pub logo: bool,
    pub big_name: bool,
    /// One line for each product where it fits.
    pub compact: bool,
    pub cashier: bool,
    /// "Anda hemat Rp…" when there was a discount.
    pub saved: bool,
    /// Barcode of the sale, to scan when goods come back.
    pub code: bool,
}
impl Default for Design {
    fn default() -> Self {
        Design { auto: true, logo: true, big_name: true, compact: false, cashier: true, saved: true, code: true }
    }
}

fn no(b: &bool) -> bool {
    !b
}
/// One line on paper. Spaces already put the text in its place.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Row {
    pub t: String,
    #[serde(skip_serializing_if = "no")]
    pub bold: bool,
    /// Double width and height, so half as many letters fit.
    #[serde(skip_serializing_if = "no")]
    pub big: bool,
    /// Double height only.
    #[serde(skip_serializing_if = "no")]
    pub tall: bool,
    /// `t` is a barcode.
    #[serde(skip_serializing_if = "no")]
    pub code: bool,
    #[serde(skip_serializing_if = "no")]
    pub logo: bool,
}
impl From<String> for Row {
    fn from(t: String) -> Row {
        Row { t, ..Default::default() }
    }
}
#[cfg(test)]
pub fn text(rows: &[Row]) -> String {
    rows.iter().filter(|r| !r.code && !r.logo).map(|r| r.t.as_str()).collect::<Vec<_>>().join("\n")
}

/// A black and white picture, one bit for each dot, as the printer wants it.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Logo {
    pub w: usize,
    pub h: usize,
    pub hex: String,
}
impl Logo {
    pub fn bits(&self) -> Option<Vec<u8>> {
        let good = self.w.is_multiple_of(8) && (8..=384).contains(&self.w) && (1..=240).contains(&self.h) && self.hex.len() == self.w / 4 * self.h && self.hex.is_ascii();
        good.then(|| (0..self.hex.len()).step_by(2).map(|i| u8::from_str_radix(&self.hex[i..i + 2], 16).ok()).collect())?
    }
}

/// Two texts at the two edges of the paper.
fn pair(w: usize, a: &str, b: &str) -> String {
    let gap = w.saturating_sub(a.chars().count() + b.chars().count()).max(1);
    format!("{a}{}{b}", " ".repeat(gap))
}
fn mid(w: usize, t: &str) -> String {
    format!("{}{t}", " ".repeat(w.saturating_sub(t.chars().count()) / 2))
}
/// Text the owner typed, keeping their own line breaks.
fn block(s: &str, w: usize) -> Vec<Row> {
    s.trim().lines().flat_map(|l| wrap(l, w)).map(|l| mid(w, &l).into()).collect()
}
fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}
fn head(shop: &Shop, w: usize) -> Vec<Row> {
    let mut out = Vec::new();
    if shop.receipt.logo {
        out.push(Row { logo: true, ..Default::default() });
    }
    let big = wrap(&shop.name, w / 2);
    if shop.receipt.big_name && big.len() <= 2 {
        out.extend(big.iter().map(|l| Row { t: mid(w / 2, l), bold: true, big: true, ..Default::default() }));
    } else {
        out.extend(wrap(&shop.name, w).iter().map(|l| Row { t: mid(w, l), bold: true, ..Default::default() }));
    }
    out
}

/// The shop's EAN-13 for a sale: 29, two digits for the register, eight for the number.
pub fn code(register: i64, seq: i64) -> Option<String> {
    let body = format!("29{register:02}{seq:08}");
    (body.len() == 12).then(|| format!("{body}{}", crate::extras::check_digit(&body)))
}
pub fn read_code(s: &str) -> Option<(i64, i64)> {
    let found = (s.get(2..4)?.parse().ok()?, s.get(4..12)?.parse().ok()?);
    (code(found.0, found.1)? == s).then_some(found)
}

/// Name, kind, amount, price, total after discount, discount.
pub type SoldLine = (String, String, i64, i64, i64, i64);

pub fn sale(shop: &Shop, s: &Value, lines: &[SoldLine]) -> Vec<Row> {
    let (w, d) = (shop.printer.width(), &shop.receipt);
    let pair = |a: &str, b: &str| Row::from(pair(w, a, b));
    let rule = Row::from("-".repeat(w));
    let n = |k: &str| s[k].as_i64().unwrap_or(0);
    let at = Local.timestamp_millis_opt(n("at")).unwrap();
    let mut out = head(shop, w);
    out.extend(block(&shop.address, w));
    out.push(Row::default());
    let number = s["no"].as_str().unwrap_or("");
    let cashier = if d.cashier { cut(s["cashier"].as_str().unwrap_or(""), w - 12) } else { String::new() };
    out.extend([pair(number, &cashier), pair(&at.format("%d/%m/%Y").to_string(), &at.format("%H:%M").to_string()), rule.clone()]);
    for (name, kind, qty, price, total, disc) in lines {
        let full = num(total + disc);
        if d.compact {
            let what = if kind == "curah" { format!("{name} {} g", num(*qty)) } else if *qty > 1 { format!("{name} x{}", num(*qty)) } else { name.clone() };
            let mut parts = wrap(&what, w - full.len() - 1);
            let last = parts.pop().unwrap_or_default();
            out.extend(parts.into_iter().map(Row::from));
            out.push(pair(&last, &full));
        } else {
            out.extend(wrap(name, w).into_iter().map(Row::from));
            let left = if kind == "curah" { format!("  {} g ({}/kg)", num(*qty), num(*price)) } else { format!("  {} x {}", num(*qty), num(*price)) };
            out.push(pair(&left, &full));
        }
        if *disc > 0 {
            out.push(pair("  Diskon", &num(-disc)));
        }
    }
    let (total, paid, discount) = (n("total"), n("paid"), n("discount"));
    // Loose goods are one bag each.
    let pieces: i64 = lines.iter().map(|l| if l.1 == "curah" { 1 } else { l.2 }).sum();
    out.push(rule.clone());
    if discount > 0 {
        out.extend([pair(&format!("Subtotal, {} barang", num(pieces)), &num(total + discount)), pair("Diskon", &num(-discount))]);
    } else {
        out.push(pair("Jumlah barang", &num(pieces)));
    }
    out.push(Row { bold: true, tall: true, ..pair("TOTAL", &format!("Rp{}", num(total))) });
    out.push(pair(s["method"].as_str().unwrap_or(""), &num(paid)));
    if s["method"] == "Tunai" {
        out.push(pair("Kembalian", &num(paid - total)));
    }
    out.push(rule);
    let saved = discount + lines.iter().map(|l| l.5).sum::<i64>();
    let voided = !s["voided_at"].is_null();
    if voided {
        out.push(Row { t: mid(w / 2, "DIBATALKAN"), bold: true, big: true, ..Default::default() });
    } else {
        if d.saved && saved > 0 {
            out.push(Row { bold: true, ..mid(w, &format!("Anda hemat Rp{}", num(saved))).into() });
        }
        out.extend(block(&shop.footer, w));
    }
    if let Some(t) = code(n("register"), n("seq")).filter(|_| d.code) {
        out.extend([Row::default(), Row { t, code: true, ..Default::default() }]);
    }
    out
}

/// Marks a second print, so one purchase cannot be returned twice.
pub fn copy(shop: &Shop, rows: &mut Vec<Row>) {
    let at = rows.iter().position(|r| r.t.starts_with("---")).unwrap_or(0);
    rows.insert(at, Row { bold: true, ..mid(shop.printer.width(), "*** SALINAN ***").into() });
}

/// A made-up sale that shows every part of the design.
pub fn example(shop: &Shop) -> Vec<Row> {
    let lines = [("Tepung Terigu Serbaguna 1 kg", "pcs", 2, 13_500, 27_000, 0), ("Merica Butir", "curah", 100, 145_000, 14_500, 0), ("Mentega Kemasan Kaleng 1 kg", "pcs", 1, 58_000, 55_000, 3_000)];
    let lines: Vec<SoldLine> = lines.into_iter().map(|(n, k, q, p, t, d)| (n.into(), k.into(), q, p, t, d)).collect();
    let s = json!({"no": "K1-000123", "register": 1, "seq": 123, "at": crate::db::now(), "cashier": "Siti", "method": "Tunai", "total": 94_500, "paid": 100_000, "discount": 2_000, "voided_at": null});
    sale(shop, &s, &lines)
}

/// A closed shift on paper, to keep with the money.
pub fn shift(shop: &Shop, s: &Value) -> Vec<Row> {
    let w = shop.printer.width();
    let n = |k: &str| s[k].as_i64().unwrap_or(0);
    let pair = |a: &str, b: &str| Row::from(pair(w, a, b));
    let time = |k: &str| Local.timestamp_millis_opt(n(k)).unwrap().format("%d/%m/%Y %H:%M").to_string();
    let rule = Row::from("-".repeat(w));
    let mut out: Vec<Row> = wrap(&shop.name, w).iter().map(|l| mid(w, l).into()).collect();
    out.extend([Row { t: mid(w / 2, "TUTUP KASIR"), bold: true, big: true, ..Default::default() }, rule.clone(), pair("Kasir", &cut(s["cashier"].as_str().unwrap_or(""), w - 8))]);
    out.extend([pair("Buka", &time("opened_at")), pair("Tutup", &time("closed_at")), pair("Transaksi", &num(n("count"))), rule.clone()]);
    out.extend([pair("Uang awal", &num(n("opening"))), pair("Penjualan tunai", &num(n("cash")))]);
    for m in s["moves"].as_array().into_iter().flatten() {
        out.push(pair(&cut(m["note"].as_str().unwrap_or(""), w - 14), &num(m["amount"].as_i64().unwrap_or(0))));
    }
    out.extend([pair("Seharusnya", &num(n("expected"))), pair("Dihitung", &num(n("counted")))]);
    out.push(Row { bold: true, tall: true, ..pair("Selisih", &num(n("counted") - n("expected"))) });
    out.extend([rule, pair("QRIS", &num(n("qris"))), pair("Transfer", &num(n("transfer")))]);
    out
}

pub fn test_page(shop: &Shop) -> Vec<Row> {
    let w = shop.printer.width();
    let ruler: String = "1234567890".repeat(5).chars().take(w).collect();
    let mut out = vec![Row { t: mid(w / 2, "TES PRINTER"), bold: true, big: true, ..Default::default() }, ruler.into()];
    let hint = if w > 32 { "Kalau angka di atas pindah ke baris kedua, pilih kertas 58 mm." } else { "Kalau angka di atas hanya mengisi sebagian lebar kertas, pilih kertas 80 mm." };
    out.extend(wrap(hint, w).into_iter().map(Row::from));
    out.push(Row { t: code(1, 1).unwrap(), code: true, ..Default::default() });
    out
}
