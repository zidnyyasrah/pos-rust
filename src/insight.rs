//! The dashboard and the analysis page. Read-only: runs beside sales, never in their way.
use crate::db::{self, Res};
use crate::extras::rows;
use crate::{Fail, bad, stock};
use chrono::{DateTime, Datelike, Days, Local, Months, NaiveDate};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

const LIVE: &str = "s.at>=?1 AND s.at<?2 AND s.voided_at IS NULL";
const HOUR: &str = "CAST(strftime('%H',s.at/1000,'unixepoch','localtime') AS INTEGER)";

fn sum(c: &Connection, from: i64, to: i64) -> Res<(i64, i64)> {
    c.query_row(&format!("SELECT COALESCE(SUM(s.total),0),COUNT(*) FROM sales s WHERE {LIVE}"), [from, to], |r| Ok((r.get(0)?, r.get(1)?)))
}
fn first_sale(c: &Connection) -> Res<Option<i64>> {
    c.query_row("SELECT MIN(at) FROM sales WHERE voided_at IS NULL", [], |r| r.get(0))
}

/// How today is going, always against the same stretch of time earlier.
pub fn dashboard(c: &Connection, now: DateTime<Local>, warn_days: i64) -> Result<Value, Fail> {
    let today = now.date_naive();
    let at = now.timestamp_millis() + 1;
    let start = db::day_start(today);
    let ago = |n: u64| db::day_start(today - Days::new(n));
    let (total, count) = sum(c, start, at)?;
    let last_week = sum(c, ago(7), ago(7) + (at - start))?;

    let month = today.with_day(1).unwrap();
    let before = month - Months::new(1);
    let (from, until) = (db::day_start(before), db::day_start(month));
    let same_point = (from + (at - until)).min(until);
    let (month_total, month_count) = sum(c, until, at)?;
    let known = first_sale(c)?.is_some_and(|f| f < db::day_start(before + Days::new(1)));
    let month_before = if known { Some(sum(c, from, same_point)?.0) } else { None };

    // What the last four of this weekday looked like, counting only days the shop sold something.
    let mut usual = [0i64; 24];
    let mut open = 0;
    for n in [7, 14, 21, 28] {
        let day = c
            .prepare(&format!("SELECT {HOUR},SUM(s.total) FROM sales s WHERE {LIVE} GROUP BY 1"))?
            .query_map([ago(n), ago(n - 1)], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?
            .collect::<Res<Vec<_>>>()?;
        open += i64::from(!day.is_empty());
        day.into_iter().for_each(|(h, t)| usual[h as usize] += t);
    }
    let usual: Vec<Value> = (0..24).filter(|&h| usual[h] > 0).map(|h| json!({"hour": h, "total": usual[h] / open})).collect();
    let span = [start, at];
    let shift: Option<Value> = c
        .query_row("SELECT cashier,opened_at FROM shifts WHERE closed_at IS NULL ORDER BY register_id LIMIT 1", [], |r| Ok(json!({"cashier": r.get::<_, String>(0)?, "at": r.get::<_, i64>(1)?})))
        .optional()?;
    Ok(json!({
        "today": {"total": total, "count": count,
            "voided": c.query_row("SELECT COUNT(*) FROM sales WHERE at>=?1 AND at<?2 AND voided_at IS NOT NULL", span, |r| r.get::<_, i64>(0))?},
        "last_week": (last_week.1 > 0).then_some(last_week.0),
        "month": {"total": month_total, "count": month_count, "before": month_before},
        "usual": usual, "usual_days": open, "shift": shift,
        "hours": rows(c, &format!("SELECT {HOUR},SUM(s.total),COUNT(*) FROM sales s WHERE {LIVE} GROUP BY 1 ORDER BY 1"), &span, &["hour", "total", "count"])?,
        "days": rows(c, &format!("SELECT date(s.at/1000,'unixepoch','localtime'),SUM(s.total),COUNT(*) FROM sales s WHERE {LIVE} GROUP BY 1 ORDER BY 1"), &[ago(29), at], &["day", "total", "count"])?,
        "top": rows(c, &format!("SELECT p.name,p.kind,p.unit,SUM(l.qty),SUM(l.total) FROM sale_lines l JOIN sales s ON s.id=l.sale_id JOIN products p ON p.id=l.product_id WHERE {LIVE} GROUP BY p.id ORDER BY 5 DESC,1 LIMIT 6"), &span, &["name", "kind", "unit", "qty", "total"])?,
        "stock": stock::alerts(c, today, warn_days)?,
    }))
}

/// Patterns over the last `days` finished days; today is left out because it is not over.
pub fn analysis(c: &Connection, today: NaiveDate, days: u64) -> Result<Value, Fail> {
    if !(7..=366).contains(&days) {
        return Err(bad("Rentang hari salah"));
    }
    let ago = |n: u64| db::day_start(today - Days::new(n));
    let (from, to, earlier) = (ago(days), ago(0), ago(days * 2));
    let span = [from, to];
    let first = first_sale(c)?;
    let (total, count) = sum(c, from, to)?;
    // Comparing with a time before the shop used this program would call everything "rising".
    let compare = first.is_some_and(|f| f < ago(days * 2 - 1));

    let products = c
        .prepare(
            "SELECT p.id,p.name,p.kind,p.unit,
                    SUM(CASE WHEN s.at>=?2 THEN l.total ELSE 0 END), COUNT(DISTINCT CASE WHEN s.at>=?2 THEN s.id END),
                    SUM(CASE WHEN s.at<?2 THEN l.total ELSE 0 END), COUNT(DISTINCT CASE WHEN s.at<?2 THEN s.id END)
             FROM sale_lines l JOIN sales s ON s.id=l.sale_id JOIN products p ON p.id=l.product_id
             WHERE s.at>=?1 AND s.at<?3 AND s.voided_at IS NULL GROUP BY p.id ORDER BY 5 DESC,2",
        )?
        .query_map(params![earlier, from, to], |r| {
            Ok(json!({"id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?, "kind": r.get::<_, String>(2)?, "unit": r.get::<_, String>(3)?,
                "total": r.get::<_, i64>(4)?, "count": r.get::<_, i64>(5)?, "before": r.get::<_, i64>(6)?, "count_before": r.get::<_, i64>(7)?}))
        })?
        .collect::<Res<Vec<_>>>()?;

    // In stock the whole time, yet nobody bought it.
    let idle = c
        .prepare(
            "SELECT p.id, (SELECT MAX(s.at) FROM sale_lines l JOIN sales s ON s.id=l.sale_id WHERE l.product_id=p.id AND s.voided_at IS NULL) sold
             FROM products p
             LEFT JOIN (SELECT product_id, MIN(at) at FROM stock_moves GROUP BY 1) m ON m.product_id=p.id
             LEFT JOIN (SELECT product_id, MIN(at) at FROM batches GROUP BY 1) b ON b.product_id=p.id
             WHERE p.active=1 AND p.stock>0 AND MIN(COALESCE(m.at,b.at,0),COALESCE(b.at,m.at,0))<?1
               AND p.id NOT IN (SELECT l.product_id FROM sale_lines l JOIN sales s ON s.id=l.sale_id WHERE s.at>=?1 AND s.voided_at IS NULL)
             ORDER BY sold IS NOT NULL, sold, p.name",
        )?
        .query_map([from], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "sold": r.get::<_, Option<i64>>(1)?})))?
        .collect::<Res<Vec<_>>>()?;

    Ok(json!({
        "total": total, "count": count, "compare": compare, "since": first, "products": products,
        "idle": if first.is_some_and(|f| f < ago(days - 1)) { idle } else { vec![] },
        "pairs": pairs(c, from, to, count)?,
        // Average per open day, so a weekday that fell five times is not favoured over one that fell four.
        "heat": rows(c, &format!("WITH d AS (SELECT CAST(strftime('%w',s.at/1000,'unixepoch','localtime') AS INTEGER) w, COUNT(DISTINCT date(s.at/1000,'unixepoch','localtime')) n FROM sales s WHERE {LIVE} GROUP BY 1)
            SELECT d.w,{HOUR},SUM(s.total)/d.n,COUNT(*),d.n FROM sales s JOIN d ON d.w=CAST(strftime('%w',s.at/1000,'unixepoch','localtime') AS INTEGER) WHERE {LIVE} GROUP BY 1,2 ORDER BY 1,2"), &span, &["day", "hour", "total", "count", "days"])?,
        "days": rows(c, &format!("SELECT date(s.at/1000,'unixepoch','localtime'),SUM(s.total),COUNT(*) FROM sales s WHERE {LIVE} GROUP BY 1 ORDER BY 1"), &span, &["day", "total", "count"])?,
        "cashiers": rows(c, "SELECT COALESCE(u.name,h.cashier), SUM(CASE WHEN s.voided_at IS NULL THEN s.total ELSE 0 END), SUM(s.voided_at IS NULL), SUM(s.voided_at IS NOT NULL),
                SUM(CASE WHEN s.voided_at IS NULL THEN s.discount+(SELECT COALESCE(SUM(disc),0) FROM sale_lines WHERE sale_id=s.id) ELSE 0 END)
             FROM sales s JOIN shifts h ON h.id=s.shift_id LEFT JOIN users u ON u.id=s.user_id WHERE s.at>=?1 AND s.at<?2 GROUP BY 1 ORDER BY 2 DESC", &span, &["name", "total", "count", "voided", "discount"])?,
    }))
}

/// Goods that land in the same basket clearly more often than chance would put them there,
/// and for at least a quarter of the people who buy the rarer one.
fn pairs(c: &Connection, from: i64, to: i64, sales: i64) -> Res<Vec<Value>> {
    c.prepare(&format!(
        "WITH x AS MATERIALIZED (SELECT DISTINCT l.sale_id s, l.product_id p FROM sale_lines l JOIN sales s ON s.id=l.sale_id WHERE {LIVE}),
              n AS MATERIALIZED (SELECT p, COUNT(*) n FROM x GROUP BY p),
              t AS (SELECT a.p a, b.p b, COUNT(*) both FROM x a JOIN x b ON b.s=a.s AND b.p>a.p GROUP BY 1,2 HAVING COUNT(*)>=4)
         SELECT t.a,t.b,t.both,na.n,nb.n FROM t JOIN n na ON na.p=t.a JOIN n nb ON nb.p=t.b
           JOIN products pa ON pa.id=t.a AND pa.active=1 JOIN products pb ON pb.id=t.b AND pb.active=1
         WHERE t.both*?3*2 >= na.n*nb.n*3 AND t.both*4 >= MIN(na.n,nb.n) ORDER BY t.both DESC, na.n+nb.n LIMIT 8"
    ))?
    .query_map([from, to, sales], |r| {
        let (a, b, both, na, nb): (i64, i64, i64, i64, i64) = (r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?);
        // Told from the rarer one: "of 20 who bought A, 15 also took B".
        let (a, b, of) = if na <= nb { (a, b, na) } else { (b, a, nb) };
        Ok(json!({"a": a, "b": b, "both": both, "of": of}))
    })?
    .collect()
}

/// Every sold line with its share of the discount on the whole sale taken off, and what the
/// goods cost. Sales from before a cost was known use the cost of now; without one, cost is NULL.
fn lines() -> String {
    format!(
        "WITH x AS (SELECT s.id sale, s.at, l.product_id pid, l.qty, p.name, p.cat, p.kind, p.unit,
              l.total-CAST(ROUND(COALESCE(1.0*s.discount*l.total/NULLIF(s.total+s.discount,0),0)) AS INTEGER) net,
              CASE WHEN l.cost>0 THEN l.cost WHEN p.cost>0 THEN CASE p.kind WHEN 'curah' THEN (p.cost*l.qty+500)/1000 ELSE p.cost*l.qty END END cost
            FROM sale_lines l JOIN sales s ON s.id=l.sale_id JOIN products p ON p.id=l.product_id WHERE {LIVE})"
    )
}
const PROFIT: &str = "COALESCE(SUM(net-cost),0),COALESCE(SUM(CASE WHEN cost IS NOT NULL THEN net END),0)";

/// The headline numbers of a stretch of time. `known` is the part of the sales whose cost is known.
fn figures(c: &Connection, from: i64, to: i64) -> Res<Value> {
    let (total, count) = sum(c, from, to)?;
    let (profit, known): (i64, i64) = c.query_row(&format!("{} SELECT {PROFIT} FROM x", lines()), [from, to], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let one = |sql: &str| -> Res<i64> { c.query_row(sql, [from, to], |r| r.get(0)) };
    let docs = |kind: &str| one(&format!("SELECT COALESCE(SUM(total),0) FROM stock_docs WHERE kind='{kind}' AND voided_at IS NULL AND at>=?1 AND at<?2"));
    Ok(json!({
        "total": total, "count": count, "profit": profit, "known": known,
        "discount": one(&format!("SELECT COALESCE(SUM(s.discount+(SELECT COALESCE(SUM(disc),0) FROM sale_lines WHERE sale_id=s.id)),0) FROM sales s WHERE {LIVE}"))?,
        "voided": one("SELECT COUNT(*) FROM sales WHERE voided_at>=?1 AND voided_at<?2")?,
        "voided_total": one("SELECT COALESCE(SUM(total),0) FROM sales WHERE voided_at>=?1 AND voided_at<?2")?,
        "cash_out": one("SELECT COALESCE(-SUM(amount),0) FROM cash_moves WHERE amount<0 AND at>=?1 AND at<?2")?,
        "bought": docs("beli")?, "thrown": -docs("buang")?, "counted": docs("hitung")?,
    }))
}

/// Everything the owner wants on one page, with cost and profit, so for admins only.
pub fn admin(c: &Connection, from: NaiveDate, to: NaiveDate, now: DateTime<Local>, warn_days: i64) -> Result<Value, Fail> {
    let length = (to - from).num_days() + 1;
    if !(1..=3660).contains(&length) {
        return Err(bad("Rentang tanggal salah"));
    }
    let (today, ms) = (now.date_naive(), now.timestamp_millis());
    let earlier = from - Days::new(length as u64);
    let span = [db::day_start(from), db::day_start(to + Days::new(1))];
    let rows = |sql: &str, names: &[&str]| rows(c, sql, &span, names);
    let x = lines();
    let start = db::day_start(today);
    let week = db::day_start(today - Days::new(7));
    let last_week = sum(c, week, week + (ms + 1 - start))?;

    // What is on the shelves now, whatever the period.
    let stock = c.query_row(
        "WITH v AS (SELECT id,price,cost,stock, CASE kind WHEN 'curah' THEN 1000 ELSE 1 END per FROM products WHERE active=1)
         SELECT COUNT(*), COALESCE(SUM(CASE WHEN stock>0 THEN cost*stock/per END),0), COALESCE(SUM(CASE WHEN stock>0 THEN price*stock/per END),0),
                COALESCE(SUM(cost=0),0), COALESCE(SUM(stock<=0),0), COALESCE(SUM(stock<0),0) FROM v",
        [],
        |r| Ok(json!({"products": r.get::<_, i64>(0)?, "cost": r.get::<_, i64>(1)?, "price": r.get::<_, i64>(2)?, "no_cost": r.get::<_, i64>(3)?, "empty": r.get::<_, i64>(4)?, "negative": r.get::<_, i64>(5)?})),
    )?;
    // Here for two months already, and nobody bought it in that time.
    let idle = c.query_row(
        "SELECT COUNT(*), COALESCE(SUM(p.cost*p.stock/CASE p.kind WHEN 'curah' THEN 1000 ELSE 1 END),0) FROM products p
         WHERE p.active=1 AND p.stock>0 AND EXISTS (SELECT 1 FROM stock_moves WHERE product_id=p.id AND at<?1)
           AND NOT EXISTS (SELECT 1 FROM sale_lines l JOIN sales s ON s.id=l.sale_id WHERE l.product_id=p.id AND s.at>=?1 AND s.voided_at IS NULL)",
        [db::day_start(today - Days::new(60))],
        |r| Ok(json!({"count": r.get::<_, i64>(0)?, "cost": r.get::<_, i64>(1)?})),
    )?;
    let expired = c.query_row(
        "SELECT COUNT(DISTINCT p.id), COALESCE(SUM(p.cost*b.left/CASE p.kind WHEN 'curah' THEN 1000 ELSE 1 END),0) FROM batches b JOIN products p ON p.id=b.product_id
         WHERE b.left>0 AND p.active=1 AND b.expires<?1",
        [today.to_string()],
        |r| Ok(json!({"count": r.get::<_, i64>(0)?, "cost": r.get::<_, i64>(1)?})),
    )?;
    // A wholesale price can lose money while the normal one does not.
    let at_loss: Vec<Value> = crate::sell::products(c)?
        .into_iter()
        .filter_map(|p| {
            let least = p.tiers.iter().map(|t| t.price).chain([p.price]).min()?;
            (p.cost > 0 && least < p.cost).then(|| json!({"id": p.id, "name": p.name, "kind": p.kind, "cost": p.cost, "price": least, "whole": least < p.price}))
        })
        .collect();
    let alerts = stock::alerts(c, today, warn_days)?;
    Ok(json!({
        "today": figures(c, start, ms + 1)?, "last_week": (last_week.1 > 0).then_some(last_week.0),
        "now": figures(c, span[0], span[1])?,
        // A shop that was not selling yet for part of it would seem to have grown enormously.
        "before": if first_sale(c)?.is_some_and(|f| f < db::day_start(earlier + Days::new(1))) { Some(figures(c, db::day_start(earlier), crate::extras::earlier_end(from, to, ms))?) } else { None },
        "days": rows(&format!("{x}, g AS (SELECT sale,SUM(net-cost) profit FROM x GROUP BY 1) SELECT date(s.at/1000,'unixepoch','localtime'),SUM(s.total),COUNT(*),COALESCE(SUM(g.profit),0) FROM sales s LEFT JOIN g ON g.sale=s.id WHERE {LIVE} GROUP BY 1 ORDER BY 1"), &["day", "total", "count", "profit"])?,
        "hours": rows(&format!("SELECT {HOUR},SUM(s.total),COUNT(*) FROM sales s WHERE {LIVE} GROUP BY 1 ORDER BY 1"), &["hour", "total", "count"])?,
        "methods": rows(&format!("SELECT s.method,SUM(s.total),COUNT(*) FROM sales s WHERE {LIVE} GROUP BY 1 ORDER BY 2 DESC"), &["name", "total", "count"])?,
        "cats": rows(&format!("{x} SELECT cat,SUM(net),COUNT(DISTINCT sale),{PROFIT} FROM x GROUP BY 1 ORDER BY 2 DESC"), &["name", "total", "count", "profit", "known"])?,
        "products": rows(&format!("{x} SELECT pid,name,kind,unit,SUM(qty),SUM(net),COUNT(DISTINCT sale),{PROFIT} FROM x GROUP BY 1 ORDER BY 8 DESC,2"), &["id", "name", "kind", "unit", "qty", "total", "count", "profit", "known"])?,
        "suppliers": rows("SELECT CASE supplier WHEN '' THEN 'Tanpa nama' ELSE supplier END,SUM(total),COUNT(*) FROM stock_docs WHERE kind='beli' AND voided_at IS NULL AND at>=?1 AND at<?2 GROUP BY 1 ORDER BY 2 DESC LIMIT 8", &["name", "total", "count"])?,
        "staff": rows("SELECT COALESCE(u.name,h.cashier),SUM(CASE WHEN s.voided_at IS NULL THEN s.total ELSE 0 END),SUM(s.voided_at IS NULL),SUM(s.voided_at IS NOT NULL),
                SUM(CASE WHEN s.voided_at IS NULL THEN s.discount+(SELECT COALESCE(SUM(disc),0) FROM sale_lines WHERE sale_id=s.id) ELSE 0 END)
             FROM sales s JOIN shifts h ON h.id=s.shift_id LEFT JOIN users u ON u.id=s.user_id WHERE s.at>=?1 AND s.at<?2 GROUP BY 1 ORDER BY 2 DESC", &["name", "total", "count", "voided", "discount"])?,
        "tills": rows("SELECT id,cashier,closed_at,counted-expected FROM shifts WHERE closed_at>=?1 AND closed_at<?2 ORDER BY id DESC", &["id", "cashier", "at", "gap"])?,
        "voids": rows("SELECT s.id,s.voided_at,s.total,s.void_reason,COALESCE(u.name,h.cashier),v.name FROM sales s JOIN shifts h ON h.id=s.shift_id LEFT JOIN users u ON u.id=s.user_id LEFT JOIN users v ON v.id=s.void_by
             WHERE s.voided_at>=?1 AND s.voided_at<?2 ORDER BY s.voided_at DESC LIMIT 50", &["id", "at", "total", "reason", "cashier", "by"])?,
        "discounts": rows(&format!("SELECT * FROM (SELECT s.id,s.at,s.total,s.discount+(SELECT COALESCE(SUM(disc),0) FROM sale_lines WHERE sale_id=s.id) off,COALESCE(u.name,h.cashier),a.name FROM sales s JOIN shifts h ON h.id=s.shift_id
             LEFT JOIN users u ON u.id=s.user_id LEFT JOIN users a ON a.id=s.approved_by WHERE {LIVE}) WHERE off>0 ORDER BY off DESC LIMIT 50"), &["id", "at", "total", "off", "cashier", "by"])?,
        "cash_out": rows("SELECT m.at,-m.amount,m.note,h.cashier FROM cash_moves m JOIN shifts h ON h.id=m.shift_id WHERE m.amount<0 AND m.at>=?1 AND m.at<?2 ORDER BY m.id DESC LIMIT 50", &["at", "total", "note", "cashier"])?,
        "stock": stock, "idle": idle, "expired": expired, "at_loss": at_loss,
        "low": alerts["low"].as_array().map_or(0, Vec::len), "expiring": alerts["expiring"].as_array().map_or(0, Vec::len),
        "labels": crate::sell::old_labels(c)?.len(),
        "open": c.query_row("SELECT cashier,opened_at FROM shifts WHERE closed_at IS NULL LIMIT 1", [], |r| Ok(json!({"cashier": r.get::<_, String>(0)?, "at": r.get::<_, i64>(1)?}))).optional()?,
    }))
}

/// A cost typed by the owner, for goods that were here before purchases were recorded.
#[derive(serde::Deserialize)]
pub struct NewCost {
    pub id: i64,
    pub was: i64,
    pub cost: i64,
}
/// Saves all of them, or none when a purchase changed one meanwhile.
pub fn set_costs(c: &mut Connection, new: &[NewCost]) -> Result<usize, Fail> {
    let t = c.transaction()?;
    for x in new {
        if !(1..=crate::sell::MAX).contains(&x.cost) {
            return Err(bad("Modal harus lebih dari nol"));
        }
        if t.execute("UPDATE products SET cost=?3 WHERE id=?1 AND cost=?2 AND active=1", [x.id, x.was, x.cost])? == 0 {
            return Err(Fail::stale("Ada modal yang baru saja berubah. Belum ada yang disimpan, buka lagi daftarnya."));
        }
    }
    t.commit()?;
    Ok(new.len())
}
