//! Shop server: one program with the sell screen, the database and the devices.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
mod db;
mod desktop;
mod device;
mod extras;
mod import;
mod insight;
mod online;
mod printer;
mod receipt;
mod sell;
mod stock;
mod sync;
mod users;
#[cfg(windows)]
mod window;
#[cfg(test)]
mod tests;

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
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

/// The built web UI. Run `npm run build` in `web/` before compiling.
#[derive(RustEmbed)]
#[folder = "web/dist"]
struct Ui;

const SAMPLES: &str = include_str!("../data/products.json");
/// This PC's register. Registers 2 and 3 will get their own number.
const REGISTER: i64 = 1;

/// A message for the cashier, in Indonesian, with its HTTP status.
#[derive(Debug)]
pub struct Fail(StatusCode, pub String);
pub fn bad(m: impl Into<String>) -> Fail {
    Fail(StatusCode::BAD_REQUEST, m.into())
}
impl Fail {
    /// Someone with the right may still allow it with their own PIN.
    fn approve(m: impl Into<String>) -> Fail {
        Fail(StatusCode::PRECONDITION_REQUIRED, m.into())
    }
    fn denied(m: impl Into<String>) -> Fail {
        Fail(StatusCode::FORBIDDEN, m.into())
    }
    fn wait(m: impl Into<String>) -> Fail {
        Fail(StatusCode::TOO_MANY_REQUESTS, m.into())
    }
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
    started: i64,
    sessions: Mutex<users::Sessions>,
    printing: Mutex<()>,
    devices: Mutex<Devices>,
    /// Held while a backup runs, so two never write the same file.
    backing: Mutex<()>,
    /// Why the last backup failed, until one succeeds.
    backup_error: Mutex<Option<String>>,
    sync: Mutex<sync::Status>,
    /// Only on the server that shows reports online.
    online: Option<online::Online>,
}
type S = State<Arc<App>>;

/// What was last seen of the printer, and what was sent to it since the program started.
#[derive(Default)]
struct Devices {
    health: Option<(i64, device::Health)>,
    /// The printer that never answers questions, so it is only asked by hand.
    silent: String,
    /// Counts jobs, so a slow check does not overwrite the news of a later one.
    jobs: u64,
    log: std::collections::VecDeque<Value>,
    /// Sales whose receipt came out since the program started, and those that failed.
    printed: std::collections::HashSet<i64>,
    missed: Vec<i64>,
}

