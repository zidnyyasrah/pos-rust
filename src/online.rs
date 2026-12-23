//! The online side, started with `pos online` on a server: takes in what the shop
//! sends (see sync.rs) and shows it to the owner. Nothing here can change the shop.
use crate::sync::{self, Batch, Hello, TABLES};
use crate::{App, Fail, Out, S, bad, db, desktop, insight, sell, users};
use axum::{
    Json, Router,
    body::Body,
    extract::{ConnectInfo, DefaultBodyLimit, Path, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use futures_util::StreamExt;
use rusqlite::{Connection, OptionalExtension, params_from_iter, types::Value as Sql};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;

const STAY: Duration = Duration::from_secs(7 * 86_400);
const TRIES: u32 = 8;
const PAUSE: Duration = Duration::from_secs(15 * 60);

#[derive(Serialize, Deserialize, Default, Clone)]
struct Config {
    /// "Kode sambungan": lets the shop, and only the shop, send data here.
    token: String,
    password: Option<String>,
    offset: Option<i32>,
}
fn config_file() -> PathBuf {
    desktop::data_dir().join("online.json")
}
impl Config {
    fn load() -> std::io::Result<Config> {
        match std::fs::read(config_file()) {
            Ok(b) => Ok(serde_json::from_slice(&b)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let c = Config { token: users::token(), ..Default::default() };
                c.save()?;
                Ok(c)
            }
            Err(e) => Err(e),
        }
    }
    fn save(&self) -> std::io::Result<()> {
        use std::io::Write;
        let tmp = config_file().with_extension("tmp");
        let _ = std::fs::remove_file(&tmp);
        let mut o = std::fs::OpenOptions::new();
        o.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
        let mut f = o.open(&tmp)?;
        f.write_all(&serde_json::to_vec(self)?)?;
        f.sync_all()?;
        std::fs::rename(tmp, config_file())
    }
}

/// Chooses the data folder and the shop's time zone. Call before any thread starts.
pub fn prepare() -> std::io::Result<()> {
    if std::env::var_os("POS_DATA").is_none() {
        // Safety: still the only thread.
        unsafe { std::env::set_var("POS_DATA", desktop::data_dir().with_file_name("kasir-online")) };
    }
    std::fs::create_dir_all(desktop::data_dir())?;
    let c = Config::load()?;
    // Reports cut days at the shop's midnight, wherever the server is.
    let m = c.offset.unwrap_or(7 * 60);
    unsafe { std::env::set_var("TZ", format!("SHOP{}{}:{:02}", if m < 0 { "+" } else { "-" }, m.abs() / 60, m.abs() % 60)) };
    Ok(())
}
pub fn code() -> std::io::Result<String> {
    Ok(Config::load()?.token)
}

pub struct Online {
    config: Mutex<Config>,
    live: Mutex<HashMap<String, Instant>>,
    tries: Mutex<HashMap<String, (u32, Instant)>>,
    /// One password is worked out at a time: each takes 19 MB.
    hashing: Mutex<()>,
    receiving: tokio::sync::Mutex<()>,
}
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |x, (a, b)| x | (a ^ b)) == 0
}
fn cookie(h: &HeaderMap) -> &str {
    h.get(header::COOKIE).and_then(|v| v.to_str().ok()).into_iter().flat_map(|s| s.split(';')).find_map(|p| p.trim().strip_prefix("kasir=")).unwrap_or("")
}
impl Online {
    pub fn load() -> std::io::Result<Online> {
        Ok(Online { config: Mutex::new(Config::load()?), live: Default::default(), tries: Default::default(), hashing: Default::default(), receiving: Default::default() })
    }
    /// The owner, who may look at reports and nothing else.
    pub fn who(&self, h: &HeaderMap) -> Option<users::User> {
        lock(&self.live).get(cookie(h)).filter(|t| t.elapsed() < STAY)?;
        Some(users::User { id: 0, name: "Pemilik".into(), role: "supervisor".into(), perms: vec!["report".into()] })
    }
    fn shop(&self, h: &HeaderMap) -> Result<(), Fail> {
        let given = h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).unwrap_or("");
        if same(given, &lock(&self.config).token) { Ok(()) } else { Err(Fail(StatusCode::UNAUTHORIZED, "Kode sambungan salah".into())) }
    }
    fn change(&self, f: impl FnOnce(&mut Config)) -> Result<(), Fail> {
        let mut c = lock(&self.config);
        let mut new = c.clone();
        f(&mut new);
        new.save().map_err(|e| {
            desktop::log(&format!("online.json: {e}"));
            Fail(StatusCode::INTERNAL_SERVER_ERROR, "server tidak bisa menyimpan pengaturan".into())
        })?;
        *c = new;
        Ok(())
    }
}
fn online(a: &App) -> &Online {
    a.online.as_ref().expect("online mode")
}
fn right_version(v: i64) -> Result<(), Fail> {
    let m = if v > db::LATEST { "program di server lebih lama dari program kasir, perbarui dulu" } else { "program kasir lebih lama dari program di server, perbarui dulu" };
    if v == db::LATEST { Ok(()) } else { Err(Fail(StatusCode::UPGRADE_REQUIRED, m.into())) }
}

