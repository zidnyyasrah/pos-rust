//! Shop server: one program with the sell screen, the database and the devices.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
mod db;
mod desktop;
mod import;
mod printer;
mod sell;
mod stock;
#[cfg(test)]
mod tests;

use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::{HeaderMap, StatusCode, Uri, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
};
use rusqlite::{Connection, OptionalExtension, params};
use rust_embed::RustEmbed;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

/// The built web UI. Run `npm run build` in `web/` before compiling.
#[derive(RustEmbed)]
#[folder = "web/dist"]
struct Ui;

const SAMPLES: &str = include_str!("../data/products.json");
/// This PC's register. Registers 2 and 3 will get their own number.
const REGISTER: i64 = 1;
const OWNER_IDLE: Duration = Duration::from_secs(10 * 60);

/// A message for the cashier, in Indonesian, with its HTTP status.
#[derive(Debug)]
pub struct Fail(StatusCode, pub String);
pub fn bad(m: impl Into<String>) -> Fail {
    Fail(StatusCode::BAD_REQUEST, m.into())
}
impl Fail {
    /// The screen's product list is out of date and must be loaded again.
    fn stale(m: impl Into<String>) -> Fail {
        Fail(StatusCode::CONFLICT, m.into())
    }
}
impl From<rusqlite::Error> for Fail {
    fn from(e: rusqlite::Error) -> Self {
        desktop::log(&format!("database: {e}"));
        Fail(StatusCode::INTERNAL_SERVER_ERROR, "Database bermasalah. Lihat pos.log.".into())
    }
}
impl IntoResponse for Fail {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error": self.1}))).into_response()
    }
}
type Out = Result<Json<Value>, Fail>;

pub struct App {
    db: Mutex<Connection>,
    data: PathBuf,
    owners: Mutex<HashMap<String, Instant>>,
    tries: Mutex<(u32, Option<Instant>)>,
    printing: Mutex<()>,
}
type S = State<Arc<App>>;

impl App {
    pub fn new(c: Connection, data: PathBuf) -> Arc<App> {
        Arc::new(App { db: Mutex::new(c), data, owners: Default::default(), tries: Default::default(), printing: Mutex::new(()) })
    }
    fn db<T>(&self, f: impl FnOnce(&mut Connection) -> T) -> T {
        tokio::task::block_in_place(|| f(&mut self.db.lock().unwrap_or_else(|e| e.into_inner())))
    }
    fn owner(&self, h: &HeaderMap) -> Result<(), Fail> {
        let mut all = self.owners.lock().unwrap();
        all.retain(|_, t| t.elapsed() < OWNER_IDLE);
        match h.get("x-owner").and_then(|v| v.to_str().ok()).and_then(|k| all.get_mut(k)) {
            Some(t) => {
                *t = Instant::now();
                Ok(())
            }
            None => Err(Fail(StatusCode::UNAUTHORIZED, "Masukkan PIN pemilik".into())),
        }
    }
    fn token(&self) -> String {
        let mut b = [0u8; 24];
        getrandom::fill(&mut b).expect("random");
        let key: String = b.iter().map(|b| format!("{b:02x}")).collect();
        self.owners.lock().unwrap().insert(key.clone(), Instant::now());
        key
    }
    async fn print(self: Arc<Self>, text: String, drawer: bool) -> Out {
        let cfg = self.db(|c| db::shop(c))?.printer;
        tokio::task::spawn_blocking(move || {
            let _one_at_a_time = self.printing.lock().unwrap_or_else(|e| e.into_inner());
            printer::send(&cfg, &printer::job(&cfg, &text, drawer)).map(|_| Json(json!({"virtual": cfg.kind == "virtual"}))).map_err(|e| {
                desktop::log(&format!("printer: {e}"));
                Fail(StatusCode::BAD_GATEWAY, format!("Struk belum tercetak: {e}"))
            })
        })
        .await
        .map_err(|_| bad("Printer berhenti mendadak"))?
    }
}

fn hash(pin: &str) -> Result<String, Fail> {
    if !(4..=8).contains(&pin.len()) || !pin.bytes().all(|b| b.is_ascii_digit()) {
        return Err(bad("PIN harus 4 sampai 8 angka"));
    }
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).expect("random");
    let salt = SaltString::encode_b64(&b).unwrap();
    Ok(Argon2::default().hash_password(pin.as_bytes(), &salt).unwrap().to_string())
}