impl App {
    pub fn build(c: Connection, data: PathBuf, online: Option<online::Online>) -> Arc<App> {
        Arc::new(App {
            db: Mutex::new(c),
            data,
            started: db::now(),
            sessions: Default::default(),
            printing: Mutex::new(()),
            devices: Default::default(),
            backing: Mutex::new(()),
            backup_error: Mutex::new(None),
            sync: Default::default(),
            online,
        })
    }
    fn sync(&self) -> std::sync::MutexGuard<'_, sync::Status> {
        self.sync.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn db<T>(&self, f: impl FnOnce(&mut Connection) -> T) -> T {
        tokio::task::block_in_place(|| f(&mut self.db.lock().unwrap_or_else(|e| e.into_inner())))
    }
    /// For slow reports: a second, read-only connection, so a sale never waits for one.
    fn read<T>(&self, f: impl FnOnce(&Connection) -> Result<T, Fail>) -> Result<T, Fail> {
        tokio::task::block_in_place(|| {
            let c = Connection::open_with_flags(self.data.join("pos.db"), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            c.busy_timeout(Duration::from_secs(5))?;
            let t = c.unchecked_transaction()?; // every number comes from the same moment
            f(&t)
        })
    }
    /// Copies the database without making sales wait, and remembers a failure so it can be shown.
    fn backup(&self) -> Result<PathBuf, String> {
        let _one = self.backing.lock().unwrap_or_else(|e| e.into_inner());
        let r = self
            .db(|c| db::shop(c))
            .and_then(|s| Ok((s, Connection::open_with_flags(self.data.join("pos.db"), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?)))
            .map_err(|e| e.to_string())
            .and_then(|(s, c)| tokio::task::block_in_place(|| db::backup(&c, &self.data, &s.backup_dir)));
        if let Err(e) = &r {
            desktop::log(&format!("cadangan: {e}"));
        }
        *self.backup_error.lock().unwrap_or_else(|e| e.into_inner()) = r.as_ref().err().cloned();
        r
    }
    /// Before the program ends: the receipt that is printing comes out, and new sales are in a backup.
    fn finish(&self) {
        let until = std::time::Instant::now() + Duration::from_secs(10);
        let _printer = loop {
            match self.printing.try_lock() {
                Err(std::sync::TryLockError::WouldBlock) if std::time::Instant::now() < until => std::thread::sleep(Duration::from_millis(50)),
                r => break r.ok(),
            }
        };
        let saved = db::backup_time(&self.data).unwrap_or(0);
        if self.db(|c| c.query_row("SELECT COALESCE(MAX(at),0)>?1 FROM sales", [saved], |r| r.get(0))).unwrap_or(true) {
            let _ = self.backup(); // a failure is in the log, and the next start tries again
        }
        // Nothing may be halfway through the database while the program ends.
        std::mem::forget(self.db.lock());
    }
    fn backup_error(&self) -> Option<String> {
        self.backup_error.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
    fn sessions(&self) -> std::sync::MutexGuard<'_, users::Sessions> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn who(&self, h: &HeaderMap) -> Result<users::User, Fail> {
        let u = match &self.online {
            Some(o) => o.who(h),
            None => self.db(|c| self.sessions().who(c, key(h, "x-session")))?,
        };
        u.ok_or_else(|| Fail(StatusCode::UNAUTHORIZED, "Masuk dulu".into()))
    }
    /// The signed-in person, if they have any of these rights.
    fn can(&self, h: &HeaderMap, any: &[&str]) -> Result<users::User, Fail> {
        let u = self.who(h)?;
        if any.iter().any(|p| u.can(p)) { Ok(u) } else { Err(Fail::denied("Akun ini tidak punya hak untuk itu")) }
    }
    fn admin(&self, h: &HeaderMap) -> Result<users::User, Fail> {
        let u = self.who(h)?;
        if u.role == "admin" { Ok(u) } else { Err(Fail::denied("Hanya admin yang bisa membuka ini")) }
    }
    /// Checks a PIN, one guess at a time.
    fn pin(&self, user: i64, pin: &str) -> Result<users::User, Fail> {
        let (saved, u) = self.db(|c| Ok::<_, Fail>((users::pin_of(c, user)?, users::find(c, user)?)))?;
        let (Some(saved), Some(u)) = (saved, u) else { return Err(bad("Pengguna tidak ditemukan")) };
        tokio::task::block_in_place(|| self.sessions().check(user, &saved, pin))?;
        Ok(u)
    }
    fn devices(&self) -> std::sync::MutexGuard<'_, Devices> {
        self.devices.lock().unwrap_or_else(|e| e.into_inner())
    }
    /// Looks at the printer now. `by_hand` also asks one that never answered before.
    fn look(&self, by_hand: bool) -> Result<device::Health, Fail> {
        let cfg = self.db(|c| db::shop(c))?.printer;
        let name = format!("{} {} {}", cfg.kind, cfg.target, cfg.baud);
        // Most network printers take one caller at a time; a receipt goes first.
        let _alone = if by_hand {
            self.printing.lock().unwrap_or_else(|e| e.into_inner())
        } else {
            match self.printing.try_lock() {
                Ok(g) => g,
                Err(_) => return Err(bad("Printer sedang dipakai")),
            }
        };
        let (jobs, ask) = { let d = self.devices(); (d.jobs, by_hand || d.silent != name) };
        let (health, spoke) = device::check(&cfg, ask);
        let mut d = self.devices();
        if ask {
            d.silent = if spoke { String::new() } else { name };
        }
        if d.jobs == jobs {
            d.health = Some((db::now(), health.clone()));
        }
        Ok(health)
    }
    async fn print(self: Arc<Self>, what: String, rows: Vec<receipt::Row>, drawer: bool) -> Out {
        let logo = if rows.iter().any(|r| r.logo) { self.db(|c| logo(c))? } else { None };
        self.send(what, move |cfg| printer::job(cfg, &rows, logo.as_ref(), drawer)).await
    }
    async fn print_sale(self: Arc<Self>, id: i64, drawer: bool) -> Out {
        let shop = self.db(|c| db::shop(c))?;
        let (no, mut rows) = self.db(|c| sell::receipt(c, id, &shop))?;
        let at: i64 = self.db(|c| c.query_row("SELECT at FROM sales WHERE id=?1", [id], |r| r.get(0)))?;
        // Before this start nobody knows, and then a copy is the safe word. Except when it is known to have failed.
        let again = { let d = self.devices(); !d.missed.contains(&id) && (d.printed.contains(&id) || at < self.started) };
        if again {
            receipt::copy(&shop, &mut rows);
        }
        let app = self.clone();
        let done = self.print(format!("Struk {no}{}", if again { ", salinan" } else { "" }), rows, drawer).await;
        if shop.printer.kind != "virtual" {
            let mut d = app.devices();
            if done.is_ok() {
                d.missed.retain(|x| *x != id);
                d.printed.insert(id);
            } else if !again && !d.missed.contains(&id) {
                d.missed.push(id);
            }
        }
        done
    }
    async fn send(self: Arc<Self>, what: String, job: impl FnOnce(&printer::Config) -> Vec<u8> + Send + 'static) -> Out {
        let cfg = self.db(|c| db::shop(c))?.printer;
        tokio::task::spawn_blocking(move || {
            let _one_at_a_time = self.printing.lock().unwrap_or_else(|e| e.into_inner());
            let sent = printer::send(&cfg, &job(&cfg));
            if cfg.kind != "virtual" {
                let mut d = self.devices();
                d.jobs += 1;
                d.log.push_front(json!({"at": db::now(), "what": what, "error": sent.as_ref().err()}));
                d.log.truncate(20);
                if let Err(e) = &sent {
                    d.health = Some((db::now(), device::failed(e)));
                }
            }
            sent.map(|_| Json(json!({"virtual": cfg.kind == "virtual"}))).map_err(|e| {
                desktop::log(&format!("printer: {e}"));
                Fail(StatusCode::BAD_GATEWAY, format!("Belum tercetak: {e}"))
            })
        })
        .await
        .map_err(|_| bad("Printer berhenti mendadak"))?
    }
}

fn key<'a>(h: &'a HeaderMap, name: &str) -> &'a str {
    h.get(name).and_then(|v| v.to_str().ok()).unwrap_or("")
}

/// Everything the screen needs. Without a session: only names to sign in with.
async fn boot(State(a): S, h: HeaderMap) -> Out {
    let me = a.who(&h).ok();
    let popular = if me.is_some() { a.read(extras::popular).unwrap_or_default() } else { vec![] };
    let online_error = a.db(|c| sync::worry(c, &a.sync()))?;
    a.db(|c| {
        let shop = db::shop(c)?;
        let people = users::list(c)?;
        let mut out = json!({
            "setup": people.is_empty(), "register": REGISTER, "me": me, "shift": null, "products": [], "bundles": [], "popular": popular,
            "users": people.iter().map(|u| json!({"id": u.id, "name": u.name, "role": u.role})).collect::<Vec<_>>(),
            "backup_error": me.as_ref().filter(|u| u.can("settings")).and_then(|_| a.backup_error()),
            "approvers": {"void": able(&people, "void"), "discount": able(&people, "discount")},
            "shop": {"name": shop.name, "free_discount": shop.free_discount, "virtual": shop.printer.kind == "virtual", "auto_print": shop.receipt.auto},
        });
        if me.is_some() {
            // Cost prices never leave the server this way.
            let mut public = sell::products(c)?;
            public.iter_mut().for_each(|p| p.cost = 0);
            out["products"] = json!(public);
            out["bundles"] = json!(extras::bundles(c)?);
            // A flat clock battery sends Windows back years, and every report with it.
            let newest: i64 = c.query_row("SELECT COALESCE(MAX(at),0) FROM sales", [], |r| r.get(0))?;
            out["clock_ahead"] = json!((newest > db::now() + 10 * 60_000).then_some(newest));
            if me.as_ref().is_some_and(|u| u.can("settings")) {
                out["online_error"] = json!(online_error);
            }
            out["shift"] = json!(sell::open_shift(c, REGISTER)?.map(|id| sell::summary(c, id)).transpose()?);
        }
        Ok(Json(out))
    })
}
fn able(people: &[users::User], perm: &str) -> Vec<i64> {
    people.iter().filter(|u| u.can(perm)).map(|u| u.id).collect()
}

