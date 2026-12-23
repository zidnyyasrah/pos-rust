//! SQLite file, schema, settings and daily backups.
use chrono::{Local, NaiveDate, TimeZone};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub type Res<T> = rusqlite::Result<T>;

pub const V1: &str = "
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

const V2: &str = "
ALTER TABLE products ADD COLUMN min_stock INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN grams INTEGER NOT NULL DEFAULT 0; -- net weight of one piece
CREATE TABLE stock_docs (
  id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK (kind IN ('beli','kemas','hitung','buang')),
  at INTEGER NOT NULL, supplier TEXT NOT NULL DEFAULT '', total INTEGER NOT NULL DEFAULT 0,
  loss INTEGER NOT NULL DEFAULT 0, voided_at INTEGER) STRICT;
CREATE INDEX docs_kind ON stock_docs(kind, id);
CREATE TABLE batches (
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id), doc_id INTEGER REFERENCES stock_docs(id),
  at INTEGER NOT NULL, qty INTEGER NOT NULL, left INTEGER NOT NULL CHECK (left >= 0), expires TEXT) STRICT;
CREATE INDEX batches_live ON batches(product_id, expires, left) WHERE left > 0;
CREATE TABLE batch_moves (
  batch_id INTEGER NOT NULL REFERENCES batches(id), qty INTEGER NOT NULL,
  sale_id INTEGER REFERENCES sales(id), doc_id INTEGER REFERENCES stock_docs(id)) STRICT;
CREATE INDEX batch_moves_sale ON batch_moves(sale_id);
CREATE INDEX batch_moves_doc ON batch_moves(doc_id);
CREATE TABLE stock_doc_lines (
  doc_id INTEGER NOT NULL REFERENCES stock_docs(id), product_id INTEGER NOT NULL REFERENCES products(id),
  name TEXT NOT NULL, qty INTEGER NOT NULL, total INTEGER NOT NULL, expires TEXT,
  cost_before INTEGER NOT NULL, cost_after INTEGER NOT NULL, batch_id INTEGER REFERENCES batches(id)) STRICT;
CREATE INDEX doc_lines_doc ON stock_doc_lines(doc_id);
ALTER TABLE stock_moves ADD COLUMN doc_id INTEGER REFERENCES stock_docs(id);
INSERT INTO batches (product_id,at,qty,left) SELECT id, unixepoch()*1000, stock, stock FROM products WHERE stock > 0;
PRAGMA user_version = 2;";

const V3: &str = "
ALTER TABLE sales ADD COLUMN discount INTEGER NOT NULL DEFAULT 0;   -- off the whole sale; total is after it
ALTER TABLE sale_lines ADD COLUMN disc INTEGER NOT NULL DEFAULT 0;  -- off this line; its total is after it
CREATE TABLE bundles (id INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT;
CREATE TABLE bundle_lines (
  bundle_id INTEGER NOT NULL REFERENCES bundles(id), product_id INTEGER NOT NULL REFERENCES products(id),
  qty INTEGER NOT NULL) STRICT;
CREATE INDEX bundle_lines_bundle ON bundle_lines(bundle_id);
CREATE TABLE users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, pin TEXT NOT NULL, role TEXT NOT NULL,
  perms TEXT NOT NULL DEFAULT '[]', active INTEGER NOT NULL DEFAULT 1) STRICT;
ALTER TABLE sales ADD COLUMN user_id INTEGER REFERENCES users(id);
ALTER TABLE sales ADD COLUMN approved_by INTEGER REFERENCES users(id); -- who allowed the discount
ALTER TABLE sales ADD COLUMN void_by INTEGER REFERENCES users(id);
ALTER TABLE stock_docs ADD COLUMN user_id INTEGER REFERENCES users(id);
ALTER TABLE stock_docs ADD COLUMN void_by INTEGER REFERENCES users(id);
PRAGMA user_version = 3;";
/// The link to the online copy, and which rows it has not seen yet (see sync.rs).
const V4: &str = "
CREATE TABLE sync_state (
  id INTEGER PRIMARY KEY CHECK (id=1), url TEXT NOT NULL, token TEXT NOT NULL,
  mark TEXT NOT NULL DEFAULT '', next TEXT NOT NULL DEFAULT '', upto INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE sync_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, row INTEGER NOT NULL) STRICT;
PRAGMA user_version = 4;";
/// When the price last changed and when a label was last printed, to know which shelf labels are wrong.
const V5: &str = "
ALTER TABLE products ADD COLUMN price_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN label_at INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version = 5;";
pub const LATEST: i64 = 5;

fn version(c: &Connection) -> Res<i64> {
    c.query_row("PRAGMA user_version", [], |r| r.get(0))
}