async fn hello(State(a): S, h: HeaderMap, body: Body) -> Out {
    let o = online(&a);
    o.shop(&h)?;
    let x: Hello = small(body, 10_000).await?;
    right_version(x.version)?;
    if x.password.as_ref().is_some_and(|p| !p.starts_with("$argon2id$")) || x.offset.abs() > 14 * 60 {
        return Err(bad("permintaan tidak dikenal"));
    }
    if x.password.is_none() && lock(&o.config).password.is_none() {
        return Err(bad("isi kata sandi untuk masuk online"));
    }
    let moved = x.offset != lock(&o.config).offset.unwrap_or(7 * 60);
    o.change(|c| {
        c.offset = Some(x.offset);
        if x.password.is_some() {
            c.password = x.password.clone();
        }
    })?;
    if x.password.is_some() {
        lock(&o.live).clear(); // everyone signs in again with the new one
    }
    if moved {
        // The time zone can only be set at the start.
        tokio::spawn(async {
            tokio::time::sleep(Duration::from_millis(500)).await;
            restart();
        });
    }
    Ok(Json(json!({})))
}
fn restart() {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let e = std::process::Command::new(std::env::current_exe().unwrap_or_default()).args(std::env::args_os().skip(1)).exec();
        desktop::log(&format!("tidak bisa mulai ulang: {e}"));
    }
    std::process::exit(1);
}
async fn small<T: serde::de::DeserializeOwned>(body: Body, limit: usize) -> Result<T, Fail> {
    let b = axum::body::to_bytes(body, limit).await.map_err(|_| bad("kiriman terpotong"))?;
    serde_json::from_slice(&b).map_err(|_| bad("permintaan tidak dikenal"))
}