#[derive(Deserialize)]
struct Setup {
    name: String,
    admin: String,
    pin: String,
    samples: bool,
}
async fn setup(State(a): S, Json(s): Json<Setup>) -> Out {
    let pin = users::hash(&s.pin)?;
    let id = a.db(|c| {
        let t = c.transaction()?;
        if !users::list(&t)?.is_empty() {
            return Err(bad("Toko sudah disiapkan"));
        }
        let mut shop = db::Shop::default();
        if !s.name.trim().is_empty() {
            shop.name = s.name.trim().into();
        }
        db::set(&t, "shop", &serde_json::to_string(&shop).unwrap())?;
        let id = users::save(&t, &users::User { id: 0, name: s.admin, role: "admin".into(), perms: vec![] }, Some(&pin))?;
        if s.samples {
            for mut p in serde_json::from_str::<Vec<sell::Product>>(SAMPLES).expect("sample products") {
                p.id = 0;
                sell::save(&t, p, true, "contoh")?;
            }
        }
        t.commit()?;
        Ok(id)
    })?;
    if let Err(e) = tokio::task::block_in_place(|| desktop::shortcut(Some(true))) {
        desktop::log(&format!("ikon desktop: {e}"));
    }
    Ok(Json(json!({"token": a.sessions().start(id)})))
}

#[derive(Deserialize)]
struct Login {
    user: i64,
    pin: String,
}
async fn login(State(a): S, Json(l): Json<Login>) -> Out {
    let u = a.pin(l.user, &l.pin)?;
    Ok(Json(json!({"token": a.sessions().start(u.id)})))
}
async fn logout(State(a): S, h: HeaderMap) -> Out {
    a.sessions().end(key(&h, "x-session"));
    Ok(Json(json!({})))
}
#[derive(Deserialize)]
struct Approve {
    user: i64,
    pin: String,
    perm: String,
    /// Rupiah, for a discount.
    limit: i64,
}
/// One action allowed on someone else's screen, without signing them in there.
async fn approve(State(a): S, h: HeaderMap, Json(x): Json<Approve>) -> Out {
    a.can(&h, &["sell"])?;
    let u = a.pin(x.user, &x.pin)?;
    if !matches!(x.perm.as_str(), "void" | "discount") || !u.can(&x.perm) {
        return Err(Fail::denied(format!("{} tidak punya hak untuk itu", u.name)));
    }
    Ok(Json(json!({"pass": a.sessions().pass(u.id, &x.perm, x.limit)})))
}
#[derive(Deserialize)]
struct NewPin {
    old: String,
    pin: String,
}
async fn change_pin(State(a): S, h: HeaderMap, Json(p): Json<NewPin>) -> Out {
    let me = a.who(&h)?;
    a.pin(me.id, &p.old)?;
    let pin = users::hash(&p.pin)?;
    a.db(|c| users::save(c, &me, Some(&pin)))?;
    a.sessions().end_others(me.id, key(&h, "x-session"));
    Ok(Json(json!({})))
}
async fn user_list(State(a): S, h: HeaderMap) -> Out {
    a.admin(&h)?;
    a.db(|c| Ok(Json(json!(users::list(c)?))))
}
#[derive(Deserialize)]
struct UserIn {
    #[serde(flatten)]
    user: users::User,
    pin: Option<String>,
}
async fn user_save(State(a): S, h: HeaderMap, Json(x): Json<UserIn>) -> Out {
    a.admin(&h)?;
    let pin = x.pin.filter(|p| !p.is_empty()).map(|p| users::hash(&p)).transpose()?;
    let id = a.db(|c| users::save(c, &x.user, pin.as_deref()))?;
    if pin.is_some() {
        a.sessions().end_others(id, key(&h, "x-session"));
    }
    Ok(Json(json!({"id": id})))
}
async fn user_delete(State(a): S, h: HeaderMap, Path(id): Path<i64>) -> Out {
    if a.admin(&h)?.id == id {
        return Err(bad("Tidak bisa menghapus akun sendiri"));
    }
    a.db(|c| users::remove(c, id))?;
    Ok(Json(json!({})))
}

#[derive(Deserialize)]
struct Open {
    opening: i64,
}
async fn shift_open(State(a): S, h: HeaderMap, Json(o): Json<Open>) -> Out {
    let me = a.can(&h, &["sell"])?;
    a.db(|c| {
        let id = sell::start_shift(c, REGISTER, &me.name, o.opening)?;
        Ok(Json(sell::summary(c, id)?))
    })
}
async fn shift_now(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["sell"])?;
    a.db(|c| Ok(Json(sell::open_shift(c, REGISTER)?.map(|id| sell::summary(c, id)).transpose()?.into())))
}
#[derive(Deserialize)]
struct Move {
    amount: i64,
    note: String,
}
async fn shift_move(State(a): S, h: HeaderMap, Json(m): Json<Move>) -> Out {
    a.can(&h, &["sell"])?;
    a.db(|c| {
        let id = sell::cash_move(c, REGISTER, m.amount, &m.note)?;
        Ok(Json(sell::summary(c, id)?))
    })
}
#[derive(Deserialize)]
struct Close {
    counted: i64,
}
async fn shift_close(State(a): S, h: HeaderMap, Json(x): Json<Close>) -> Out {
    a.can(&h, &["sell"])?;
    let mut done = a.db(|c| sell::end_shift(c, REGISTER, x.counted))?;
    done["backup_failed"] = a.backup().is_err().into();
    Ok(Json(done))
}
/// Opens the drawer without a sale: to count it, or to put in or take out cash.
async fn drawer(State(a): S, h: HeaderMap) -> Out {
    let me = a.can(&h, &["sell"])?;
    let (open, shop) = a.db(|c| Ok::<_, Fail>((sell::open_shift(c, REGISTER)?, db::shop(c)?)))?;
    if open.is_none() {
        return Err(bad("Buka kasir dulu"));
    }
    if !shop.printer.drawer || shop.printer.kind == "virtual" {
        return Ok(Json(json!({})));
    }
    desktop::log(&format!("laci dibuka tanpa penjualan oleh {}", me.name));
    a.print("Buka laci".into(), vec![], true).await
}