async fn boot(State(a): S) -> Out {
    a.db(|c| {
        let shop = db::shop(c)?;
        let shift = sell::open_shift(c, REGISTER)?.map(|id| sell::summary(c, id)).transpose()?;
        // Cost prices are for the owner only.
        let mut public = sell::products(c)?;
        public.iter_mut().for_each(|p| p.cost = 0);
        Ok(Json(json!({
            "setup": db::get(c, "pin")?.is_none(), "register": REGISTER, "shift": shift, "products": public,
            "shop": {"name": shop.name, "virtual": shop.printer.kind == "virtual"},
        })))
    })
}

#[derive(Deserialize)]
struct Setup {
    name: String,
    pin: String,
    samples: bool,
}
async fn setup(State(a): S, Json(s): Json<Setup>) -> Out {
    let pin = hash(&s.pin)?;
    a.db(|c| {
        let t = c.transaction()?;
        if db::get(&t, "pin")?.is_some() {
            return Err(bad("Toko sudah disiapkan"));
        }
        let mut shop = db::Shop::default();
        if !s.name.trim().is_empty() {
            shop.name = s.name.trim().into();
        }
        db::set(&t, "pin", &pin)?;
        db::set(&t, "shop", &serde_json::to_string(&shop).unwrap())?;
        if s.samples {
            for mut p in serde_json::from_str::<Vec<sell::Product>>(SAMPLES).expect("sample products") {
                p.id = 0;
                sell::save(&t, p, true, "contoh")?;
            }
        }
        t.commit()?;
        Ok(())
    })?;
    Ok(Json(json!({"token": a.token()})))
}

#[derive(Deserialize)]
struct Pin {
    pin: String,
}
async fn unlock(State(a): S, Json(p): Json<Pin>) -> Out {
    // One guess at a time, and a pause after five wrong ones.
    tokio::task::block_in_place(|| {
        let mut tries = a.tries.lock().unwrap();
        if let Some(left) = tries.1.and_then(|t| t.checked_duration_since(Instant::now())) {
            return Err(Fail(StatusCode::TOO_MANY_REQUESTS, format!("Terlalu banyak salah. Coba lagi {} detik lagi.", left.as_secs() + 1)));
        }
        let saved = a.db.lock().unwrap_or_else(|e| e.into_inner());
        let saved = db::get(&saved, "pin")?.ok_or_else(|| bad("Toko belum disiapkan"))?;
        let ok = PasswordHash::new(&saved).is_ok_and(|h| Argon2::default().verify_password(p.pin.as_bytes(), &h).is_ok());
        if ok {
            *tries = (0, None);
            return Ok(Json(json!({"token": a.token()})));
        }
        tries.0 += 1;
        if tries.0 >= 5 {
            *tries = (0, Some(Instant::now() + Duration::from_secs(30)));
        }
        Err(Fail(StatusCode::FORBIDDEN, "PIN salah".into()))
    })
}
async fn change_pin(State(a): S, h: HeaderMap, Json(p): Json<Pin>) -> Out {
    a.owner(&h)?;
    let pin = hash(&p.pin)?;
    a.db(|c| db::set(c, "pin", &pin))?;
    Ok(Json(json!({})))
}

#[derive(Deserialize)]
struct Open {
    cashier: String,
    opening: i64,
}
async fn shift_open(State(a): S, Json(o): Json<Open>) -> Out {
    a.db(|c| {
        let id = sell::start_shift(c, REGISTER, &o.cashier, o.opening)?;
        Ok(Json(sell::summary(c, id)?))
    })
}
async fn shift_now(State(a): S) -> Out {
    a.db(|c| Ok(Json(sell::open_shift(c, REGISTER)?.map(|id| sell::summary(c, id)).transpose()?.into())))
}
#[derive(Deserialize)]
struct Move {
    amount: i64,
    note: String,
}
async fn shift_move(State(a): S, Json(m): Json<Move>) -> Out {
    a.db(|c| {
        let id = sell::cash_move(c, REGISTER, m.amount, &m.note)?;
        Ok(Json(sell::summary(c, id)?))
    })
}
#[derive(Deserialize)]
struct Close {
    counted: i64,
}
async fn shift_close(State(a): S, Json(x): Json<Close>) -> Out {
    let data = a.data.clone();
    a.db(|c| {
        let done = sell::end_shift(c, REGISTER, x.counted)?;
        if let Err(e) = db::backup(c, &data, &db::shop(c)?.backup_dir) {
            desktop::log(&format!("cadangan: {e}"));
        }
        Ok(Json(done))
    })
}