/// Puts a delivery in place. False when it does not follow what is already here.
pub fn apply(c: &mut Connection, b: &Batch) -> Result<bool, Fail> {
    let t = c.transaction()?;
    let mark = db::get(&t, "mark")?.unwrap_or_default();
    if mark.is_empty() || (mark != b.next && mark != b.prev) {
        return Ok(false);
    }
    if mark != b.next {
        for x in &b.tables {
            let lines = x.name == "sale_lines";
            if !lines && !TABLES.contains(&x.name.as_str()) {
                return Err(bad("tabel tidak dikenal"));
            }
            let known: Vec<String> = t.prepare(&format!("SELECT name FROM pragma_table_info('{}')", x.name))?.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
            if x.cols.len() != known.len() || x.cols.iter().any(|k| !known.contains(k)) || x.rows.iter().any(|r| r.len() != known.len()) {
                return Err(bad("kolom tidak dikenal"));
            }
            if lines {
                // A sale always brings all its lines.
                let at = x.cols.iter().position(|k| k == "sale_id").unwrap();
                let mut old = t.prepare("DELETE FROM sale_lines WHERE sale_id=?1")?;
                for r in &x.rows {
                    old.execute([r[at].as_i64()])?;
                }
            }
            let marks = vec!["?"; known.len()].join(",");
            let mut put = t.prepare(&format!("INSERT OR REPLACE INTO {} ({}) VALUES ({marks})", x.name, x.cols.join(",")))?;
            for r in &x.rows {
                put.execute(params_from_iter(r.iter().map(|v| match v {
                    Value::Number(n) => n.as_i64().map_or(Sql::Null, Sql::Integer),
                    Value::String(s) => Sql::Text(s.clone()),
                    _ => Sql::Null,
                })))?;
            }
        }
        db::set(&t, "mark", &b.next)?;
    }
    db::set(&t, "shop", &b.shop.to_string())?;
    db::set(&t, "seen", &db::now().to_string())?;
    t.commit()?;
    Ok(true)
}
async fn changes(State(a): S, h: HeaderMap, body: Body) -> Out {
    online(&a).shop(&h)?;
    let b: Batch = small(body, 64 << 20).await?;
    right_version(b.version)?;
    let _one = online(&a).receiving.lock().await;
    if a.db(|c| apply(c, &b))? { Ok(Json(json!({}))) } else { Err(Fail::stale("perlu data lengkap")) }
}
/// Replaces the copy with a whole new one, all at once.
pub fn replace(c: &mut Connection, file: &std::path::Path, next: &str) -> Result<(), String> {
    let text = |e: rusqlite::Error| e.to_string();
    let new = Connection::open(file).map_err(text)?;
    let ok: String = new.query_row("PRAGMA quick_check", [], |r| r.get(0)).map_err(text)?;
    let v: i64 = new.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(text)?;
    if ok != "ok" || v != db::LATEST {
        return Err(format!("kiriman rusak ({ok}, versi {v})"));
    }
    new.execute("DELETE FROM sync_state", []).map_err(text)?;
    db::set(&new, "mark", next).map_err(text)?;
    db::set(&new, "seen", &db::now().to_string()).map_err(text)?;
    rusqlite::backup::Backup::new(&new, c).map_err(text)?.run_to_completion(5000, Duration::from_millis(5), None).map_err(text)
}
async fn full(State(a): S, h: HeaderMap, body: Body) -> Out {
    let o = online(&a);
    o.shop(&h)?;
    let of = |k: &str| h.get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    right_version(of("x-version").parse().unwrap_or(0))?;
    let next = of("x-next");
    if next.len() < 16 {
        return Err(bad("permintaan tidak dikenal"));
    }
    let _one = o.receiving.lock().await;
    let (zip, file) = (a.data.join("masuk.gz"), a.data.join("masuk.db"));
    let result = async {
        let mut f = tokio::fs::File::create(&zip).await.map_err(|e| e.to_string())?;
        let mut parts = body.into_data_stream();
        while let Some(p) = parts.next().await {
            f.write_all(&p.map_err(|e| e.to_string())?).await.map_err(|e| e.to_string())?;
        }
        f.flush().await.map_err(|e| e.to_string())?;
        tokio::task::block_in_place(|| sync::unpack(&zip, &file)).map_err(|e| e.to_string())?;
        a.db(|c| replace(c, &file, &next))
    }
    .await;
    for f in [&zip, &file] {
        let _ = std::fs::remove_file(f);
    }
    result.map_err(|e| {
        desktop::log(&format!("data lengkap: {e}"));
        bad("server tidak bisa menyimpan kiriman, lihat pos.log di server")
    })?;
    Ok(Json(json!({})))
}

/// Who is asking, for counting wrong passwords. Only a proxy on this machine is believed.
fn caller(peer: IpAddr, h: &HeaderMap) -> String {
    let told = h.get("x-forwarded-for").and_then(|v| v.to_str().ok()).and_then(|s| s.rsplit(',').next()).and_then(|s| s.trim().parse().ok());
    match if peer.is_loopback() { told.unwrap_or(peer) } else { peer } {
        IpAddr::V6(v) => format!("{:?}", &v.segments()[..4]), // one home has a whole /64
        v => v.to_string(),
    }
}
#[derive(Deserialize)]
struct Login {
    password: String,
}
async fn login(State(a): S, ConnectInfo(peer): ConnectInfo<SocketAddr>, h: HeaderMap, Json(l): Json<Login>) -> Result<Response, Fail> {
    let o = online(&a);
    let from = caller(peer.ip(), &h);
    let ok = tokio::task::block_in_place(|| {
        let _one = lock(&o.hashing);
        {
            let mut t = lock(&o.tries);
            t.retain(|_, (_, at)| at.elapsed() < PAUSE);
            if t.get(&from).is_some_and(|t| t.0 >= TRIES) {
                return Err(Fail::wait("Terlalu banyak salah. Coba lagi 15 menit lagi."));
            }
        }
        let Some(saved) = lock(&o.config).password.clone() else { return Err(bad("Toko belum tersambung. Atur dulu di program kasir, Pengaturan > Online.")) };
        let ok = l.password.len() <= 200 && users::matches(&saved, &l.password);
        let mut t = lock(&o.tries);
        if ok {
            t.remove(&from);
        } else {
            let e = t.entry(from).or_insert((0, Instant::now()));
            *e = (e.0 + 1, Instant::now());
        }
        Ok(ok)
    })?;
    if !ok {
        return Err(Fail::denied("Kata sandi salah"));
    }
    let key = users::token();
    let mut live = lock(&o.live);
    live.retain(|_, t| t.elapsed() < STAY);
    live.insert(key.clone(), Instant::now());
    Ok(([(header::SET_COOKIE, format!("kasir={key}; Path=/; Max-Age={}; HttpOnly; Secure; SameSite=Strict", STAY.as_secs()))], Json(json!({"token": ""}))).into_response())
}
async fn logout(State(a): S, h: HeaderMap) -> Out {
    lock(&online(&a).live).remove(cookie(&h));
    Ok(Json(json!({})))
}