async fn shift_list(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["report"])?;
    a.db(|c| Ok(Json(sell::shifts(c)?.into())))
}
async fn shift_one(State(a): S, h: HeaderMap, Path(id): Path<i64>) -> Out {
    a.can(&h, &["report"])?;
    a.db(|c| Ok(Json(sell::summary(c, id)?)))
}
async fn shift_print(State(a): S, h: HeaderMap, Path(id): Path<i64>) -> Out {
    let me = a.can(&h, &["sell", "report"])?;
    let rows = a.db(|c| {
        let s = sell::summary(c, id)?;
        // An open drawer is counted blind, so its totals stay hidden until it closes.
        if s["closed_at"].is_null() || !(me.can("report") || s["cashier"] == me.name.as_str()) {
            return Err(Fail::denied("Ringkasan ini belum bisa dicetak"));
        }
        Ok(receipt::shift(&db::shop(c)?, &s))
    })?;
    a.print("Ringkasan kasir".into(), rows, false).await
}

async fn sale_new(State(a): S, h: HeaderMap, Json(s): Json<sell::SaleIn>) -> Out {
    let me = a.can(&h, &["sell"])?;
    let pass = key(&h, "x-pass");
    let approver = a.sessions().approved(pass, "discount", s.off());
    let sale = a.db(|c| {
        let free = if me.can("discount") { 100 } else { db::shop(c)?.free_discount };
        let id = sell::sell(c, REGISTER, s, &sell::Who { user: Some(me.id), free, approver })?;
        sell::sale(c, id, &db::shop(c)?)
    })?;
    if approver.is_some() {
        a.sessions().spend(pass);
    }
    Ok(Json(sale))
}
async fn sale_one(State(a): S, h: HeaderMap, Path(id): Path<i64>) -> Out {
    a.can(&h, &["sell", "report"])?;
    a.db(|c| Ok(Json(sell::sale(c, id, &db::shop(c)?)?)))
}
#[derive(Deserialize)]
struct Day {
    day: String,
}
async fn sale_list(State(a): S, h: HeaderMap, Query(q): Query<Day>) -> Out {
    let me = a.can(&h, &["sell", "report"])?;
    let d: chrono::NaiveDate = q.day.parse().map_err(|_| bad("Tanggal salah"))?;
    if !me.can("report") && d != chrono::Local::now().date_naive() {
        return Err(Fail::denied("Akun ini hanya bisa melihat transaksi hari ini"));
    }
    let next = d.succ_opt().ok_or_else(|| bad("Tanggal salah"))?;
    a.db(|c| Ok(Json(sell::sales(c, db::day_start(d), db::day_start(next))?.into())))
}
#[derive(Deserialize)]
struct Print {
    drawer: bool,
    /// False only opens the drawer.
    #[serde(default = "yes")]
    receipt: bool,
}
fn yes() -> bool {
    true
}
async fn sale_print(State(a): S, h: HeaderMap, Path(id): Path<i64>, Json(p): Json<Print>) -> Out {
    a.can(&h, &["sell", "report"])?;
    if p.receipt {
        return a.print_sale(id, p.drawer).await;
    }
    let cfg = a.db(|c| db::shop(c))?.printer;
    if !p.drawer || !cfg.drawer {
        // No paper and no drawer: a printer that is off is no reason to complain.
        return Ok(Json(json!({"virtual": cfg.kind == "virtual"})));
    }
    a.print("Buka laci".into(), vec![], true).await
}
#[derive(Deserialize)]
struct Void {
    reason: String,
}
async fn sale_void(State(a): S, h: HeaderMap, Path(id): Path<i64>, Json(v): Json<Void>) -> Out {
    let me = a.can(&h, &["sell"])?;
    let pass = key(&h, "x-pass");
    let by = if me.can("void") { Some(me.id) } else { a.sessions().approved(pass, "void", 0) };
    let by = by.ok_or_else(|| Fail::approve("Pembatalan perlu persetujuan"))?;
    let sale = a.db(|c| {
        sell::void(c, REGISTER, id, &v.reason, Some(by))?;
        sell::sale(c, id, &db::shop(c)?)
    })?;
    a.sessions().spend(pass);
    Ok(Json(sale))
}