async fn sale_new(State(a): S, Json(s): Json<sell::SaleIn>) -> Out {
    a.db(|c| {
        let id = sell::sell(c, REGISTER, s)?;
        Ok(Json(sell::sale(c, id, &db::shop(c)?)?))
    })
}
async fn sale_one(State(a): S, Path(id): Path<i64>) -> Out {
    a.db(|c| Ok(Json(sell::sale(c, id, &db::shop(c)?)?)))
}
#[derive(Deserialize)]
struct Day {
    day: String,
}
async fn sale_list(State(a): S, Query(q): Query<Day>) -> Out {
    let d: chrono::NaiveDate = q.day.parse().map_err(|_| bad("Tanggal salah"))?;
    let next = d.succ_opt().ok_or_else(|| bad("Tanggal salah"))?;
    a.db(|c| Ok(Json(sell::sales(c, db::day_start(d), db::day_start(next))?.into())))
}
#[derive(Deserialize)]
struct Print {
    drawer: bool,
}
async fn sale_print(State(a): S, Path(id): Path<i64>, Json(p): Json<Print>) -> Out {
    let s = a.db(|c| sell::sale(c, id, &db::shop(c)?))?;
    a.print(s["receipt"].as_str().unwrap().into(), p.drawer).await
}
#[derive(Deserialize)]
struct Void {
    reason: String,
}
async fn sale_void(State(a): S, h: HeaderMap, Path(id): Path<i64>, Json(v): Json<Void>) -> Out {
    a.owner(&h)?;
    a.db(|c| {
        sell::void(c, REGISTER, id, &v.reason)?;
        Ok(Json(sell::sale(c, id, &db::shop(c)?)?))
    })
}

async fn product_list(State(a): S, h: HeaderMap) -> Out {
    a.owner(&h)?;
    a.db(|c| Ok(Json(json!(sell::products(c)?))))
}
async fn product_save(State(a): S, h: HeaderMap, Json(mut p): Json<sell::Product>) -> Out {
    a.owner(&h)?;
    a.db(|c| {
        let t = c.transaction()?;
        // The form may be minutes old: sales made meanwhile must not be undone.
        // Existing stock changes only through purchases, repacking and counts.
        if let Some(now) = sell::find(&t, p.id)? {
            p.stock = now.stock;
        }
        let id = sell::save(&t, p, false, "ubah")?;
        t.commit()?;
        Ok(Json(json!(sell::find(c, id)?)))
    })
}
async fn product_delete(State(a): S, h: HeaderMap, Path(id): Path<i64>) -> Out {
    a.owner(&h)?;
    a.db(|c| c.execute("UPDATE products SET active=0 WHERE id=?1", [id]))?;
    Ok(Json(json!({})))
}
async fn samples_delete(State(a): S, h: HeaderMap) -> Out {
    a.owner(&h)?;
    let n = a.db(|c| c.execute("UPDATE products SET active=0 WHERE sample=1 AND active=1", []))?;
    Ok(Json(json!({"removed": n})))
}
async fn photo_put(State(a): S, h: HeaderMap, Path(id): Path<i64>, body: Bytes) -> Out {
    a.owner(&h)?;
    let mime = match body.as_ref() {
        [0xff, 0xd8, 0xff, ..] => "image/jpeg",
        [0x89, b'P', b'N', b'G', ..] => "image/png",
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "image/webp",
        _ => return Err(bad("Foto harus JPG, PNG, atau WebP")),
    };
    if body.len() > 1_000_000 {
        return Err(bad("Foto terlalu besar"));
    }
    a.db(|c| {
        let t = c.transaction()?;
        if t.execute("UPDATE products SET photo=?2 WHERE id=?1", [id, db::now()])? == 0 {
            return Err(bad("Barang tidak ditemukan"));
        }
        t.execute("INSERT OR REPLACE INTO photos VALUES (?1,?2,?3)", params![id, mime, body.as_ref()])?;
        t.commit()?;
        Ok(Json(json!(sell::find(c, id)?)))
    })
}
async fn photo_get(State(a): S, Path(id): Path<i64>) -> Result<Response, Fail> {
    let row: Option<(String, Vec<u8>)> = a.db(|c| c.query_row("SELECT mime,data FROM photos WHERE product_id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional())?;
    // The address carries the photo's version, so it can be cached forever.
    Ok(match row {
        Some((mime, data)) => ([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "max-age=31536000, immutable".into())], data).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    })
}

async fn stock_alerts(State(a): S, h: HeaderMap) -> Out {
    a.owner(&h)?;
    a.db(|c| Ok(Json(stock::alerts(c, chrono::Local::now().date_naive(), db::shop(c)?.expiry_days)?)))
}
#[derive(Deserialize)]
struct Kind {
    kind: String,
}
async fn stock_docs(State(a): S, h: HeaderMap, Query(q): Query<Kind>) -> Out {
    a.owner(&h)?;
    a.db(|c| Ok(Json(stock::docs(c, &q.kind)?.into())))
}
async fn stock_buy(State(a): S, h: HeaderMap, Json(x): Json<stock::Buy>) -> Out {
    a.owner(&h)?;
    a.db(|c| stock::buy(c, x)).map(|id| Json(json!({"id": id})))
}
async fn stock_repack(State(a): S, h: HeaderMap, Json(x): Json<stock::Repack>) -> Out {
    a.owner(&h)?;
    a.db(|c| stock::repack(c, x)).map(|id| Json(json!({"id": id})))
}
async fn stock_count(State(a): S, h: HeaderMap, Json(x): Json<stock::Count>) -> Out {
    a.owner(&h)?;
    a.db(|c| stock::count(c, x)).map(|id| Json(json!({"id": id})))
}
#[derive(Deserialize)]
struct Discard {
    key: String,
    batch: i64,
}
async fn stock_discard(State(a): S, h: HeaderMap, Json(x): Json<Discard>) -> Out {
    a.owner(&h)?;
    a.db(|c| stock::discard(c, &x.key, x.batch)).map(|id| Json(json!({"id": id})))
}
async fn stock_cancel(State(a): S, h: HeaderMap, Path(id): Path<i64>) -> Out {
    a.owner(&h)?;
    a.db(|c| stock::cancel(c, id))?;
    Ok(Json(json!({})))
}

#[derive(Deserialize)]
struct Import {
    name: String,
    commit: bool,
}
async fn import_file(State(a): S, h: HeaderMap, Query(q): Query<Import>, body: Bytes) -> Out {
    a.owner(&h)?;
    a.db(|c| import::run(c, &q.name, &body, q.commit)).map(Json)
}
async fn template() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "text/csv; charset=utf-8"), (header::CONTENT_DISPOSITION, "attachment; filename=contoh-barang.csv")], import::TEMPLATE)
}

