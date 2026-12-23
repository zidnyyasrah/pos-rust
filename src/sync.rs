//! Keeps a view-only copy of the shop online. The shop's own database stays the
//! real one: a sale never waits for this, and without internet the changes queue up.
//!
//! Triggers write every changed row to `sync_log` in the same transaction as the
//! change. This sends those rows as they are now, so sending twice does no harm.
//! Both sides remember the `mark` of the last delivery. When the marks differ,
//! after a restore for example, the whole database is sent again.
use crate::db::{self, Res};
use crate::{App, desktop};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params, types::ValueRef};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Logged and sent by id. Lines of a sale travel with the sale.
pub const TABLES: [&str; 8] = ["users", "products", "shifts", "cash_moves", "sales", "stock_docs", "stock_moves", "batches"];
/// Never leaves the shop: PINs, cost prices, and photos that are not sent.
const HIDDEN: [(&str, &str, &str); 4] = [("users", "pin", "''"), ("products", "cost", "0"), ("products", "photo", "0"), ("sale_lines", "cost", "0")];
const AT_ONCE: i64 = 1000;
const BEAT: Duration = Duration::from_secs(60);

#[derive(Serialize, Deserialize)]
pub struct Table {
    pub name: String,
    pub cols: Vec<String>,
    pub rows: Vec<Vec<Value>>,
}
#[derive(Serialize, Deserialize)]
pub struct Batch {
    pub version: i64,
    /// The mark the other side should have now, and the one it has afterwards.
    pub prev: String,
    pub next: String,
    pub shop: Value,
    pub tables: Vec<Table>,
}
#[derive(Serialize, Deserialize)]
pub struct Hello {
    pub version: i64,
    /// Minutes east of UTC, so that a day starts when it does in the shop.
    pub offset: i32,
    /// A finished hash, or None to keep the old one.
    pub password: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Link {
    pub url: String,
    pub token: String,
    pub mark: String,
    /// Sent, but not yet known to have arrived.
    pub next: String,
    pub upto: i64,
}
pub fn link(c: &Connection) -> Res<Option<Link>> {
    c.query_row("SELECT url,token,mark,next,upto FROM sync_state", [], |r| Ok(Link { url: r.get(0)?, token: r.get(1)?, mark: r.get(2)?, next: r.get(3)?, upto: r.get(4)? })).optional()
}
/// Starts from nothing: the first delivery is the whole database.
pub fn connect(c: &Connection, url: &str, token: &str) -> Res<()> {
    c.execute("INSERT OR REPLACE INTO sync_state (id,url,token) VALUES (1,?1,?2)", [url, token]).map(drop)
}
pub fn disconnect(c: &mut Connection) -> Res<()> {
    let t = c.transaction()?;
    t.execute_batch("DELETE FROM sync_state; DELETE FROM sync_log;")?;
    t.commit()
}
fn announce(c: &Connection, next: &str, upto: i64) -> Res<()> {
    c.execute("UPDATE sync_state SET next=?1,upto=?2", params![next, upto]).map(drop)
}
/// Forgets what arrived. Does nothing when the data was replaced meanwhile.
fn arrived(c: &mut Connection, next: &str, upto: i64) -> Res<()> {
    let t = c.transaction()?;
    if t.execute("UPDATE sync_state SET mark=next,next='',upto=0 WHERE next=?1", [next])? > 0 {
        t.execute("DELETE FROM sync_log WHERE seq<=?1", [upto])?;
    }
    t.commit()
}
/// What the online side may know about the shop: enough for reports and receipts.
fn public_shop(c: &Connection) -> Res<Value> {
    let s = db::shop(c)?;
    Ok(json!({"name": s.name, "address": s.address, "footer": s.footer, "expiry_days": s.expiry_days, "printer": {"paper": s.printer.paper},
        // The logo stays in the shop, so its line does too.
        "receipt": {"logo": false, "big_name": s.receipt.big_name, "compact": s.receipt.compact, "cashier": s.receipt.cashier, "saved": s.receipt.saved, "code": s.receipt.code}}))
}

/// Last log entry of the next delivery, or 0 when there is nothing to send.
fn next_stop(c: &Connection) -> Res<i64> {
    c.query_row("SELECT COALESCE(MAX(seq),0) FROM (SELECT seq FROM sync_log ORDER BY seq LIMIT ?1)", [AT_ONCE], |r| r.get(0))
}
pub fn collect(c: &Connection, prev: &str, next: &str, upto: i64) -> Res<Batch> {
    let changed = |tbl: &str| format!("SELECT row FROM sync_log WHERE tbl='{tbl}' AND seq<={upto}");
    let mut tables = Vec::new();
    for tbl in TABLES {
        tables.push(read(c, tbl, &format!("id IN ({}) ORDER BY id", changed(tbl)))?);
    }
    tables.push(read(c, "sale_lines", &format!("sale_id IN ({}) ORDER BY rowid", changed("sales")))?);
    tables.retain(|t| !t.rows.is_empty());
    Ok(Batch { version: db::LATEST, prev: prev.into(), next: next.into(), shop: public_shop(c)?, tables })
}
fn read(c: &Connection, tbl: &str, which: &str) -> Res<Table> {
    let mut s = c.prepare(&format!("SELECT * FROM {tbl} WHERE {which}"))?;
    let cols: Vec<String> = s.column_names().into_iter().map(String::from).collect();
    let hide: Vec<Option<Value>> =
        cols.iter().map(|col| HIDDEN.iter().find(|h| h.0 == tbl && h.1 == col).map(|h| if h.2 == "0" { json!(0) } else { json!("") })).collect();
    let rows = s
        .query_map([], |r| {
            (0..hide.len())
                .map(|i| {
                    if let Some(v) = &hide[i] {
                        return Ok(v.clone());
                    }
                    Ok(match r.get_ref(i)? {
                        ValueRef::Integer(n) => n.into(),
                        ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned().into(),
                        _ => Value::Null,
                    })
                })
                .collect()
        })?
        .collect::<Res<_>>()?;
    Ok(Table { name: tbl.into(), cols, rows })
}

/// Writes everything to a file fit to leave the shop. Returns the last log entry in it.
pub fn snapshot(c: &Connection, file: &Path) -> Res<i64> {
    let _ = std::fs::remove_file(file);
    c.execute("VACUUM INTO ?1", [file.to_string_lossy()])?;
    let s = Connection::open(file)?;
    let upto = s.query_row("SELECT COALESCE(MAX(seq),0) FROM sync_log", [], |r| r.get(0))?;
    let shop = public_shop(&s)?.to_string();
    // The link goes first, so that the triggers stay quiet.
    s.execute_batch("PRAGMA foreign_keys=OFF; PRAGMA synchronous=OFF; BEGIN; DELETE FROM sync_state; DELETE FROM sync_log; DELETE FROM settings; DELETE FROM photos;
        DELETE FROM bundle_lines; DELETE FROM bundles; DELETE FROM batch_moves; DELETE FROM stock_doc_lines;")?;
    for (tbl, col, v) in HIDDEN {
        s.execute_batch(&format!("UPDATE {tbl} SET {col}={v};"))?;
    }
    db::set(&s, "shop", &shop)?;
    // Without VACUUM the deleted rows could still be read from the file.
    s.execute_batch("COMMIT; VACUUM;")?;
    Ok(upto)
}

#[derive(Default)]
pub struct Status {
    /// When the online side last confirmed that it is up to date.
    pub at: Option<i64>,
    pub error: Option<String>,
    fails: u32,
    retry: Option<Instant>,
}

const NO_NET: &str = "server tidak terjangkau";
/// An error someone has to look at. A short time without internet is not one.
pub fn worry(c: &Connection, s: &Status) -> Res<Option<String>> {
    let Some(e) = &s.error else { return Ok(None) };
    let first: Option<i64> = c.query_row("SELECT MIN(s.at) FROM sync_log l JOIN sales s ON s.id=l.row WHERE l.tbl='sales'", [], |r| r.get(0))?;
    Ok((e != NO_NET || first.is_some_and(|t| db::now() - t > 86_400_000)).then(|| e.clone()))
}

pub enum Trouble {
    /// The marks differ: only the whole database helps.
    Behind,
    Other(String),
}
type Sent<T> = Result<T, Trouble>;
fn text(e: impl std::fmt::Display) -> Trouble {
    Trouble::Other(e.to_string())
}

/// `https://toko.example.com`. Plain http only to this same computer, for tests.
pub fn clean_url(s: &str) -> Option<String> {
    let s = s.trim().trim_end_matches('/');
    let s = if s.contains("://") { s.to_string() } else { format!("https://{s}") };
    let (scheme, host) = s.split_once("://")?;
    let name = host.split(':').next()?;
    let fine = !host.is_empty() && host.chars().all(|c| c.is_ascii_alphanumeric() || ".-:".contains(c));
    (fine && (scheme == "https" || (scheme == "http" && matches!(name, "localhost" | "127.0.0.1")))).then_some(s)
}
#[allow(deprecated)] // only a note that ring has no post-quantum algorithms
fn post(url: &str, token: &str, path: &str, limit: Duration, headers: &[(&str, &str)], body: impl ureq::AsSendBody) -> Sent<()> {
    static CRYPTO: std::sync::Once = std::sync::Once::new();
    CRYPTO.call_once(|| drop(rustls::crypto::ring::default_provider().install_default()));
    // No redirects: the code must reach this address and no other.
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_connect(Some(Duration::from_secs(10))).timeout_global(Some(limit)).http_status_as_error(false).max_redirects(0).build().into();
    let mut r = agent.post(format!("{url}/api/sync/{path}")).header("authorization", format!("Bearer {token}"));
    for (k, v) in headers {
        r = r.header(*k, *v);
    }
    let mut r = r.send(body).map_err(|e| {
        desktop::log(&format!("online: {e}"));
        text(NO_NET)
    })?;
    match r.status().as_u16() {
        200 => Ok(()),
        409 => Err(Trouble::Behind),
        401 => Err(text("kode sambungan ditolak")),
        n => {
            let said = r.body_mut().with_config().limit(10_000).read_to_string().ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()).and_then(|v| Some(v["error"].as_str()?.to_string()));
            Err(Trouble::Other(said.unwrap_or_else(|| format!("alamat ini bukan server toko (jawaban {n})"))))
        }
    }
}
pub fn hello(url: &str, token: &str, password: Option<String>) -> Sent<()> {
    let h = Hello { version: db::LATEST, offset: chrono::Local::now().offset().local_minus_utc() / 60, password };
    post(url, token, "hello", Duration::from_secs(20), &[], serde_json::to_vec(&h).unwrap().as_slice())
}
fn send(l: &Link, b: &Batch) -> Sent<()> {
    post(&l.url, &l.token, "changes", Duration::from_secs(60), &[], serde_json::to_vec(b).unwrap().as_slice())
}

/// Brings the online copy up to date. Returns whether anything was sent.
fn deliver(app: &App, beat: bool) -> Sent<bool> {
    let Some(l) = app.db(|c| link(c)).map_err(text)? else { return Ok(false) };
    // First settle a delivery whose answer got lost.
    let (next, upto) = if !l.next.is_empty() {
        (l.next.clone(), l.upto)
    } else if l.mark.is_empty() {
        return full(app, &l);
    } else {
        match app.db(|c| next_stop(c)).map_err(text)? {
            0 if beat => (l.mark.clone(), 0),
            0 => return Ok(false),
            n => (crate::users::token(), n),
        }
    };
    if next != l.mark && l.next.is_empty() {
        app.db(|c| announce(c, &next, upto)).map_err(text)?;
    }
    let batch = app.read(|c| Ok(collect(c, &l.mark, &next, upto)?)).map_err(|e| Trouble::Other(e.1))?;
    match send(&l, &batch) {
        Err(Trouble::Behind) => full(app, &l),
        r => {
            r?;
            app.db(|c| arrived(c, &next, upto)).map_err(text)?;
            Ok(upto > 0)
        }
    }
}
fn full(app: &App, l: &Link) -> Sent<bool> {
    let (file, zip) = (app.data.join("online.tmp"), app.data.join("online.tmp.gz"));
    let result = (|| {
        let upto = app.read(|_| Ok(())).map_err(|e| Trouble::Other(e.1)).and_then(|_| {
            let c = Connection::open_with_flags(app.data.join("pos.db"), OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(text)?;
            snapshot(&c, &file).map_err(text)
        })?;
        let mut gz = flate2::write::GzEncoder::new(std::fs::File::create(&zip).map_err(text)?, flate2::Compression::fast());
        std::io::copy(&mut std::fs::File::open(&file).map_err(text)?, &mut gz).map_err(text)?;
        gz.finish().and_then(|mut f| f.flush()).map_err(text)?;
        let next = crate::users::token();
        app.db(|c| announce(c, &next, upto)).map_err(text)?;
        let body = std::fs::File::open(&zip).map_err(text)?;
        post(&l.url, &l.token, "full", Duration::from_secs(3600), &[("x-next", &next), ("x-version", &db::LATEST.to_string())], body)?;
        app.db(|c| arrived(c, &next, upto)).map_err(text)?;
        Ok(true)
    })();
    for f in [&file, &zip] {
        let _ = std::fs::remove_file(f);
    }
    result
}
/// Unpacks a delivered snapshot next to the live file.
pub fn unpack(zip: &Path, to: &Path) -> std::io::Result<()> {
    let mut gz = flate2::read::GzDecoder::new(std::fs::File::open(zip)?).take(20 << 30);
    std::io::copy(&mut gz, &mut std::fs::File::create(to)?).map(drop)
}

/// Runs for as long as the program does, on a thread of its own.
pub fn run(app: Arc<App>) {
    let mut last = Instant::now() - BEAT;
    loop {
        std::thread::sleep(Duration::from_secs(2));
        if app.sync().retry.is_some_and(|t| t > Instant::now()) {
            continue;
        }
        let beat = last.elapsed() >= BEAT || app.sync().fails > 0;
        loop {
            match deliver(&app, beat) {
                Ok(sent) => {
                    if sent || beat {
                        last = Instant::now();
                        *app.sync() = Status { at: Some(db::now()), ..Default::default() };
                    }
                    if !sent {
                        break;
                    }
                }
                Err(e) => {
                    let e = match e {
                        Trouble::Behind => "server menolak data".into(),
                        Trouble::Other(e) => e,
                    };
                    let mut s = app.sync();
                    if s.error.as_ref() != Some(&e) {
                        desktop::log(&format!("online: {e}"));
                    }
                    s.fails += 1;
                    s.retry = Some(Instant::now() + Duration::from_secs(3 << s.fails.min(4)));
                    s.error = Some(e);
                    break;
                }
            }
        }
    }
}