async fn product_list(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["goods", "stock"])?;
    a.db(|c| Ok(Json(json!(sell::products(c)?))))
}
#[derive(Deserialize)]
struct Edited {
    #[serde(flatten)]
    p: sell::Product,
    /// The product as the form showed it at first.
    was: Option<sell::Product>,
}
async fn product_save(State(a): S, h: HeaderMap, Json(Edited { mut p, was }): Json<Edited>) -> Out {
    a.can(&h, &["goods"])?;
    a.db(|c| {
        let t = c.transaction()?;
        // The form may be minutes old: sales made meanwhile must not be undone.
        // Existing stock changes only through purchases, repacking and counts.
        if let Some(now) = sell::find(&t, p.id)? {
            if was.is_some_and(|w| !w.same_card(&now)) {
                return Err(Fail::stale(format!("{} baru saja diubah orang lain. Buka lagi untuk melihat yang terbaru.", now.name)));
            }
            p.stock = now.stock;
            p.cost = now.cost;
        }
        let id = sell::save(&t, p, false, "ubah")?;
        t.commit()?;
        Ok(Json(json!(sell::find(c, id)?)))
    })
}
async fn prices(State(a): S, h: HeaderMap, Json(x): Json<Vec<sell::NewPrice>>) -> Out {
    a.can(&h, &["goods"])?;
    a.db(|c| sell::reprice(c, x)).map(|n| Json(json!({"saved": n})))
}
async fn labels_old(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["goods"])?;
    Ok(Json(json!(a.db(|c| sell::old_labels(c))?)))
}
/// The browser prints label sheets itself, so the screen reports that they came out.
async fn labels_done(State(a): S, h: HeaderMap, Json(x): Json<Ids>) -> Out {
    a.can(&h, &["goods"])?;
    a.db(|c| sell::labelled(c, &x.ids))?;
    Ok(Json(json!({})))
}
async fn product_delete(State(a): S, h: HeaderMap, Path(id): Path<i64>) -> Out {
    a.can(&h, &["goods"])?;
    a.db(|c| c.execute("UPDATE products SET active=0 WHERE id=?1", [id]))?;
    Ok(Json(json!({})))
}
/// Takes back a deletion. The barcode stays gone if another product took it.
async fn product_back(State(a): S, h: HeaderMap, Path(id): Path<i64>) -> Out {
    a.can(&h, &["goods"])?;
    a.db(|c| c.execute("UPDATE products SET active=1 WHERE id=?1", [id]))?;
    Ok(Json(json!({})))
}
async fn samples_delete(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["settings"])?;
    let n = a.db(|c| c.execute("UPDATE products SET active=0 WHERE sample=1 AND active=1", []))?;
    Ok(Json(json!({"removed": n})))
}
async fn photo_put(State(a): S, h: HeaderMap, Path(id): Path<i64>, body: Bytes) -> Out {
    a.can(&h, &["goods"])?;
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

#[derive(Deserialize)]
struct Span {
    from: String,
    to: String,
}
async fn report(State(a): S, h: HeaderMap, Query(q): Query<Span>) -> Out {
    a.can(&h, &["report"])?;
    let day = |s: &str| s.parse::<chrono::NaiveDate>().map_err(|_| bad("Tanggal salah"));
    let (from, to) = (day(&q.from)?, day(&q.to)?);
    a.read(|c| extras::report(c, from, to)).map(Json)
}
async fn dashboard(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["report"])?;
    a.read(|c| insight::dashboard(c, chrono::Local::now(), db::shop(c)?.expiry_days)).map(Json)
}
/// Holds cost and profit, so having the right to reports is not enough.
async fn admin_board(State(a): S, h: HeaderMap, Query(q): Query<Span>) -> Out {
    a.admin(&h)?;
    let day = |s: &str| s.parse::<chrono::NaiveDate>().map_err(|_| bad("Tanggal salah"));
    let (from, to) = (day(&q.from)?, day(&q.to)?);
    a.read(|c| insight::admin(c, from, to, chrono::Local::now(), db::shop(c)?.expiry_days)).map(Json)
}
async fn costs(State(a): S, h: HeaderMap, Json(x): Json<Vec<insight::NewCost>>) -> Out {
    a.admin(&h)?;
    a.db(|c| insight::set_costs(c, &x)).map(|n| Json(json!({"saved": n})))
}
#[derive(Deserialize)]
struct Window {
    days: u64,
}
async fn analysis(State(a): S, h: HeaderMap, Query(q): Query<Window>) -> Out {
    a.can(&h, &["report"])?;
    a.read(|c| insight::analysis(c, chrono::Local::now().date_naive(), q.days)).map(Json)
}
async fn bundle_save(State(a): S, h: HeaderMap, Json(b): Json<extras::Bundle>) -> Out {
    a.can(&h, &["goods"])?;
    a.db(|c| extras::save_bundle(c, b)).map(|id| Json(json!({"id": id})))
}
async fn bundle_delete(State(a): S, h: HeaderMap, Path(id): Path<i64>) -> Out {
    a.can(&h, &["goods"])?;
    a.db(|c| extras::delete_bundle(c, id))?;
    Ok(Json(json!({})))
}
#[derive(Deserialize)]
struct Ids {
    ids: Vec<i64>,
}
async fn barcodes(State(a): S, h: HeaderMap, Json(x): Json<Ids>) -> Out {
    a.can(&h, &["goods"])?;
    a.db(|c| extras::give_barcodes(c, &x.ids)).map(|n| Json(json!({"added": n})))
}
#[derive(Deserialize)]
struct Labels {
    lines: Vec<extras::Label>,
    dates: bool,
}
async fn labels(State(a): S, h: HeaderMap, Json(x): Json<Labels>) -> Out {
    a.can(&h, &["goods"])?;
    let bytes = a.db(|c| extras::labels(c, &db::shop(c)?, &x.lines, x.dates))?;
    let out = a.clone().send("Label".into(), move |_| bytes).await?;
    if out.0["virtual"] == false {
        a.db(|c| sell::labelled(c, &x.lines.iter().map(|l| l.id).collect::<Vec<_>>()))?;
    }
    Ok(out)
}

async fn stock_alerts(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["stock"])?;
    a.db(|c| Ok(Json(stock::alerts(c, chrono::Local::now().date_naive(), db::shop(c)?.expiry_days)?)))
}
#[derive(Deserialize)]
struct Kind {
    kind: String,
}
async fn stock_docs(State(a): S, h: HeaderMap, Query(q): Query<Kind>) -> Out {
    a.can(&h, &["stock"])?;
    a.db(|c| Ok(Json(stock::docs(c, &q.kind)?.into())))
}
async fn stock_buy(State(a): S, h: HeaderMap, Json(x): Json<stock::Buy>) -> Out {
    let me = a.can(&h, &["stock"])?;
    a.db(|c| {
        let id = stock::buy(c, x)?;
        stock::sign(c, id, me.id, false)?;
        Ok(Json(json!({"id": id})))
    })
}
async fn stock_repack(State(a): S, h: HeaderMap, Json(x): Json<stock::Repack>) -> Out {
    let me = a.can(&h, &["stock"])?;
    a.db(|c| {
        let id = stock::repack(c, x)?;
        stock::sign(c, id, me.id, false)?;
        Ok(Json(json!({"id": id})))
    })
}
async fn stock_count(State(a): S, h: HeaderMap, Json(x): Json<stock::Count>) -> Out {
    let me = a.can(&h, &["stock"])?;
    a.db(|c| {
        let id = stock::count(c, x)?;
        stock::sign(c, id, me.id, false)?;
        Ok(Json(json!({"id": id})))
    })
}
#[derive(Deserialize)]
struct Discard {
    key: String,
    batch: i64,
}
async fn stock_discard(State(a): S, h: HeaderMap, Json(x): Json<Discard>) -> Out {
    let me = a.can(&h, &["stock"])?;
    a.db(|c| {
        let id = stock::discard(c, &x.key, x.batch)?;
        stock::sign(c, id, me.id, false)?;
        Ok(Json(json!({"id": id})))
    })
}
async fn stock_cancel(State(a): S, h: HeaderMap, Path(id): Path<i64>) -> Out {
    let me = a.can(&h, &["stock"])?;
    a.db(|c| {
        stock::cancel(c, id)?;
        stock::sign(c, id, me.id, true)?;
        Ok(Json(json!({})))
    })
}

