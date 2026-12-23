//! People, what each may do, and who is signed in.
use crate::db::{self, Res};
use crate::{Fail, bad};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// Admins have all of these and also manage users.
pub const PERMS: [&str; 7] = ["sell", "void", "discount", "goods", "stock", "report", "settings"];

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct User {
    #[serde(default)]
    pub id: i64,
    pub name: String,
    /// admin | supervisor | kasir | gudang. Only admin has a meaning of its own.
    pub role: String,
    pub perms: Vec<String>,
}
impl User {
    pub fn can(&self, perm: &str) -> bool {
        self.role == "admin" || self.perms.iter().any(|p| p == perm)
    }
    /// A till stays signed in all day; anyone with more power is signed out sooner.
    fn idle(&self) -> Duration {
        let more = self.role == "admin" || self.perms.iter().any(|p| p != "sell");
        Duration::from_secs(if more { 10 * 60 } else { 12 * 3600 })
    }
}

const COLS: &str = "SELECT id,name,role,perms FROM users WHERE active=1";
fn user(r: &Row) -> Res<User> {
    let (role, perms): (String, String) = (r.get(2)?, r.get(3)?);
    let perms = if role == "admin" { PERMS.map(String::from).into() } else { serde_json::from_str(&perms).unwrap_or_default() };
    Ok(User { id: r.get(0)?, name: r.get(1)?, role, perms })
}
pub fn list(c: &Connection) -> Res<Vec<User>> {
    c.prepare_cached(&format!("{COLS} ORDER BY role<>'admin',name"))?.query_map([], user)?.collect()
}
pub fn find(c: &Connection, id: i64) -> Res<Option<User>> {
    c.prepare_cached(&format!("{COLS} AND id=?1"))?.query_row([id], user).optional()
}

pub fn hash(pin: &str) -> Result<String, Fail> {
    if !(4..=8).contains(&pin.len()) || !pin.bytes().all(|b| b.is_ascii_digit()) {
        return Err(bad("PIN harus 4 sampai 8 angka"));
    }
    Ok(scramble(pin))
}
/// The online reports are open to the whole internet, so a PIN is not enough there.
pub fn hash_password(p: &str) -> Result<String, Fail> {
    if !(10..=200).contains(&p.len()) {
        return Err(bad("Kata sandi online paling sedikit 10 karakter"));
    }
    if p.bytes().all(|b| b.is_ascii_digit()) {
        return Err(bad("Kata sandi online jangan hanya angka"));
    }
    Ok(scramble(p))
}
fn scramble(pin: &str) -> String {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).expect("random");
    let salt = SaltString::encode_b64(&b).unwrap();
    Argon2::default().hash_password(pin.as_bytes(), &salt).unwrap().to_string()
}
pub fn pin_of(c: &Connection, id: i64) -> Res<Option<String>> {
    c.query_row("SELECT pin FROM users WHERE id=?1 AND active=1", [id], |r| r.get(0)).optional()
}
pub fn matches(saved: &str, pin: &str) -> bool {
    PasswordHash::new(saved).is_ok_and(|h| Argon2::default().verify_password(pin.as_bytes(), &h).is_ok())
}

/// Adds or changes a person. `pin` is a finished hash, or None to keep the old one.
pub fn save(c: &Connection, u: &User, pin: Option<&str>) -> Result<i64, Fail> {
    let name = u.name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() || name.chars().count() > 30 {
        return Err(bad("Isi nama, paling panjang 30 huruf"));
    }
    if !matches!(u.role.as_str(), "admin" | "supervisor" | "kasir" | "gudang") || u.perms.iter().any(|p| !PERMS.contains(&p.as_str())) {
        return Err(bad("Peran atau hak akses tidak dikenal"));
    }
    if c.query_row("SELECT 1 FROM users WHERE active=1 AND id<>?1 AND lower(name)=lower(?2)", params![u.id, name], |_| Ok(())).optional()?.is_some() {
        return Err(bad(format!("Nama {name} sudah dipakai")));
    }
    let perms = serde_json::to_string(&u.perms).unwrap();
    if u.id == 0 {
        let pin = pin.ok_or_else(|| bad("PIN belum diisi"))?;
        c.execute("INSERT INTO users (name,pin,role,perms) VALUES (?1,?2,?3,?4)", params![name, pin, u.role, perms])?;
        return Ok(c.last_insert_rowid());
    }
    if u.role != "admin" {
        keep_an_admin(c, u.id)?;
    }
    if c.execute("UPDATE users SET name=?2,role=?3,perms=?4,pin=COALESCE(?5,pin) WHERE id=?1 AND active=1", params![u.id, name, u.role, perms, pin])? == 0 {
        return Err(bad("Pengguna tidak ditemukan"));
    }
    Ok(u.id)
}
fn keep_an_admin(c: &Connection, without: i64) -> Result<(), Fail> {
    let others: i64 = c.query_row("SELECT COUNT(*) FROM users WHERE active=1 AND role='admin' AND id<>?1", [without], |r| r.get(0))?;
    if others == 0 { Err(bad("Harus ada paling sedikit satu admin")) } else { Ok(()) }
}
/// The row stays, because old sales point to it.
pub fn remove(c: &Connection, id: i64) -> Result<(), Fail> {
    keep_an_admin(c, id)?;
    c.execute("UPDATE users SET active=0 WHERE id=?1", [id])?;
    Ok(())
}