pub fn open(path: &Path) -> Res<Connection> {
    let c = Connection::open(path)?;
    // Keep an untouched copy before an upgrade changes the file.
    let v = version(&c)?;
    if (1..LATEST).contains(&v) {
        let dir = path.with_file_name("backup");
        let _ = std::fs::create_dir_all(&dir);
        let copy = dir.join(format!("sebelum-versi-{LATEST}.db"));
        if !copy.exists() {
            c.execute("VACUUM INTO ?1", [copy.to_string_lossy()])?;
        }
    }
    setup(c)
}

pub fn setup(mut c: Connection) -> Res<Connection> {
    // FULL: a finished sale is on disk before the cashier sees "selesai".
    c.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;")?;
    if version(&c)? < 1 {
        c.execute_batch(&format!("BEGIN; {V1} COMMIT;"))?;
    }
    if version(&c)? < 2 {
        let t = c.transaction()?;
        t.execute_batch(V2)?;
        crate::sell::fill_grams(&t)?;
        t.commit()?;
    }
    if version(&c)? < 3 {
        let t = c.transaction()?;
        t.execute_batch(V3)?;
        crate::users::from_owner_pin(&t)?;
        t.commit()?;
    }
    if version(&c)? < 4 {
        let t = c.transaction()?;
        t.execute_batch(V4)?;
        for tbl in ["users", "products", "shifts", "cash_moves", "sales", "stock_docs", "stock_moves", "batches"] {
            for on in ["INSERT", "UPDATE"] {
                t.execute_batch(&format!(
                    "CREATE TRIGGER sync_{tbl}_{on} AFTER {on} ON {tbl} WHEN EXISTS (SELECT 1 FROM sync_state)
                     BEGIN INSERT INTO sync_log (tbl,row) VALUES ('{tbl}',NEW.id); END;"
                ))?;
            }
        }
        t.commit()?;
    }
    if version(&c)? < 5 {
        c.execute_batch(&format!("BEGIN; {V5} COMMIT;"))?;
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
    /// Warn this many days before goods expire.
    pub expiry_days: i64,
    /// Largest discount, in percent, that needs no approval.
    pub free_discount: i64,
    pub printer: crate::printer::Config,
    pub receipt: crate::receipt::Design,
}

impl Default for Shop {
    fn default() -> Self {
        Shop {
            name: "Toko Bumbu".into(),
            address: String::new(),
            footer: "Terima kasih".into(),
            backup_dir: String::new(),
            expiry_days: 30,
            free_discount: 0,
            printer: Default::default(),
            receipt: Default::default(),
        }
    }
}

pub fn shop(c: &Connection) -> Res<Shop> {
    Ok(get(c, "shop")?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
}

const KEEP: usize = 30;

/// Dated backups in a folder, oldest first.
fn dated(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .filter(|n| n.len() == 17 && n.starts_with("pos-") && n.ends_with(".db") && n.get(4..14).is_some_and(|d| d.parse::<NaiveDate>().is_ok()))
        .collect();
    names.sort();
    names
}
/// Only the program's own daily copies go; anything else in the folder is not ours.
fn prune(dir: &Path) {
    for old in dated(dir).iter().rev().skip(KEEP) {
        let _ = std::fs::remove_file(dir.join(old));
    }
}
fn copy_into(c: &Connection, file: &Path) -> Result<(), String> {
    c.execute("VACUUM INTO ?1", [file.to_string_lossy()]).map(drop).map_err(|e| e.to_string())
}

/// Writes one consistent copy per day, checks it opens, and keeps the last 30 in each folder.
/// A read-only connection is enough, so sales can go on meanwhile.
pub fn backup(c: &Connection, data: &Path, extra: &str) -> Result<PathBuf, String> {
    let dir = data.join("backup");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = format!("pos-{}.db", Local::now().format("%Y-%m-%d"));
    let (tmp, file) = (dir.join("sedang-dibuat.tmp"), dir.join(&name));
    let _ = std::fs::remove_file(&tmp);
    copy_into(c, &tmp)?;
    let check: String = Connection::open(&tmp)
        .and_then(|b| b.query_row("PRAGMA quick_check", [], |r| r.get(0)))
        .map_err(|e| e.to_string())?;
    if check != "ok" {
        return Err(format!("salinan rusak: {check}"));
    }
    std::fs::rename(&tmp, &file).map_err(|e| e.to_string())?;
    prune(&dir);
    if !extra.trim().is_empty() {
        let to = Path::new(extra.trim());
        // Copying a file onto itself would empty it.
        if same_dir(to, &dir) {
            return Err("folder kedua sama dengan folder utama".into());
        }
        copy_whole(&file, &to.join(&name)).map_err(|e| format!("salinan kedua ke {} gagal: {e}", extra.trim()))?;
        prune(to);
    }
    Ok(file)
}
/// Copies under another name first: a stick pulled out halfway must not leave
/// half a file that looks like today's backup, or spoil the good one before it.
fn copy_whole(from: &Path, to: &Path) -> std::io::Result<()> {
    let part = to.with_extension("tmp");
    let done = std::fs::copy(from, &part)
        .and_then(|_| std::fs::OpenOptions::new().write(true).open(&part)?.sync_all())
        .and_then(|_| std::fs::rename(&part, to));
    if done.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    done
}
pub fn same_dir(a: &Path, b: &Path) -> bool {
    matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

pub fn last_backup(data: &Path) -> Option<String> {
    dated(&data.join("backup")).pop().map(|n| n[4..14].to_string())
}
/// When today's copy was made, in milliseconds.
pub fn backup_time(data: &Path) -> Option<i64> {
    let f = data.join("backup").join(format!("pos-{}.db", Local::now().format("%Y-%m-%d")));
    let t = std::fs::metadata(f).ok()?.modified().ok()?;
    Some(t.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64)
}
/// Whether today's copy is in every folder it should be in.
pub fn backed_up_today(data: &Path, extra: &str) -> bool {
    let name = format!("pos-{}.db", Local::now().format("%Y-%m-%d"));
    data.join("backup").join(&name).exists() && (extra.trim().is_empty() || Path::new(extra.trim()).join(&name).exists())
}

/// A copy that can be put back, with enough about it to recognise the right one.
#[derive(Serialize, Debug)]
pub struct Copy {
    pub name: String,
    /// Found in the second folder.
    pub second: bool,
    pub shop: String,
    pub sales: i64,
    pub last_sale: Option<i64>,
}
fn describe(file: &Path) -> Res<(String, i64, Option<i64>)> {
    let c = Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    if !(1..=LATEST).contains(&version(&c)?) {
        return Err(rusqlite::Error::InvalidQuery);
    }
    let (n, last) = c.query_row("SELECT COUNT(*),MAX(at) FROM sales", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok((shop(&c)?.name, n, last))
}
pub fn copies(data: &Path, extra: &str) -> Vec<Copy> {
    let mut out = Vec::new();
    for (second, dir) in [(false, data.join("backup")), (true, PathBuf::from(extra.trim()))] {
        if second && extra.trim().is_empty() {
            continue;
        }
        for name in std::fs::read_dir(&dir).into_iter().flatten().filter_map(|e| e.ok()?.file_name().into_string().ok()).filter(|n| n.ends_with(".db")) {
            if let Ok((shop, sales, last_sale)) = describe(&dir.join(&name)) {
                out.push(Copy { name, second, shop, sales, last_sale });
            }
        }
    }
    out.sort_by(|a, b| (b.last_sale, &b.name).cmp(&(a.last_sale, &a.name)));
    out
}

/// Puts a copy back in place of everything there is now, after saving what is
/// there now. The live file is only replaced once the copy proved good.
pub fn restore(c: &mut Connection, data: &Path, from: &Path) -> Result<PathBuf, String> {
    let text = |e: rusqlite::Error| e.to_string();
    let dir = data.join("backup");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // Worked on beside the original, which stays as it was.
    let work = data.join("dipulihkan.tmp");
    let clean = || ["dipulihkan.tmp", "dipulihkan.tmp-wal", "dipulihkan.tmp-shm"].iter().for_each(|f| drop(std::fs::remove_file(data.join(f))));
    clean();
    let result = (|| {
        std::fs::copy(from, &work).map_err(|e| e.to_string())?;
        let old = Connection::open(&work).map_err(text)?;
        let check: String = old.query_row("PRAGMA quick_check", [], |r| r.get(0)).map_err(text)?;
        if check != "ok" || !(1..=LATEST).contains(&version(&old).map_err(text)?) {
            return Err("cadangan ini rusak atau dibuat program yang lebih baru".into());
        }
        let old = setup(old).map_err(text)?;
        // The online copy stays connected as it is now, and gets everything again.
        old.execute("DELETE FROM sync_state", []).map_err(text)?;
        if let Some(l) = crate::sync::link(c).map_err(text)? {
            crate::sync::connect(&old, &l.url, &l.token).map_err(text)?;
        }
        let safe = dir.join(format!("sebelum-pulih-{}.db", Local::now().format("%Y-%m-%d-%H%M%S%3f")));
        copy_into(c, &safe)?;
        let b = rusqlite::backup::Backup::new(&old, c).map_err(text)?;
        b.run_to_completion(1000, std::time::Duration::from_millis(50), None).map_err(text)?;
        Ok(safe)
    })();
    clean();
    result
}