#[derive(Deserialize)]
struct Import {
    name: String,
    commit: bool,
}
async fn import_file(State(a): S, h: HeaderMap, Query(q): Query<Import>, body: Bytes) -> Out {
    a.can(&h, &["goods"])?;
    a.db(|c| import::run(c, &q.name, &body, q.commit)).map(Json)
}
async fn template() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "text/csv; charset=utf-8"), (header::CONTENT_DISPOSITION, "attachment; filename=contoh-barang.csv")], import::TEMPLATE)
}

async fn settings_get(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["settings"])?;
    let shop = a.db(|c| db::shop(c))?;
    let samples: i64 = a.db(|c| c.query_row("SELECT COUNT(*) FROM products WHERE sample=1 AND active=1", [], |r| r.get(0)))?;
    Ok(Json(json!({
        "shop": shop, "samples": samples, "backup": db::last_backup(&a.data), "backup_error": a.backup_error(),
        "folder": a.data.to_string_lossy(), "windows": cfg!(windows), "autostart": desktop::autostart(None),
        "shortcut": desktop::shortcut(None).unwrap_or(false),
    })))
}
async fn settings_put(State(a): S, h: HeaderMap, Json(s): Json<db::Shop>) -> Out {
    a.can(&h, &["settings"])?;
    if s.name.trim().is_empty() {
        return Err(bad("Nama toko belum diisi"));
    }
    // Only a new folder is checked: with the USB stick out, everything else must still save.
    let old = a.db(|c| db::shop(c))?.backup_dir;
    if !s.backup_dir.trim().is_empty() && s.backup_dir.trim() != old.trim() && !std::path::Path::new(s.backup_dir.trim()).is_dir() {
        return Err(bad("Folder cadangan kedua tidak ditemukan"));
    }
    if !s.backup_dir.trim().is_empty() && db::same_dir(std::path::Path::new(s.backup_dir.trim()), &a.data.join("backup")) {
        return Err(bad("Folder cadangan kedua harus berbeda dari folder utama"));
    }
    a.db(|c| db::set(c, "shop", &serde_json::to_string(&s).unwrap()))?;
    // What is known is about the printer that was chosen before.
    let mut d = a.devices();
    (d.health, d.silent, d.jobs) = (None, String::new(), d.jobs + 1);
    Ok(Json(json!({})))
}
#[derive(Deserialize)]
struct Test {
    /// printer | receipt | drawer
    what: String,
}
async fn printer_test(State(a): S, h: HeaderMap, Json(p): Json<Test>) -> Out {
    a.can(&h, &["settings"])?;
    let shop = a.db(|c| db::shop(c))?;
    match p.what.as_str() {
        "drawer" => a.print("Tes laci".into(), vec![], true).await,
        "receipt" => a.print("Contoh struk".into(), receipt::example(&shop), false).await,
        _ => a.print("Tes cetak".into(), receipt::test_page(&shop), false).await,
    }
}
async fn receipt_preview(State(a): S, h: HeaderMap, Json(s): Json<db::Shop>) -> Out {
    a.can(&h, &["settings"])?;
    Ok(Json(json!(receipt::example(&s))))
}
fn logo(c: &Connection) -> Result<Option<receipt::Logo>, Fail> {
    Ok(db::get(c, "logo")?.and_then(|s| serde_json::from_str(&s).ok()))
}
async fn logo_get(State(a): S, h: HeaderMap) -> Out {
    a.who(&h)?;
    Ok(Json(json!(a.db(|c| logo(c))?)))
}
async fn logo_put(State(a): S, h: HeaderMap, Json(l): Json<receipt::Logo>) -> Out {
    a.can(&h, &["settings"])?;
    l.bits().ok_or_else(|| bad("Gambar logo tidak bisa dipakai"))?;
    a.db(|c| db::set(c, "logo", &serde_json::to_string(&l).unwrap()))?;
    Ok(Json(json!({})))
}
async fn logo_delete(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["settings"])?;
    a.db(|c| c.execute("DELETE FROM settings WHERE key='logo'", []))?;
    Ok(Json(json!({})))
}
#[derive(Deserialize)]
struct Code {
    code: String,
}
async fn sale_by_code(State(a): S, h: HeaderMap, Query(q): Query<Code>) -> Out {
    a.can(&h, &["sell", "report"])?;
    a.db(|c| Ok(Json(json!({"id": sell::by_code(c, &q.code)?}))))
}

