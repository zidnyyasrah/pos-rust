//! Reads a product list from Excel or CSV, however the columns are named.
use crate::sell::{self, Product, Tier};
use crate::{Fail, bad};
use calamine::{Data, Reader};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::Cursor;

type Grid = Vec<Vec<String>>;

fn read(name: &str, bytes: &[u8]) -> Result<Grid, Fail> {
    if !name.to_lowercase().ends_with(".csv") {
        let mut book = calamine::open_workbook_auto_from_rs(Cursor::new(bytes)).map_err(|_| bad("File tidak bisa dibaca. Pakai .xlsx, .xls, atau .csv."))?;
        let sheet = book.worksheet_range_at(0).ok_or_else(|| bad("File Excel kosong"))?.map_err(|_| bad("Lembar pertama tidak bisa dibaca"))?;
        let cell = |d: &Data| match d {
            Data::Empty | Data::Error(_) => String::new(),
            Data::Float(f) if f.fract() == 0.0 => format!("{f:.0}"),
            // Six decimals, so 1.125 is never mistaken for 1.125 = seribu seratus.
            Data::Float(f) => format!("{f:.6}"),
            d => d.to_string().trim().to_string(),
        };
        return Ok(sheet.rows().map(|r| r.iter().map(cell).collect()).collect());
    }
    // Older Excel saves CSV in Windows-1252, not UTF-8.
    let text = String::from_utf8(bytes.to_vec()).unwrap_or_else(|_| bytes.iter().map(|&b| b as char).collect());
    let text = text.trim_start_matches('\u{feff}');
    let first = text.lines().next().unwrap_or("");
    let sep = *b";\t,".iter().max_by_key(|&&s| first.bytes().filter(|&b| b == s).count()).unwrap();
    csv::ReaderBuilder::new()
        .delimiter(sep)
        .has_headers(false)
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(text.as_bytes())
        .records()
        .map(|r| r.map(|r| r.iter().map(str::to_string).collect()).map_err(|e| bad(format!("CSV rusak: {e}"))))
        .collect()
}

/// "Rp 13.500", "13,500", "13.500,50" and "1,25" all read as people mean them.
fn number(s: &str) -> Option<f64> {
    let s: String = s.to_lowercase().replace("rp", "").chars().filter(|c| !c.is_whitespace()).collect();
    let s = s.trim_start_matches('.').trim_end_matches(",-");
    let decimal = match (s.rfind('.'), s.rfind(',')) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (Some(a), None) | (None, Some(a)) => {
            let many = s.matches(['.', ',']).count() > 1;
            (!many && s.len() - a - 1 != 3).then_some(a)
        }
        _ => None,
    };
    let plain: String = s
        .char_indices()
        .filter_map(|(i, c)| match c {
            '.' | ',' => (Some(i) == decimal).then_some('.'),
            c => Some(c),
        })
        .collect();
    plain.parse().ok().filter(|n: &f64| n.is_finite() && n.abs() < 1e12)
}

const FIELDS: &[(&str, &[&str])] = &[
    ("name", &["nama", "namabarang", "namaproduk", "namaitem", "produk", "barang", "item", "name", "productname", "deskripsi"]),
    ("price", &["harga", "hargajual", "jual", "hargaeceran", "hargasatuan", "price", "sellingprice"]),
    ("barcode", &["barcode", "kodebarcode", "kode", "kodebarang", "kodeproduk", "sku", "plu", "ean"]),
    ("cost", &["modal", "hargamodal", "hargabeli", "hargapokok", "hpp", "beli", "cost"]),
    ("stock", &["stok", "stock", "stokakhir", "sisa", "sisastok", "jumlah", "qty"]),
    ("unit", &["satuan", "unit"]),
    ("cat", &["kategori", "category", "kelompok", "golongan"]),
    ("kind", &["jenisjual", "tipe", "curah"]),
    ("min_stock", &["stokminimum", "stokminimal", "stokmin", "minstok", "minimumstok"]),
    ("tier_min", &["mingrosir", "minimalgrosir", "minimgrosir"]),
    ("tier_price", &["hargagrosir", "grosir"]),
];

pub const TEMPLATE: &str = "\u{feff}Nama;Barcode;Kategori;Satuan;Harga;Stok;Min Grosir;Harga Grosir\r\n\
Tepung Terigu 1 kg;8990000000013;Tepung;pcs;13500;40;12;12900\r\n\
Merica Butir;;Bumbu dapur;kg;145000;2,5;;\r\n";

fn header(grid: &Grid) -> Option<(usize, HashMap<&'static str, usize>)> {
    grid.iter().take(15).enumerate().find_map(|(i, row)| {
        let keys: Vec<String> = row.iter().map(|c| c.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect()).collect();
        let map: HashMap<_, _> = FIELDS
            .iter()
            .filter_map(|(f, names)| names.iter().find_map(|n| keys.iter().position(|k| k == n)).map(|at| (*f, at)))
            .collect();
        (map.contains_key("name") && map.contains_key("price")).then_some((i, map))
    })
}