async fn settings_get(State(a): S, h: HeaderMap) -> Out {
    a.owner(&h)?;
    let shop = a.db(|c| db::shop(c))?;
    let samples: i64 = a.db(|c| c.query_row("SELECT COUNT(*) FROM products WHERE sample=1 AND active=1", [], |r| r.get(0)))?;
    let (printers, ports) = tokio::task::block_in_place(|| (printer::list(), printer::ports()));
    Ok(Json(json!({
        "shop": shop, "samples": samples, "printers": printers, "ports": ports, "backup": db::last_backup(&a.data),
        "folder": a.data.to_string_lossy(), "windows": cfg!(windows), "autostart": desktop::autostart(None),
    })))
}
async fn settings_put(State(a): S, h: HeaderMap, Json(s): Json<db::Shop>) -> Out {
    a.owner(&h)?;
    if s.name.trim().is_empty() {
        return Err(bad("Nama toko belum diisi"));
    }
    if !s.backup_dir.trim().is_empty() && !std::path::Path::new(s.backup_dir.trim()).is_dir() {
        return Err(bad("Folder cadangan kedua tidak ditemukan"));
    }
    a.db(|c| db::set(c, "shop", &serde_json::to_string(&s).unwrap()))?;
    Ok(Json(json!({})))
}
async fn printer_test(State(a): S, h: HeaderMap, Json(p): Json<Print>) -> Out {
    a.owner(&h)?;
    let w = a.db(|c| db::shop(c))?.printer.width();
    let text = if p.drawer { String::new() } else { format!("Tes printer berhasil\n{}\n{}", "-".repeat(w), "1234567890".repeat(5).chars().take(w).collect::<String>()) };
    a.print(text, p.drawer).await
}
async fn backup_now(State(a): S, h: HeaderMap) -> Out {
    a.owner(&h)?;
    let data = a.data.clone();
    let file = a.db(|c| db::backup(c, &data, &db::shop(c).map_err(|e| e.to_string())?.backup_dir)).map_err(|e| bad(format!("Cadangan gagal: {e}")))?;
    Ok(Json(json!({"file": file.to_string_lossy()})))
}
#[derive(Deserialize)]
struct Auto {
    on: bool,
}
async fn autostart(State(a): S, h: HeaderMap, Json(x): Json<Auto>) -> Out {
    a.owner(&h)?;
    Ok(Json(json!({"on": desktop::autostart(Some(x.on))})))
}

