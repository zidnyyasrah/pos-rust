//! SQLite file, schema, settings and daily backups.
use chrono::{Local, NaiveDate, TimeZone};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub type Res<T> = rusqlite::Result<T>;

const V1: &str = "
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE products (
  id INTEGER PRIMARY KEY, barcode TEXT UNIQUE, name TEXT NOT NULL, cat TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pcs','curah')),
  price INTEGER NOT NULL CHECK (price > 0), cost INTEGER NOT NULL DEFAULT 0,
  unit TEXT NOT NULL, stock INTEGER NOT NULL DEFAULT 0, -- pieces, or grams for curah
  tiers TEXT NOT NULL DEFAULT '[]', shape TEXT NOT NULL, color TEXT NOT NULL,
  label TEXT NOT NULL, alias TEXT NOT NULL DEFAULT '', photo INTEGER NOT NULL DEFAULT 0,
  sample INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1) STRICT;
CREATE TABLE photos (product_id INTEGER PRIMARY KEY REFERENCES products(id), mime TEXT NOT NULL, data BLOB NOT NULL) STRICT;
CREATE TABLE shifts (
  id INTEGER PRIMARY KEY, register_id INTEGER NOT NULL, cashier TEXT NOT NULL,
  opened_at INTEGER NOT NULL, opening INTEGER NOT NULL,
  closed_at INTEGER, counted INTEGER, expected INTEGER) STRICT;
CREATE UNIQUE INDEX one_open_shift ON shifts(register_id) WHERE closed_at IS NULL;
CREATE TABLE cash_moves (
  id INTEGER PRIMARY KEY, shift_id INTEGER NOT NULL REFERENCES shifts(id),
  at INTEGER NOT NULL, amount INTEGER NOT NULL, note TEXT NOT NULL) STRICT;
CREATE TABLE sales (
  id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, register_id INTEGER NOT NULL, seq INTEGER NOT NULL,
  shift_id INTEGER NOT NULL REFERENCES shifts(id), at INTEGER NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('Tunai','QRIS','Transfer')),
  total INTEGER NOT NULL, paid INTEGER NOT NULL,
  voided_at INTEGER, void_shift INTEGER REFERENCES shifts(id), void_reason TEXT,
  UNIQUE (register_id, seq)) STRICT;
CREATE INDEX sales_at ON sales(at);
CREATE INDEX sales_shift ON sales(shift_id);
CREATE TABLE sale_lines (
  sale_id INTEGER NOT NULL REFERENCES sales(id), product_id INTEGER NOT NULL REFERENCES products(id),
  name TEXT NOT NULL, kind TEXT NOT NULL, qty INTEGER NOT NULL, price INTEGER NOT NULL,
  total INTEGER NOT NULL, cost INTEGER NOT NULL) STRICT;
CREATE INDEX lines_sale ON sale_lines(sale_id);
CREATE TABLE stock_moves (
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id), at INTEGER NOT NULL,
  qty INTEGER NOT NULL, reason TEXT NOT NULL, sale_id INTEGER REFERENCES sales(id)) STRICT;
PRAGMA user_version = 1;";

pub fn open(path: &Path) -> Res<Connection> {
    setup(Connection::open(path)?)
}

pub fn setup(c: Connection) -> Res<Connection> {
    // FULL: a finished sale is on disk before the cashier sees "selesai".
    c.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;")?;
    if c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? == 0 {
        c.execute_batch(&format!("BEGIN; {V1} COMMIT;"))?;
    }
    Ok(c)
}

pub fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Start of a local day in milliseconds.
pub fn day_start(d: NaiveDate) -> i64 {
    Local
        .from_local_datetime(&d.and_hms_opt(0, 0, 0).unwrap())
        .earliest()
        .map_or(0, |t| t.timestamp_millis())
}

pub fn get(c: &Connection, key: &str) -> Res<Option<String>> {
    c.query_row("SELECT value FROM settings WHERE key=?1", [key], |r| r.get(0)).optional()
}

pub fn set(c: &Connection, key: &str, value: &str) -> Res<()> {
    c.execute(
        "INSERT INTO settings VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![key, value],
    )?;
    Ok(())
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Shop {
    pub name: String,
    pub address: String,
    pub footer: String,
    /// Second folder for backups, such as a USB stick or a synced folder.
    pub backup_dir: String,
    pub printer: crate::printer::Config,
}

impl Default for Shop {
    fn default() -> Self {
        Shop {
            name: "Toko Bumbu".into(),
            address: String::new(),
            footer: "Terima kasih".into(),
            backup_dir: String::new(),
            printer: Default::default(),
        }
    }
}

pub fn shop(c: &Connection) -> Res<Shop> {
    Ok(get(c, "shop")?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
}

const KEEP: usize = 30;

/// Writes one consistent copy per day, checks it opens, and keeps the last 30.
pub fn backup(c: &Connection, data: &Path, extra: &str) -> Result<PathBuf, String> {
    let dir = data.join("backup");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = format!("pos-{}.db", Local::now().format("%Y-%m-%d"));
    let (tmp, file) = (dir.join("sedang-dibuat.tmp"), dir.join(&name));
    let _ = std::fs::remove_file(&tmp);
    c.execute("VACUUM INTO ?1", [tmp.to_string_lossy()]).map_err(|e| e.to_string())?;
    let check: String = Connection::open(&tmp)
        .and_then(|b| b.query_row("PRAGMA quick_check", [], |r| r.get(0)))
        .map_err(|e| e.to_string())?;
    if check != "ok" {
        return Err(format!("salinan rusak: {check}"));
    }
    std::fs::rename(&tmp, &file).map_err(|e| e.to_string())?;
    let mut old: Vec<_> = std::fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| Some(e.ok()?.path()))
        .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("pos-")) && p.extension().is_some_and(|x| x == "db"))
        .collect();
    old.sort();
    for p in old.iter().rev().skip(KEEP) {
        let _ = std::fs::remove_file(p);
    }
    if !extra.trim().is_empty() {
        std::fs::copy(&file, Path::new(extra.trim()).join(&name))
            .map_err(|e| format!("salinan kedua ke {extra} gagal: {e}"))?;
    }
    Ok(file)
}

pub fn last_backup(data: &Path) -> Option<String> {
    let mut names: Vec<String> = std::fs::read_dir(data.join("backup"))
        .ok()?
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .filter(|n| n.starts_with("pos-") && n.ends_with(".db"))
        .collect();
    names.sort();
    names.pop().map(|n| n[4..14].to_string())
}