/// Checks every row. With commit, saves the good ones in one transaction.
pub fn run(c: &mut Connection, name: &str, bytes: &[u8], commit: bool) -> Result<Value, Fail> {
    let grid = read(name, bytes)?;
    let (top, cols) = header(&grid).ok_or_else(|| bad("Kolom nama dan harga tidak ditemukan. Beri judul kolom, misalnya Nama dan Harga."))?;
    let known = sell::products(c)?;
    let by_code: HashMap<&str, &Product> = known.iter().filter_map(|p| Some((p.barcode.as_deref()?, p))).collect();
    let by_name: HashMap<String, &Product> = known.iter().map(|p| (p.name.to_lowercase(), p)).collect();
    let (mut rows, mut seen, mut added, mut updated, mut failed) = (Vec::new(), HashSet::new(), 0, 0, 0);
    let t = c.transaction()?;
    for (i, row) in grid.iter().enumerate().skip(top + 1) {
        if row.iter().all(|c| c.is_empty()) {
            continue;
        }
        let get = |f: &str| cols.get(f).and_then(|&at| row.get(at)).map(|s| s.trim()).filter(|s| !s.is_empty());
        let one = || -> Result<(Product, bool), String> {
            let name = get("name").ok_or("nama kosong")?.split_whitespace().collect::<Vec<_>>().join(" ");
            let code = get("barcode").map(str::to_string);
            // Excel shows long numbers as 8,99E+12 and saves a CSV that way, losing the last digits.
            if code.as_deref().is_some_and(|c| c.to_lowercase().split_once("e+").is_some_and(|(a, b)| a.starts_with(|c: char| c.is_ascii_digit()) && number(a).is_some() && b.parse::<u8>().is_ok())) {
                return Err("barcode dipotong oleh Excel, simpan file sebagai .xlsx".into());
            }
            let old = code.as_deref().and_then(|b| by_code.get(b)).or_else(|| by_name.get(&name.to_lowercase()).filter(|p| code.is_none() || p.barcode.is_none())).copied();
            if !seen.insert(code.clone().unwrap_or_else(|| name.to_lowercase())) {
                return Err("dobel di file ini".into());
            }
            let money = |f: &str, label: &str| get(f).map(|s| number(s).map(|n| n.round() as i64).ok_or(format!("{label} \"{s}\" bukan angka"))).transpose();
            let price = money("price", "harga")?.filter(|&n| n > 0).ok_or("harga kosong")?;
            let unit = get("unit").map(str::to_lowercase);
            let loose = get("kind").is_some_and(|k| matches!(k.to_lowercase().as_str(), "curah" | "ya" | "y" | "timbang")) || matches!(unit.as_deref(), Some("kg" | "kilo" | "kilogram"));
            let mut p = old.cloned().unwrap_or(Product {
                id: 0, barcode: None, name: name.clone(), cat: String::new(), kind: if loose { "curah" } else { "pcs" }.into(), price, cost: 0,
                unit: String::new(), stock: 0, tiers: vec![], shape: String::new(), color: String::new(), label: String::new(), alias: String::new(), photo: 0, min_stock: 0, grams: 0, expires: None,
            });
            p.name = name;
            p.price = price;
            // Columns that are missing or blank leave the current value alone.
            if code.is_some() { p.barcode = code; }
            if let Some(v) = get("cat") { p.cat = v.into(); }
            if let Some(v) = unit { p.unit = v; }
            if let Some(v) = money("cost", "modal")? { p.cost = v; }
            let scale = if p.kind == "curah" { 1000.0 } else { 1.0 };
            let amount = |f: &str| get(f).map(|s| number(s).map(|n| (n * scale).round() as i64).ok_or(format!("stok \"{s}\" bukan angka"))).transpose();
            if let Some(n) = amount("stock")? { p.stock = n; }
            if let Some(n) = amount("min_stock")? { p.min_stock = n; }
            if let (Some(min), Some(price)) = (money("tier_min", "min grosir")?, money("tier_price", "harga grosir")?) {
                p.tiers = vec![Tier { min, price }];
            }
            Ok((p, old.is_some()))
        }();
        let saved = one.and_then(|(p, old)| sell::save(&t, p.clone(), false, "impor").map(|_| (p, old)).map_err(|e| e.1));
        rows.push(match saved {
            Ok((p, old)) => {
                if old { updated += 1 } else { added += 1 }
                json!({"row": i + 1, "is": if old { "update" } else { "new" }, "name": p.name, "price": p.price, "kind": p.kind, "stock": p.stock, "cat": p.cat})
            }
            Err(e) => {
                failed += 1;
                json!({"row": i + 1, "is": "error", "name": get("name").unwrap_or(""), "error": e})
            }
        });
    }
    // Without commit the transaction is dropped, which undoes the trial run.
    if commit {
        t.commit()?;
    }
    rows.sort_by_key(|r| r["is"] != "error");
    rows.truncate(300);
    let mut used: Vec<usize> = cols.values().copied().collect();
    used.sort();
    let columns: Vec<&String> = used.iter().map(|&i| &grid[top][i]).collect();
    Ok(json!({"added": added, "updated": updated, "failed": failed, "rows": rows, "columns": columns}))
}

#[cfg(test)]
pub fn parse_number(s: &str) -> Option<f64> {
    number(s)
}