async fn ui(uri: Uri) -> Response {
    let path = match uri.path().trim_start_matches('/') {
        "" => "index.html",
        p => p,
    };
    let Some(file) = Ui::get(path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // Vite puts a content hash in asset names, so those can be cached forever.
    let cache = if path.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    ([(header::CONTENT_TYPE, file.metadata.mimetype().to_owned()), (header::CACHE_CONTROL, cache.to_owned())], file.data).into_response()
}

/// Other websites open in the same browser must not be able to reach the till.
async fn same_site(req: Request, next: Next) -> Response {
    let host = req.headers().get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    let name = host.rsplit_once(':').map_or(host, |x| x.0);
    let local = name == "localhost" || name.parse::<std::net::Ipv4Addr>().is_ok();
    let origin = req.headers().get(header::ORIGIN).and_then(|h| h.to_str().ok());
    if !local || origin.is_some_and(|o| o.strip_prefix("http://") != Some(host)) {
        return StatusCode::FORBIDDEN.into_response();
    }
    next.run(req).await
}

pub fn router(app: Arc<App>) -> Router {
    let api = Router::new()
        .route("/boot", get(boot))
        .route("/setup", post(setup))
        .route("/unlock", post(unlock))
        .route("/pin", put(change_pin))
        .route("/shift", get(shift_now))
        .route("/shift/open", post(shift_open))
        .route("/shift/move", post(shift_move))
        .route("/shift/close", post(shift_close))
        .route("/sales", get(sale_list).post(sale_new))
        .route("/sales/{id}", get(sale_one))
        .route("/sales/{id}/print", post(sale_print))
        .route("/sales/{id}/void", post(sale_void))
        .route("/products", get(product_list).put(product_save))
        .route("/products/{id}", delete(product_delete))
        .route("/products/{id}/photo", get(photo_get).put(photo_put))
        .route("/samples", delete(samples_delete))
        .route("/stock/alerts", get(stock_alerts))
        .route("/stock/docs", get(stock_docs))
        .route("/stock/docs/{id}/cancel", post(stock_cancel))
        .route("/stock/buy", post(stock_buy))
        .route("/stock/repack", post(stock_repack))
        .route("/stock/count", post(stock_count))
        .route("/stock/discard", post(stock_discard))
        .route("/import", post(import_file))
        .route("/template.csv", get(template))
        .route("/settings", get(settings_get).put(settings_put))
        .route("/printer/test", post(printer_test))
        .route("/backup", post(backup_now))
        .route("/autostart", put(autostart))
        .fallback(|| async { StatusCode::NOT_FOUND });
    Router::new()
        .nest("/api", api)
        .fallback(get(ui))
        .layer(DefaultBodyLimit::max(10 * 1024 * 1024))
        .layer(middleware::from_fn(same_site))
        .with_state(app)
}

#[tokio::main]
async fn main() {
    if let Err(e) = run().await {
        desktop::log(&format!("berhenti: {e}"));
        std::process::exit(1);
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    // Only this PC can connect until the other registers are added.
    let addr = std::env::var("POS_ADDR").unwrap_or_else(|_| "127.0.0.1:7878".into());
    let url = format!("http://{addr}");
    let listener = match tokio::net::TcpListener::bind(&addr).await {
        Ok(l) => l,
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse && cfg!(windows) => {
            desktop::open(&url); // Already running: just show the screen.
            return Ok(());
        }
        Err(e) => return Err(e.into()),
    };
    let data = desktop::data_dir();
    std::fs::create_dir_all(&data)?;
    let app = App::new(db::open(&data.join("pos.db"))?, data.clone());
    let keeper = app.clone();
    tokio::spawn(async move {
        loop {
            let today = chrono::Local::now().format("%Y-%m-%d").to_string();
            if db::last_backup(&keeper.data).as_deref() != Some(&today) {
                let r = keeper.db(|c| db::backup(c, &keeper.data, &db::shop(c).map_err(|e| e.to_string())?.backup_dir));
                if let Err(e) = r {
                    desktop::log(&format!("cadangan: {e}"));
                }
            }
            tokio::time::sleep(Duration::from_secs(1800)).await;
        }
    });
    println!("Kasir siap di {url}, data di {}", data.display());
    desktop::open(&url);
    axum::serve(listener, router(app)).await?;
    Ok(())
}