/// Less than this and Windows itself starts to fail, and sales with it.
const LOW_DISK: u64 = 1 << 30;
fn device_state(a: &App) -> Value {
    let free = device::disk_free(&a.data);
    let d = a.devices();
    let (at, health) = d.health.clone().unzip();
    json!({"printer": health, "at": at, "missed": d.missed.len(), "disk_free": free, "disk_low": free.is_some_and(|f| f < LOW_DISK)})
}
/// Cheap: what the background check saw last. Every signed-in screen asks for this.
async fn devices_state(State(a): S, h: HeaderMap) -> Out {
    a.who(&h)?;
    Ok(Json(device_state(&a)))
}
async fn devices_get(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["settings"])?;
    let app = a.clone();
    let (printers, ports) = tokio::task::spawn_blocking(|| (device::printers(), device::ports())).await.map_err(|_| bad("Daftar perangkat tidak bisa dibaca"))?;
    let mut out = device_state(&app);
    out["printers"] = json!(printers);
    out["ports"] = json!(ports);
    out["log"] = json!(app.devices().log);
    out["pc"] = json!({"version": env!("CARGO_PKG_VERSION"), "system": std::env::consts::OS, "folder": app.data.to_string_lossy(), "size": std::fs::metadata(app.data.join("pos.db")).map(|m| m.len()).unwrap_or(0), "backup": db::last_backup(&app.data)});
    Ok(Json(out))
}
async fn devices_check(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["settings"])?;
    let app = a.clone();
    tokio::task::spawn_blocking(move || app.look(true)).await.map_err(|_| bad("Pemeriksaan berhenti mendadak"))??;
    Ok(Json(device_state(&a)))
}
/// Receipts that failed while the printer was down, oldest first. Stops at the first new failure.
async fn missed_print(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["sell"])?;
    let list = a.devices().missed.clone();
    let mut n = 0;
    for id in list {
        let void = a.db(|c| c.query_row("SELECT voided_at IS NOT NULL FROM sales WHERE id=?1", [id], |r| r.get::<_, bool>(0)).optional())?;
        if void != Some(false) {
            a.devices().missed.retain(|x| *x != id);
            continue;
        }
        let _ = a.clone().print_sale(id, false).await?;
        n += 1;
    }
    Ok(Json(json!({"printed": n})))
}
async fn missed_forget(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["sell"])?;
    a.devices().missed.clear();
    Ok(Json(json!({})))
}
async fn devices_search(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["settings"])?;
    let found = tokio::task::spawn_blocking(device::search).await.map_err(|_| bad("Pencarian berhenti mendadak"))?;
    Ok(Json(json!(found)))
}
async fn backup_now(State(a): S, h: HeaderMap) -> Out {
    a.can(&h, &["settings"])?;
    let file = a.backup().map_err(|e| bad(format!("Cadangan gagal: {e}")))?;
    Ok(Json(json!({"file": file.to_string_lossy()})))
}
async fn backup_list(State(a): S, h: HeaderMap) -> Out {
    a.admin(&h)?;
    let extra = a.db(|c| db::shop(c))?.backup_dir;
    Ok(Json(json!(tokio::task::block_in_place(|| db::copies(&a.data, &extra)))))
}
#[derive(Deserialize)]
struct Restore {
    name: String,
    second: bool,
    pin: String,
}
/// Replaces all data with a backup. Everyone signs in again afterwards.
async fn restore(State(a): S, h: HeaderMap, Json(x): Json<Restore>) -> Out {
    let me = a.admin(&h)?;
    a.pin(me.id, &x.pin)?;
    let extra = a.db(|c| db::shop(c))?.backup_dir;
    // Only a file from the list, never a path from outside.
    if !tokio::task::block_in_place(|| db::copies(&a.data, &extra)).iter().any(|c| c.name == x.name && c.second == x.second) {
        return Err(bad("Cadangan tidak ditemukan"));
    }
    let dir = if x.second { PathBuf::from(extra.trim()) } else { a.data.join("backup") };
    let _one = a.backing.lock().unwrap_or_else(|e| e.into_inner());
    let safe = a.db(|c| db::restore(c, &a.data, &dir.join(&x.name))).map_err(|e| {
        desktop::log(&format!("pulihkan: {e}"));
        bad(format!("Tidak bisa dipulihkan: {e}"))
    })?;
    desktop::log(&format!("data dipulihkan dari {} oleh {}, data lama di {}", x.name, me.name, safe.display()));
    a.sessions().end_all();
    // Sale numbers may now mean other sales.
    *a.devices() = Default::default();
    Ok(Json(json!({})))
}
async fn online_get(State(a): S, h: HeaderMap) -> Out {
    a.admin(&h)?;
    let (link, waiting) = a.db(|c| Ok::<_, Fail>((sync::link(c)?, c.query_row("SELECT COUNT(DISTINCT row) FROM sync_log WHERE tbl='sales'", [], |r| r.get::<_, i64>(0))?)))?;
    let s = a.sync();
    Ok(Json(json!({"url": link.map(|l| l.url), "at": s.at, "error": s.error, "waiting": waiting})))
}
#[derive(Deserialize)]
struct Connect {
    url: String,
    /// Empty keeps the code or password there is.
    code: String,
    password: String,
}
async fn online_put(State(a): S, h: HeaderMap, Json(x): Json<Connect>) -> Out {
    a.admin(&h)?;
    let url = sync::clean_url(&x.url).ok_or_else(|| bad("Alamat harus seperti https://laporan.tokoanda.com"))?;
    let old = a.db(|c| sync::link(c))?;
    let code = match (x.code.trim(), &old) {
        // A saved code only ever goes to the address it was given for.
        ("", Some(l)) if l.url == url => l.token.clone(),
        ("", _) => return Err(bad("Isi kode sambungan")),
        (c, _) => c.into(),
    };
    let password = if x.password.is_empty() { None } else { Some(users::hash_password(&x.password)?) };
    let (u, t) = (url.clone(), code.clone());
    tokio::task::spawn_blocking(move || sync::hello(&u, &t, password)).await.map_err(|_| bad("Sambungan berhenti mendadak"))?.map_err(|e| match e {
        sync::Trouble::Other(e) => bad(format!("Belum tersambung: {e}")),
        sync::Trouble::Behind => bad("Belum tersambung: alamat ini bukan server toko"),
    })?;
    if old.is_none_or(|l| l.url != url || l.token != code) {
        a.db(|c| sync::connect(c, &url, &code))?;
    }
    *a.sync() = Default::default();
    Ok(Json(json!({})))
}
async fn online_delete(State(a): S, h: HeaderMap) -> Out {
    a.admin(&h)?;
    a.db(sync::disconnect)?;
    *a.sync() = Default::default();
    Ok(Json(json!({})))
}
#[derive(Deserialize)]
struct Auto {
    on: bool,
}
async fn autostart(State(a): S, h: HeaderMap, Json(x): Json<Auto>) -> Out {
    a.can(&h, &["settings"])?;
    Ok(Json(json!({"on": desktop::autostart(Some(x.on))})))
}
async fn shortcut(State(a): S, h: HeaderMap, Json(x): Json<Auto>) -> Out {
    a.can(&h, &["settings"])?;
    let on = tokio::task::block_in_place(|| desktop::shortcut(Some(x.on))).map_err(|e| bad(format!("Ikon tidak bisa diubah: {e}")))?;
    Ok(Json(json!({"on": on})))
}
/// Ends the program. Anyone signed in may: an unpaid cart is kept, and paid sales are on disk.
async fn quit(State(a): S, h: HeaderMap) -> Out {
    a.who(&h)?;
    if a.online.is_some() {
        return Err(Fail::denied("Hanya bisa dari komputer kasir"));
    }
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400)); // the answer goes out first
        if desktop::close() {
            std::thread::sleep(Duration::from_secs(20)); // the window ends the program, unless it hangs
        }
        a.finish();
        std::process::exit(0);
    });
    Ok(Json(json!({})))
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
        .route("/login", post(login))
        .route("/logout", post(logout))
        .route("/approve", post(approve))
        .route("/users", get(user_list).put(user_save))
        .route("/users/{id}", delete(user_delete))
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
        .route("/products/{id}/back", post(product_back))
        .route("/products/{id}/photo", get(photo_get).put(photo_put))
        .route("/samples", delete(samples_delete))
        .route("/report", get(report))
        .route("/shifts", get(shift_list))
        .route("/shifts/{id}", get(shift_one))
        .route("/shifts/{id}/print", post(shift_print))
        .route("/dashboard", get(dashboard))
        .route("/analysis", get(analysis))
        .route("/admin", get(admin_board))
        .route("/costs", post(costs))
        .route("/bundles", put(bundle_save))
        .route("/bundles/{id}", delete(bundle_delete))
        .route("/barcodes", post(barcodes))
        .route("/labels", post(labels))
        .route("/labels/old", get(labels_old))
        .route("/labels/done", post(labels_done))
        .route("/prices", post(prices))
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
        .route("/backups", get(backup_list))
        .route("/restore", post(restore))
        .route("/drawer", post(drawer))
        .route("/online", get(online_get).put(online_put).delete(online_delete))
        .route("/autostart", put(autostart))
        .route("/shortcut", put(shortcut))
        .route("/quit", post(quit))
        .route("/receipt/preview", post(receipt_preview))
        .route("/logo", get(logo_get).put(logo_put).delete(logo_delete))
        .route("/receipt", get(sale_by_code))
        .route("/devices", get(devices_get))
        .route("/devices/state", get(devices_state))
        .route("/devices/check", post(devices_check))
        .route("/devices/search", post(devices_search))
        .route("/devices/missed", post(missed_print).delete(missed_forget))
        .fallback(|| async { StatusCode::NOT_FOUND });
    Router::new()
        .nest("/api", api)
        .fallback(get(ui))
        .layer(DefaultBodyLimit::max(10 * 1024 * 1024))
        .layer(middleware::from_fn(same_site))
        .with_state(app)
}

