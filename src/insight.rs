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