fn seen(c: &Connection) -> Result<Option<i64>, Fail> {
    Ok(db::get(c, "seen")?.and_then(|s| s.parse().ok()))
}
/// Changes whenever something new came in.
fn rev(c: &Connection) -> Result<String, Fail> {
    Ok(db::get(c, "mark")?.unwrap_or_default().chars().take(8).collect())
}
async fn status(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["report"])?;
    a.db(|c| Ok(Json(json!({"at": seen(c)?, "now": db::now(), "rev": rev(c)?}))))
}
fn goods(c: &Connection) -> Result<Vec<sell::Product>, Fail> {
    Ok(sell::products(c)?)
}
async fn products(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["report"])?;
    a.read(goods).map(|p| Json(json!(p)))
}
async fn boot(State(a): S, h: HeaderMap) -> Out {
    let me = a.who(&h).ok();
    let (name, products, at, rev) = if me.is_some() { a.read(|c| Ok((db::shop(c)?.name, goods(c)?, seen(c)?, rev(c)?)))? } else { ("Laporan toko".into(), vec![], None, String::new()) };
    Ok(Json(json!({
        "setup": false, "register": 1, "me": me, "users": [], "shift": null, "products": products, "bundles": [], "popular": [], "backup_error": null,
        "approvers": {"void": [], "discount": []}, "shop": {"name": name, "free_discount": 0, "virtual": false}, "online": {"at": at, "now": db::now(), "rev": rev},
    })))
}
async fn dashboard(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["report"])?;
    a.read(|c| insight::dashboard(c, chrono::Local::now(), db::shop(c)?.expiry_days)).map(Json)
}
async fn sale_one(State(a): S, h: HeaderMap, Path(id): Path<i64>) -> Out {
    a.can(&h, &["report"])?;
    a.read(|c| {
        c.query_row("SELECT 1 FROM sales WHERE id=?1", [id], |_| Ok(())).optional()?.ok_or_else(|| bad("Transaksi tidak ditemukan"))?;
        sell::sale(c, id, &db::shop(c)?)
    })
    .map(Json)
}

async fn guard(req: Request, next: Next) -> Response {
    let api = req.uri().path().starts_with("/api/");
    let mut r = next.run(req).await;
    let h = r.headers_mut();
    h.insert("x-frame-options", HeaderValue::from_static("DENY"));
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    h.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    h.insert("x-robots-tag", HeaderValue::from_static("noindex"));
    if api {
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    r
}
pub fn router(app: Arc<App>) -> Router {
    let api = Router::new()
        .route("/boot", get(boot))
        .route("/login", post(login))
        .route("/logout", post(logout))
        .route("/status", get(status))
        .route("/products", get(products))
        .route("/dashboard", get(dashboard))
        .route("/report", get(crate::report))
        .route("/analysis", get(crate::analysis))
        .route("/sales", get(crate::sale_list))
        .route("/sales/{id}", get(sale_one))
        .route("/shifts", get(crate::shift_list))
        .route("/shifts/{id}", get(crate::shift_one))
        .route("/sync/hello", post(hello))
        .route("/sync/changes", post(changes))
        .route("/sync/full", post(full))
        .fallback(|| async { StatusCode::NOT_FOUND });
    Router::new().nest("/api", api).fallback(get(crate::ui)).layer(DefaultBodyLimit::max(64 * 1024)).layer(middleware::from_fn(guard)).with_state(app)
}
pub async fn serve() -> Result<(), Box<dyn std::error::Error>> {
    let addr = std::env::var("POS_ADDR").unwrap_or_else(|_| "127.0.0.1:7879".into());
    let data = desktop::data_dir();
    let c = db::open(&data.join("pos.db"))?;
    // Rows arrive in any order, and were already checked in the shop.
    c.execute_batch("PRAGMA foreign_keys=OFF;")?;
    let app = App::build(c, data.clone(), Some(Online::load()?));
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    println!("Laporan online siap di http://{addr}, data di {}", data.display());
    println!("Kode sambungan untuk program kasir: jalankan `pos online kode`");
    axum::serve(listener, router(app).into_make_service_with_connect_info::<SocketAddr>()).await?;
    Ok(())
}