/// Before version 3 there was one owner PIN; that owner becomes the first admin.
pub fn from_owner_pin(t: &rusqlite::Transaction) -> Res<()> {
    if let Some(pin) = db::get(t, "pin")? {
        t.execute("INSERT INTO users (name,pin,role,perms) VALUES ('Pemilik',?1,'admin','[]')", [pin])?;
        t.execute("DELETE FROM settings WHERE key='pin'", [])?;
    }
    Ok(())
}

struct Pass {
    user: i64,
    perm: String,
    /// Largest discount in rupiah that was agreed to.
    limit: i64,
    until: Instant,
}
/// Kept in memory only: restarting the program signs everyone out.
#[derive(Default)]
pub struct Sessions {
    live: HashMap<String, (i64, Instant)>,
    passes: HashMap<String, Pass>,
    tries: HashMap<i64, (u32, Option<Instant>)>,
}
pub fn token() -> String {
    let mut b = [0u8; 24];
    getrandom::fill(&mut b).expect("random");
    b.iter().map(|b| format!("{b:02x}")).collect()
}
impl Sessions {
    pub fn start(&mut self, user: i64) -> String {
        let key = token();
        self.live.insert(key.clone(), (user, Instant::now()));
        key
    }
    pub fn end(&mut self, key: &str) {
        self.live.remove(key);
    }
    /// Signs everyone out, for when the people themselves may have changed.
    pub fn end_all(&mut self) {
        *self = Sessions::default();
    }
    /// Signs a person out everywhere except here.
    pub fn end_others(&mut self, user: i64, keep: &str) {
        self.live.retain(|k, (u, _)| *u != user || k == keep);
    }
    /// Rights are read again each time, so taking one away works at once.
    pub fn who(&mut self, c: &Connection, key: &str) -> Res<Option<User>> {
        let Some(&(id, seen)) = self.live.get(key) else { return Ok(None) };
        let u = find(c, id)?.filter(|u| seen.elapsed() < u.idle());
        match &u {
            Some(_) => self.live.get_mut(key).unwrap().1 = Instant::now(),
            None => drop(self.live.remove(key)),
        }
        Ok(u)
    }
    /// Checks a PIN, with a 30 second pause for that person after five wrong ones.
    pub fn check(&mut self, user: i64, saved: &str, pin: &str) -> Result<(), Fail> {
        let t = self.tries.entry(user).or_default();
        if let Some(left) = t.1.and_then(|t| t.checked_duration_since(Instant::now())) {
            return Err(Fail::wait(format!("Terlalu banyak salah. Coba lagi {} detik lagi.", left.as_secs() + 1)));
        }
        if matches(saved, pin) {
            *t = (0, None);
            return Ok(());
        }
        t.0 += 1;
        if t.0 >= 5 {
            *t = (0, Some(Instant::now() + Duration::from_secs(30)));
        }
        Err(Fail::denied("PIN salah"))
    }
    pub fn pass(&mut self, user: i64, perm: &str, limit: i64) -> String {
        self.passes.retain(|_, p| p.until > Instant::now());
        let key = token();
        self.passes.insert(key.clone(), Pass { user, perm: perm.into(), limit, until: Instant::now() + Duration::from_secs(600) });
        key
    }
    /// Who approved, if this pass is good for this action.
    pub fn approved(&self, key: &str, perm: &str, amount: i64) -> Option<i64> {
        self.passes.get(key).filter(|p| p.perm == perm && p.until > Instant::now() && amount <= p.limit).map(|p| p.user)
    }
    pub fn spend(&mut self, key: &str) {
        self.passes.remove(key);
    }
}