fn main() {
    let word = std::env::args().nth(1).unwrap_or_default();
    let online = word == "online";
    if online {
        if let Err(e) = online::prepare() {
            eprintln!("berhenti: {e}");
            std::process::exit(1);
        }
        if std::env::args().nth(2).as_deref() == Some("kode") {
            return println!("{}", online::code().unwrap_or_default());
        }
    }
    let stop = |e: Box<dyn std::error::Error>| -> ! {
        desktop::log(&format!("berhenti: {e}"));
        std::process::exit(1)
    };
    let rt = tokio::runtime::Runtime::new().expect("runtime");
    if online {
        return rt.block_on(online::serve()).unwrap_or_else(|e| stop(e));
    }
    let (app, listener, url) = match rt.block_on(start()) {
        Ok(Some(x)) => x,
        Ok(None) => return,
        Err(e) => stop(e),
    };
    let server = rt.spawn(axum::serve(listener, router(app.clone())).into_future());
    if desktop::show(&url, &app.data, word != "browser", || app.db(|c| db::shop(c)).map(|s| s.name).unwrap_or_default()) {
        app.finish();
        std::process::exit(0);
    }
    // The screens are in a browser: serve until asked to stop.
    match rt.block_on(server) {
        Ok(Err(e)) => stop(e.into()),
        Err(e) => stop(e.into()),
        Ok(Ok(())) => {}
    }
}

type Started = (Arc<App>, tokio::net::TcpListener, String);
/// Opens the database and starts what runs in the background. None when the program was already running.
async fn start() -> Result<Option<Started>, Box<dyn std::error::Error>> {
    // Only this PC can connect until the other registers are added.
    let addr = std::env::var("POS_ADDR").unwrap_or_else(|_| "127.0.0.1:7878".into());
    let url = format!("http://{addr}");
    let mut tries = 0;
    let listener = loop {
        match tokio::net::TcpListener::bind(&addr).await {
            Ok(l) => break l,
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse && cfg!(windows) => {
                // Already running: just show the screen. One that is still closing is waited for.
                if desktop::show_running(&url) {
                    return Ok(None);
                }
                tries += 1;
                if tries > 100 {
                    return Err(e.into());
                }
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
            Err(e) => return Err(e.into()),
        }
    };
    let data = desktop::data_dir();
    std::fs::create_dir_all(&data)?;
    let app = App::build(db::open(&data.join("pos.db"))?, data.clone(), None);
    let keeper = app.clone();
    tokio::spawn(async move {
        loop {
            let extra = keeper.db(|c| db::shop(c)).map(|s| s.backup_dir).unwrap_or_default();
            // Again every two hours of selling, so a broken PC costs hours and not a day.
            let old = db::backup_time(&keeper.data).is_none_or(|t| {
                db::now() - t > 2 * 3_600_000 && keeper.db(|c| c.query_row("SELECT COALESCE(MAX(at),0)>?1 FROM sales", [t], |r| r.get(0))).unwrap_or(true)
            });
            if old || !db::backed_up_today(&keeper.data, &extra) {
                let _ = keeper.backup(); // logged, shown on screen and tried again
            }
            tokio::time::sleep(Duration::from_secs(1800)).await;
        }
    });
    let watcher = app.clone();
    std::thread::spawn(move || {
        loop {
            // Shortly after a print a network printer may still be busy: a bad answer needs a second look.
            let before = watcher.devices().health.as_ref().map(|h| h.1.level);
            if watcher.look(false).is_ok_and(|h| h.level == "bad" && before != Some("bad")) {
                std::thread::sleep(Duration::from_secs(2));
                let _ = watcher.look(false);
            }
            std::thread::sleep(Duration::from_secs(15));
        }
    });
    let sender = app.clone();
    std::thread::spawn(move || sync::run(sender));
    println!("Kasir siap di {url}, data di {}", data.display());
    Ok(Some((app, listener, url)))
}
