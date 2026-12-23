use crate::{db, device, extras, import, insight, online, printer, receipt, sell::*, stock, sync, users};
use rusqlite::Connection;
use std::io::Read;

/// A cashier selling without the owner.
fn sell(c: &mut Connection, register: i64, s: SaleIn) -> Result<i64, crate::Fail> {
    crate::sell::sell(c, register, s, &Who::default())
}
fn void(c: &mut Connection, register: i64, id: i64, reason: &str) -> Result<(), crate::Fail> {
    crate::sell::void(c, register, id, reason, None)
}
fn free(percent: i64) -> Who {
    Who { free: percent, ..Default::default() }
}
fn shop() -> Connection {
    let mut c = db::setup(Connection::open_in_memory().unwrap()).unwrap();
    let t = c.transaction().unwrap();
    for mut p in serde_json::from_str::<Vec<Product>>(crate::SAMPLES).unwrap() {
        p.id = 0;
        save(&t, p, true, "contoh").unwrap();
    }
    t.commit().unwrap();
    start_shift(&c, 1, "Ani", 100_000).unwrap();
    c
}
fn paper(r: &serde_json::Value) -> String {
    r["receipt"].as_array().unwrap().iter().map(|x| x["t"].as_str().unwrap()).collect::<Vec<_>>().join("\n")
}
fn order(key: &str, lines: &[(i64, i64, Option<i64>)], total: i64, method: &str, paid: i64) -> SaleIn {
    SaleIn { key: key.into(), discount: 0, total, method: method.into(), paid, lines: lines.iter().map(|&(id, qty, total)| LineIn { id, qty, total, disc: 0 }).collect() }
}
fn id(c: &Connection, name: &str) -> i64 {
    products(c).unwrap().into_iter().find(|p| p.name == name).unwrap().id
}
fn stock(c: &Connection, id: i64) -> i64 {
    find(c, id).unwrap().unwrap().stock
}
fn expected(c: &Connection) -> i64 {
    summary(c, open_shift(c, 1).unwrap().unwrap()).unwrap()["expected"].as_i64().unwrap()
}

#[test]
fn a_sale_moves_stock_and_cash_once() {
    let mut c = shop();
    let (flour, pepper) = (1, id(&c, "Merica Butir"));
    let o = order("sale-0001", &[(flour, 12, None), (pepper, 34, Some(5000))], 159_800, "Tunai", 200_000);
    let a = sell(&mut c, 1, o.clone()).unwrap();
    assert_eq!(sell(&mut c, 1, o).unwrap(), a, "a retry is the same sale");
    assert!(sell(&mut c, 1, order("sale-0001", &[(flour, 1, None)], 13_500, "Tunai", 13_500)).is_err());
    assert_eq!((stock(&c, flour), stock(&c, pepper)), (72, 7966));
    assert_eq!(expected(&c), 259_800);
    let r = sale(&c, a, &db::Shop::default()).unwrap();
    let text = &paper(&r);
    assert!(text.contains("40.200") && text.contains("12 x 12.900"), "{text}");
    assert!(text.lines().all(|l| l.chars().count() <= 32), "{text}");
}

#[test]
fn wrong_prices_and_short_cash_are_refused() {
    let mut c = shop();
    let pepper = id(&c, "Merica Butir");
    for o in [
        order("bad-00001", &[(1, 1, None)], 1000, "Tunai", 1000),
        order("bad-00002", &[(1, 1, None)], 13_500, "Tunai", 13_000),
        order("bad-00003", &[(pepper, 1000, Some(100))], 100, "Tunai", 100),
        order("bad-00004", &[(1, -5, None)], -67_500, "Tunai", 0),
        order("bad-00005", &[(1, 1, None)], 13_500, "Bon", 13_500),
        order("bad-00006", &[], 0, "Tunai", 0),
    ] {
        assert!(sell(&mut c, 1, o).is_err());
    }
    assert_eq!(stock(&c, 1), 84);
    assert_eq!(expected(&c), 100_000);
}

#[test]
fn void_returns_stock_and_uses_todays_drawer() {
    let mut c = shop();
    let s = sell(&mut c, 1, order("void-0001", &[(1, 2, None)], 27_000, "Tunai", 50_000)).unwrap();
    assert_eq!(end_shift(&c, 1, 127_000).unwrap()["expected"], 127_000);
    assert!(void(&mut c, 1, s, "salah").is_err(), "needs an open drawer");
    let first = 1;
    start_shift(&c, 1, "Budi", 50_000).unwrap();
    void(&mut c, 1, s, "salah barang").unwrap();
    assert!(void(&mut c, 1, s, "lagi").is_err());
    assert_eq!(stock(&c, 1), 84);
    assert_eq!(expected(&c), 23_000);
    assert_eq!(summary(&c, first).unwrap()["expected"], 127_000, "a closed shift never changes");
}

#[test]
fn only_one_shift_and_no_sale_without_it() {
    let mut c = shop();
    assert!(start_shift(&c, 1, "Budi", 0).is_err());
    cash_move(&c, 1, -20_000, "beli plastik").unwrap();
    assert_eq!(expected(&c), 80_000);
    end_shift(&c, 1, 75_000).unwrap();
    assert!(sell(&mut c, 1, order("late-0001", &[(1, 1, None)], 13_500, "QRIS", 13_500)).is_err());
}

#[test]
fn loose_goods_round_like_the_screen() {
    assert_eq!(rupiah_to_grams(145_000, 5000), 34);
    assert_eq!(grams_to_rupiah(145_000, 100), 14_500);
    assert_eq!(grams_to_rupiah(38_000, 33), 1300);
    assert_eq!(grams_to_rupiah(11_500, 1), 100);
}

#[test]
fn import_reads_messy_files() {
    for (s, n) in [("Rp 13.500", 13500.), ("13,500", 13500.), ("13.500,50", 13500.5), ("1.250.000", 1_250_000.), ("2,5", 2.5), ("1.125000", 1.125), ("13500", 13500.), ("Rp. 7.500,-", 7500.)] {
        assert_eq!(import::parse_number(s), Some(n), "{s}");
    }
    let mut c = shop();
    let csv = "Daftar barang 2026;;;;\nNama Barang;Kode;Harga Jual;Satuan;Stok\nGaram Kasar;;Rp 9.000;kg;2,5\nTepung Terigu Serbaguna 1 kg;8990000000013;14.000;pcs;\nTanpa Harga;;;pcs;1\nGaram Kasar;;9000;kg;1\n";
    let trial = import::run(&mut c, "a.csv", csv.as_bytes(), false).unwrap();
    assert_eq!((&trial["added"], &trial["updated"], &trial["failed"]), (&1.into(), &1.into(), &2.into()), "{trial}");
    assert_eq!(products(&c).unwrap().len(), 69, "a trial saves nothing");
    import::run(&mut c, "a.csv", csv.as_bytes(), true).unwrap();
    let salt = find(&c, id(&c, "Garam Kasar")).unwrap().unwrap();
    assert_eq!((salt.kind.as_str(), salt.price, salt.stock), ("curah", 9000, 2500));
    let flour = find(&c, 1).unwrap().unwrap();
    assert_eq!((flour.price, flour.stock, flour.tiers.len()), (14_000, 84, 2), "blank columns keep old values");
    let mut c = shop();
    assert_eq!(import::run(&mut c, "t.csv", import::TEMPLATE.as_bytes(), false).unwrap()["failed"], 0);
    assert!(import::run(&mut c, "x.xlsx", b"not excel", false).is_err());
}

#[test]
fn printer_gets_escpos_over_lan_and_failure_is_reported() {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let mut cfg = printer::Config { kind: "lan".into(), target: l.local_addr().unwrap().to_string(), ..Default::default() };
    let got = std::thread::spawn(move || {
        let mut b = vec![];
        l.accept().unwrap().0.read_to_end(&mut b).unwrap();
        b
    });
    printer::send(&cfg, &printer::job(&cfg, &["Dus 20×20".to_string().into()], None, true)).unwrap();
    let b = got.join().unwrap();
    assert!(b.starts_with(&[0x1b, b'@', 0x1b, b'p', 0, 50, 50]));
    assert!(b.windows(9).any(|w| w == b"Dus 20x20") && b.ends_with(&[0x1d, b'V', 1]));
    assert!(printer::send(&cfg, b"x").is_err(), "an unplugged printer is an error, not a hang");
    cfg.target.clear();
    assert!(printer::send(&cfg, b"x").is_err());
}

#[test]
fn backup_can_be_opened() {
    let dir = std::env::temp_dir().join(format!("pos-test-{}", std::process::id()));
    let c = shop();
    let f = db::backup(&c, &dir, "").unwrap();
    db::backup(&c, &dir, "").unwrap();
    assert_eq!(products(&db::open(&f).unwrap()).unwrap().len(), 69);
    std::fs::remove_dir_all(dir).unwrap();
}

fn get(c: &Connection, id: i64) -> Product {
    find(c, id).unwrap().unwrap()
}
/// The rule every stock change must keep.
fn batches_match(c: &Connection) {
    let wrong: i64 = c
        .query_row("SELECT COUNT(*) FROM products p WHERE MAX(stock,0) <> (SELECT COALESCE(SUM(left),0) FROM batches WHERE product_id=p.id)", [], |r| r.get(0))
        .unwrap();
    assert_eq!(wrong, 0, "batches and stock disagree");
}
fn bought(c: &mut Connection, key: &str, id: i64, qty: i64, total: i64, expires: Option<&str>) -> i64 {
    let b = stock::Buy { key: key.into(), supplier: "Agen".into(), lines: vec![stock::BuyLine { id, qty, total, expires: expires.map(Into::into) }] };
    let a = stock::buy(c, b.clone()).unwrap();
    assert_eq!(stock::buy(c, b).unwrap(), a, "a retry is the same purchase");
    batches_match(c);
    a
}

#[test]
fn purchases_average_the_cost_and_can_be_undone() {
    let mut c = shop();
    bought(&mut c, "buy-00001", 1, 16, 160_000, None);
    assert_eq!((get(&c, 1).stock, get(&c, 1).cost), (100, 10_000), "unknown old cost is not averaged in");
    let second = bought(&mut c, "buy-00002", 1, 100, 1_200_000, Some("2027-05-01"));
    assert_eq!((get(&c, 1).stock, get(&c, 1).cost), (200, 11_000));
    stock::cancel(&mut c, second).unwrap();
    assert!(stock::cancel(&mut c, second).is_err());
    assert_eq!((get(&c, 1).stock, get(&c, 1).cost), (100, 10_000));
    let pepper = id(&c, "Merica Butir");
    bought(&mut c, "buy-00003", pepper, 2_500, 300_000, None);
    assert_eq!(get(&c, pepper).cost, 120_000, "loose goods cost is per kg");
    batches_match(&c);
}

#[test]
fn nearest_expiry_leaves_first_and_voids_return_to_their_batch() {
    let mut c = shop();
    let yeast = id(&c, "Ragi Instan 11 g");
    let old = get(&c, yeast).stock;
    bought(&mut c, "exp-00001", yeast, 10, 40_000, Some("2027-09-01"));
    bought(&mut c, "exp-00002", yeast, 10, 40_000, Some("2027-03-01"));
    let n = old + 4;
    let s = sell(&mut c, 1, order("exp-sale1", &[(yeast, n, None)], 5000 * n, "QRIS", 5000 * n)).unwrap();
    let left = |c: &Connection| -> Vec<(String, i64)> {
        c.prepare("SELECT expires,left FROM batches WHERE product_id=?1 AND expires IS NOT NULL ORDER BY expires").unwrap()
            .query_map([yeast], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect()
    };
    assert_eq!(left(&c), [("2027-03-01".into(), 6), ("2027-09-01".into(), 10)]);
    assert_eq!(get(&c, yeast).expires.as_deref(), Some("2027-03-01"));
    batches_match(&c);
    void(&mut c, 1, s, "salah").unwrap();
    assert_eq!(left(&c), [("2027-03-01".into(), 10), ("2027-09-01".into(), 10)]);
    batches_match(&c);
    let first: i64 = c.query_row("SELECT id FROM batches WHERE expires='2027-03-01'", [], |r| r.get(0)).unwrap();
    let a = stock::alerts(&c, "2027-02-10".parse().unwrap(), 30).unwrap();
    assert_eq!(a["expiring"].as_array().unwrap().len(), 1);
    stock::discard(&mut c, "throw-0001", first).unwrap();
    assert_eq!(get(&c, yeast).stock, old + 10);
    batches_match(&c);
}

#[test]
fn repacking_moves_weight_cost_and_expiry() {
    let mut c = shop();
    let t = c.transaction().unwrap();
    let blank = Product { id: 0, barcode: None, cat: "Tepung".into(), name: "Terigu Sak 25 kg".into(), stock: 0, grams: 0, tiers: vec![], ..find(&t, 1).unwrap().unwrap() };
    let sack = save(&t, blank, false, "ubah").unwrap();
    t.commit().unwrap();
    assert_eq!(get(&c, sack).grams, 25_000);
    let (kilo, loose) = (1, id(&c, "Terigu Curah"));
    let (kilos, bulk) = (get(&c, kilo).stock, get(&c, loose).stock);
    bought(&mut c, "sack-0001", sack, 2, 480_000, Some("2027-06-01"));
    let r = |key: &str, used, a, b| stock::Repack { key: key.into(), from: sack, used, lines: vec![stock::PackLine { id: kilo, qty: a }, stock::PackLine { id: loose, qty: b }] };
    assert!(stock::repack(&mut c, r("pack-0001", 1, 20, 5_001)).is_err(), "more than was opened");
    assert!(stock::repack(&mut c, r("pack-0002", 3, 20, 4_000)).is_err(), "more than is in stock");
    let done = stock::repack(&mut c, r("pack-0003", 1, 20, 4_000)).unwrap();
    assert_eq!((get(&c, sack).stock, get(&c, kilo).stock, get(&c, loose).stock), (1, kilos + 20, bulk + 4_000));
    assert_eq!((get(&c, kilo).cost, get(&c, loose).cost), (10_000, 10_000), "240.000 over the 24 kg that remain");
    assert_eq!(get(&c, kilo).expires.as_deref(), Some("2027-06-01"));
    assert_eq!(stock::docs(&c, "kemas").unwrap()[0]["loss"], 1_000);
    batches_match(&c);
    stock::cancel(&mut c, done).unwrap();
    assert_eq!((get(&c, sack).stock, get(&c, kilo).stock, get(&c, kilo).cost), (2, kilos, 0));
    assert_eq!(get(&c, sack).expires.as_deref(), Some("2027-06-01"));
    batches_match(&c);
}

#[test]
fn counting_keeps_sales_made_meanwhile() {
    let mut c = shop();
    let pause = || std::thread::sleep(std::time::Duration::from_millis(20));
    pause();
    // 80 on the shelf, not 84; then 4 are sold before the count is saved.
    let counted = std::time::Instant::now();
    pause();
    sell(&mut c, 1, order("cnt-sale1", &[(1, 4, None)], 54_000, "QRIS", 54_000)).unwrap();
    let line = |id, counted, ago| stock::CountLine { id, counted, ago };
    let ago = counted.elapsed().as_millis() as i64;
    stock::count(&mut c, stock::Count { key: "count-001".into(), lines: vec![line(1, 80, ago)] }).unwrap();
    assert_eq!(get(&c, 1).stock, 76);
    pause();
    stock::count(&mut c, stock::Count { key: "count-002".into(), lines: vec![line(1, 90, 0), line(2, 46, 0)] }).unwrap();
    assert_eq!((get(&c, 1).stock, get(&c, 2).stock), (90, 46));
    batches_match(&c);
}

#[test]
fn selling_below_zero_then_buying_stays_right() {
    let mut c = shop();
    let last = id(&c, "Plastik Segitiga isi 50");
    sell(&mut c, 1, order("neg-sale1", &[(last, 5, None)], 47_500, "QRIS", 47_500)).unwrap();
    assert_eq!(get(&c, last).stock, -5);
    batches_match(&c);
    bought(&mut c, "neg-buy-1", last, 20, 160_000, Some("2028-01-01"));
    assert_eq!((get(&c, last).stock, get(&c, last).cost), (15, 8_000));
    let a = stock::alerts(&c, "2027-01-01".parse().unwrap(), 30).unwrap();
    assert!(!a["low"].as_array().unwrap().iter().any(|x| x["id"] == last), "15 left, 5 a week");
}

#[test]
fn a_stage_2_database_upgrades_with_a_copy() {
    let dir = std::env::temp_dir().join(format!("pos-upgrade-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("pos.db");
    let c = Connection::open(&file).unwrap();
    c.execute_batch(db::V1).unwrap();
    c.execute_batch("INSERT INTO products (name,cat,kind,price,unit,stock,shape,color,label) VALUES
        ('Gula 500 g','Gula','pcs',9000,'pcs',7,'pouch','#000','GULA'),('Lada','Bumbu','curah',9000,'kg',-20,'heap','#000','LADA')").unwrap();
    db::set(&c, "pin", &users::hash("2468").unwrap()).unwrap();
    drop(c);
    for _ in 0..2 {
        let c = db::open(&file).unwrap();
        assert_eq!((get(&c, 1).stock, get(&c, 1).grams, get(&c, 2).stock), (7, 500, -20));
        let u = users::list(&c).unwrap();
        assert_eq!((u.len(), u[0].role.as_str(), u[0].can("report")), (1, "admin", true));
        assert!(users::matches(&users::pin_of(&c, u[0].id).unwrap().unwrap(), "2468"), "the owner's PIN still works");
        batches_match(&c);
    }
    assert!(dir.join("backup/sebelum-versi-5.db").exists());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn discounts_need_the_owner_and_show_on_the_receipt() {
    let mut c = shop();
    let mut o = order("disc-0001", &[(1, 2, None), (2, 1, None)], 37_500, "Tunai", 40_000);
    o.lines[0].disc = 2_000;
    o.discount = 3_000; // 42.500 - 2.000 - 3.000
    assert!(sell(&mut c, 1, o.clone()).is_err(), "12% without the PIN");
    assert!(crate::sell::sell(&mut c, 1, o.clone(), &free(11)).is_err());
    let a = crate::sell::sell(&mut c, 1, o, &free(12)).unwrap();
    assert_eq!(expected(&c), 137_500);
    let r = sale(&c, a, &db::Shop::default()).unwrap();
    let text = &paper(&r);
    for part in ["  Diskon                  -2.000", "Subtotal, 3 barang        40.500", "Diskon                    -3.000", "TOTAL                   Rp37.500", "Kembalian                  2.500"] {
        assert!(text.contains(part), "{part}\n{text}");
    }
    for (line, whole) in [(28_000, 0), (-1, 0), (0, 50_000), (0, -5)] {
        let mut o = order("disc-0002", &[(1, 2, None)], 27_000 - line - whole, "Tunai", 90_000);
        o.lines[0].disc = line;
        o.discount = whole;
        assert!(crate::sell::sell(&mut c, 1, o, &free(100)).is_err());
    }
}

#[test]
fn an_unfinished_day_is_compared_up_to_the_same_time() {
    let d = |s: &str| s.parse::<chrono::NaiveDate>().unwrap();
    let ten = db::day_start(d("2026-03-10")) + 10 * 3_600_000;
    assert_eq!(extras::earlier_end(d("2026-03-10"), d("2026-03-10"), ten), db::day_start(d("2026-03-09")) + 10 * 3_600_000);
    assert_eq!(extras::earlier_end(d("2026-03-04"), d("2026-03-10"), ten), db::day_start(d("2026-03-03")) + 10 * 3_600_000);
    assert_eq!(extras::earlier_end(d("2026-03-08"), d("2026-03-09"), ten), db::day_start(d("2026-03-08")), "finished days count whole");
}

#[test]
fn report_adds_up_and_skips_voids() {
    let mut c = shop();
    let pepper = id(&c, "Merica Butir");
    let mut o = order("rep-00001", &[(1, 2, None), (pepper, 100, Some(14_500))], 40_000, "Tunai", 40_000);
    o.discount = 1_500;
    crate::sell::sell(&mut c, 1, o, &free(100)).unwrap();
    let gone = sell(&mut c, 1, order("rep-00002", &[(1, 1, None)], 13_500, "QRIS", 13_500)).unwrap();
    sell(&mut c, 1, order("rep-00003", &[(1, 1, None)], 13_500, "QRIS", 13_500)).unwrap();
    void(&mut c, 1, gone, "salah").unwrap();
    let today = chrono::Local::now().date_naive();
    let r = extras::report(&c, today, today).unwrap();
    assert_eq!((&r["total"], &r["count"], &r["voided"], &r["discount"], &r["before"]), (&53_500.into(), &2.into(), &1.into(), &1_500.into(), &0.into()));
    for part in ["days", "hours", "methods", "cashiers"] {
        assert_eq!(r[part].as_array().unwrap().iter().map(|x| x["total"].as_i64().unwrap()).sum::<i64>(), 53_500, "{part}");
    }
    assert_eq!((&r["products"][0]["qty"], &r["products"][0]["total"]), (&3.into(), &40_500.into()));
    assert_eq!(r["days"][0]["day"], today.to_string());
    let next = today.succ_opt().unwrap();
    let r = extras::report(&c, next, next).unwrap();
    assert_eq!((&r["total"], &r["before"]), (&0.into(), &53_500.into()));
    assert!(extras::report(&c, next, today).is_err());
}

#[test]
fn bundles_and_own_barcodes() {
    let mut c = shop();
    let part = |id, qty| extras::Part { id, qty };
    let b = extras::save_bundle(&mut c, extras::Bundle { id: 0, name: "Paket bolu".into(), lines: vec![part(1, 1), part(4, 250)] }).unwrap();
    extras::save_bundle(&mut c, extras::Bundle { id: b, name: "Paket bolu 2 loyang".into(), lines: vec![part(1, 2)] }).unwrap();
    assert!(extras::save_bundle(&mut c, extras::Bundle { id: 0, name: "X".into(), lines: vec![part(9999, 1)] }).is_err());
    let all = extras::bundles(&c).unwrap();
    assert_eq!((all.len(), all[0].name.as_str(), all[0].lines.len()), (1, "Paket bolu 2 loyang", 1));
    c.execute("UPDATE products SET barcode=NULL WHERE id=1", []).unwrap();
    assert_eq!(extras::give_barcodes(&mut c, &[1, 2]).unwrap(), 1, "existing barcodes stay");
    assert_eq!(get(&c, 1).barcode.as_deref(), Some("2000000000015"));
    let bytes = extras::labels(&c, &db::Shop::default(), &[extras::Label { id: 1, copies: 2 }], false).unwrap();
    assert_eq!(bytes.windows(13).filter(|w| *w == b"2000000000015").count(), 2);
    assert!(extras::labels(&c, &db::Shop::default(), &[extras::Label { id: 1, copies: 201 }], false).is_err());
    extras::delete_bundle(&mut c, b).unwrap();
}

#[test]
fn rights_follow_the_person_and_an_admin_always_remains() {
    let c = shop();
    let pin = users::hash("1111").unwrap();
    let person = |id, name: &str, role: &str, perms: &[&str]| users::User { id, name: name.into(), role: role.into(), perms: perms.iter().map(|p| p.to_string()).collect() };
    let boss = users::save(&c, &person(0, "Siti", "admin", &[]), Some(&pin)).unwrap();
    let ani = users::save(&c, &person(0, "Ani", "kasir", &["sell"]), Some(&pin)).unwrap();
    assert!(users::save(&c, &person(0, "ani", "kasir", &[]), Some(&pin)).is_err(), "names are unique");
    assert!(users::save(&c, &person(0, "Budi", "kasir", &["everything"]), Some(&pin)).is_err());
    assert!(users::save(&c, &person(boss, "Siti", "kasir", &["sell"]), None).is_err(), "the last admin stays admin");
    assert!(users::remove(&c, boss).is_err());

    let mut s = users::Sessions::default();
    let key = s.start(ani);
    let u = s.who(&c, &key).unwrap().unwrap();
    assert!(u.can("sell") && !u.can("report") && !u.can("settings"));
    users::save(&c, &person(ani, "Ani", "kasir", &["sell", "void"]), None).unwrap();
    assert!(s.who(&c, &key).unwrap().unwrap().can("void"), "works at once");
    users::remove(&c, ani).unwrap();
    assert!(s.who(&c, &key).unwrap().is_none(), "a removed person is out at once");

    let pass = s.pass(boss, "discount", 5_000);
    assert_eq!(s.approved(&pass, "discount", 5_000), Some(boss));
    assert!(s.approved(&pass, "discount", 5_001).is_none() && s.approved(&pass, "void", 0).is_none());
    s.spend(&pass);
    assert!(s.approved(&pass, "discount", 1).is_none(), "good for one sale");
    for _ in 0..5 {
        assert!(s.check(boss, &pin, "0000").is_err());
    }
    assert!(s.check(boss, &pin, "1111").is_err(), "paused after five wrong PINs");
}

/// Records a finished sale at a chosen time, lines as (product, rupiah).
fn past(c: &Connection, at: chrono::NaiveDateTime, lines: &[(i64, i64)], voided: bool) {
    let at = at.and_local_timezone(chrono::Local).unwrap().timestamp_millis();
    let seq: i64 = c.query_row("SELECT COALESCE(MAX(seq),0)+1 FROM sales", [], |r| r.get(0)).unwrap();
    let total: i64 = lines.iter().map(|l| l.1).sum();
    c.execute("INSERT INTO sales (key,register_id,seq,shift_id,at,method,total,paid,voided_at) VALUES (?1,1,?2,1,?3,'Tunai',?4,?4,?5)", rusqlite::params![format!("past-{seq}"), seq, at, total, voided.then_some(at)]).unwrap();
    let id = c.last_insert_rowid();
    for (p, t) in lines {
        c.execute("INSERT INTO sale_lines (sale_id,product_id,name,kind,qty,price,total,cost) VALUES (?1,?2,'x','pcs',1,?3,?3,0)", [id, *p, *t]).unwrap();
    }
}
fn at(day: &str, hour: u32) -> chrono::NaiveDateTime {
    day.parse::<chrono::NaiveDate>().unwrap().and_hms_opt(hour, 30, 0).unwrap()
}

#[test]
fn dashboard_compares_the_same_stretch_of_time() {
    let c = shop();
    let now = at("2026-03-31", 12).and_local_timezone(chrono::Local).unwrap(); // a Tuesday
    past(&c, at("2026-01-20", 9), &[(1, 500)], false);
    past(&c, at("2026-02-03", 9), &[(1, 7_000)], false);
    past(&c, at("2026-03-10", 9), &[(1, 2_000)], false);
    past(&c, at("2026-03-24", 9), &[(1, 4_000)], false);
    past(&c, at("2026-03-24", 17), &[(1, 9_000)], false); // later than now, so not part of the comparison
    past(&c, at("2026-03-31", 9), &[(1, 5_000)], false);
    past(&c, at("2026-03-31", 10), &[(1, 1_000)], true);
    let d = insight::dashboard(&c, now, 30).unwrap();
    assert_eq!((&d["today"]["total"], &d["today"]["count"], &d["today"]["voided"]), (&5_000.into(), &1.into(), &1.into()));
    assert_eq!(d["last_week"], 4_000);
    assert_eq!((&d["month"]["total"], &d["month"]["before"]), (&20_000.into(), &7_000.into()), "February ends before the 31st");
    assert_eq!(d["usual"], serde_json::json!([{"hour": 9, "total": 3_000}, {"hour": 17, "total": 4_500}]), "averaged over the two Tuesdays that had sales");
    let empty = insight::dashboard(&shop(), now, 30).unwrap();
    assert!(empty["last_week"].is_null() && empty["month"]["before"].is_null());
}

#[test]
fn the_admin_page_knows_profit_only_where_cost_is_known() {
    let mut c = shop();
    let pepper = id(&c, "Merica Butir");
    c.execute("UPDATE products SET cost=0", []).unwrap();
    let mut o = order("adm-00001", &[(1, 2, None), (pepper, 100, Some(14_500))], 40_000, "Tunai", 40_000);
    o.discount = 1_500; // 41.500 before it
    crate::sell::sell(&mut c, 1, o, &free(100)).unwrap();
    let gone = sell(&mut c, 1, order("adm-00002", &[(1, 1, None)], 13_500, "Tunai", 13_500)).unwrap();
    void(&mut c, 1, gone, "salah").unwrap();
    cash_move(&c, 1, -5_000, "parkir").unwrap();
    let now = chrono::Local::now();
    let day = now.date_naive();
    let look = |c: &Connection| insight::admin(c, day, day, now + chrono::Duration::seconds(5), 30).unwrap();

    let r = look(&c);
    assert_eq!((&r["now"]["total"], &r["now"]["known"], &r["now"]["profit"]), (&40_000.into(), &0.into(), &0.into()));
    let cost = |id, was, cost| insight::NewCost { id, was, cost };
    assert!(insight::set_costs(&mut c, &[cost(1, 0, 10_000), cost(pepper, 7, 90_000)]).is_err());
    assert_eq!(get(&c, 1).cost, 0, "all or nothing");
    assert!(insight::set_costs(&mut c, &[cost(1, 0, 0)]).is_err());
    insight::set_costs(&mut c, &[cost(1, 0, 10_000)]).unwrap();
    // The flour carries 27.000/41.500 of the discount: 976.
    let r = look(&c);
    assert_eq!((&r["now"]["known"], &r["now"]["profit"]), (&26_024.into(), &6_024.into()));
    assert_eq!((&r["days"][0]["profit"], &r["products"][0]["profit"]), (&6_024.into(), &6_024.into()));
    insight::set_costs(&mut c, &[cost(pepper, 0, 90_000)]).unwrap();
    let r = look(&c);
    assert_eq!((&r["now"]["known"], &r["now"]["profit"]), (&40_000.into(), &11_000.into()), "40.000 - 20.000 - 9.000");
    assert_eq!((&r["now"]["voided"], &r["now"]["voided_total"], &r["now"]["cash_out"]), (&1.into(), &13_500.into(), &5_000.into()));
    assert_eq!((r["voids"][0]["reason"].as_str(), r["cash_out"][0]["note"].as_str()), (Some("salah"), Some("parkir")));
    assert_eq!(r["at_loss"].as_array().unwrap().len(), 0);
    assert!(r["before"].is_null(), "the shop was not selling yet");
    // A sale keeps the cost it was made with.
    sell(&mut c, 1, order("adm-00003", &[(1, 1, None)], 13_500, "Tunai", 13_500)).unwrap();
    insight::set_costs(&mut c, &[cost(1, 10_000, 13_000)]).unwrap();
    let r = look(&c);
    assert_eq!(r["at_loss"][0]["whole"], true, "the wholesale price is below cost: {}", r["at_loss"]);
    let kept = r["products"].as_array().unwrap().iter().find(|p| p["id"] == 1).unwrap()["profit"].as_i64().unwrap();
    assert_eq!(kept, (26_024 - 26_000) + 3_500);
}

#[test]
fn old_copies_leave_both_folders_but_nothing_else_does() {
    let dir = std::env::temp_dir().join(format!("pos-lama-{}", std::process::id()));
    let usb = dir.join("usb");
    std::fs::create_dir_all(&usb).unwrap();
    for i in 1..=31 {
        std::fs::write(usb.join(format!("pos-2020-01-{i:02}.db")), "x").unwrap();
    }
    for other in ["foto.jpg", "pos-penting!!!.db", "sebelum-pulih-2020.db"] {
        std::fs::write(usb.join(other), "x").unwrap();
    }
    db::backup(&shop(), &dir, &usb.to_string_lossy()).unwrap();
    let left: Vec<String> = std::fs::read_dir(&usb).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    assert_eq!(left.len(), 33, "30 daily copies and three files that are not ours: {left:?}");
    assert!(!left.contains(&"pos-2020-01-02.db".into()) && left.contains(&"pos-2020-01-03.db".into()));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn analysis_finds_pairs_movers_and_idle_goods() {
    let c = shop();
    let today: chrono::NaiveDate = "2026-03-31".parse().unwrap();
    let day = |n: u64, h| (today - chrono::Days::new(n)).and_hms_opt(h, 15, 0).unwrap();
    let old = day(90, 8).and_local_timezone(chrono::Local).unwrap().timestamp_millis();
    c.execute("UPDATE batches SET at=?1", [old]).unwrap();
    c.execute("UPDATE stock_moves SET at=?1", [old]).unwrap();
    c.execute("UPDATE stock_moves SET at=?1 WHERE product_id=7", [day(3, 8).and_utc().timestamp_millis()]).unwrap();
    c.execute("UPDATE batches SET at=?1 WHERE product_id=7", [day(3, 8).and_utc().timestamp_millis()]).unwrap();
    past(&c, day(60, 9), &[(5, 100)], false);
    for n in 1..=10 {
        past(&c, day(n, 9), &[(1, 1_000), (2, 2_000)], false);
        past(&c, day(n, 10), &[(3, 500)], false);
        past(&c, day(n, 11), &[(4, 500), (1, 1_000)], n > 2);
    }
    past(&c, day(0, 9), &[(6, 9_000)], false); // today is not finished
    let a = insight::analysis(&c, today, 30).unwrap();
    assert_eq!((&a["total"], &a["count"], &a["compare"]), (&38_000.into(), &22.into(), &true.into()));
    assert_eq!(a["pairs"], serde_json::json!([{"a": 2, "b": 1, "both": 10, "of": 10}]), "two shared baskets are too few to count");
    let p = a["products"].as_array().unwrap();
    assert_eq!((&p[0]["id"], &p[0]["total"]), (&2.into(), &20_000.into()));
    assert!(p.iter().any(|x| x["id"] == 5 && x["total"] == 0 && x["before"] == 100));
    let idle: Vec<i64> = a["idle"].as_array().unwrap().iter().map(|x| x["id"].as_i64().unwrap()).collect();
    assert!(idle.contains(&5) && idle.contains(&8) && ![1, 2, 3, 4, 6, 7].iter().any(|i| idle.contains(i)), "sold, new and today's goods are not idle");
    let sum = |k: &str| a[k].as_array().unwrap().iter().map(|x| x["total"].as_i64().unwrap()).sum::<i64>();
    assert_eq!((sum("days"), sum("cashiers"), &a["cashiers"][0]["voided"]), (38_000, 38_000, &8.into()));
    let heat: i64 = a["heat"].as_array().unwrap().iter().map(|x| x["total"].as_i64().unwrap() * x["days"].as_i64().unwrap()).sum();
    assert!((38_000 - heat).abs() < 40, "averages add back up, {heat}");
    assert_eq!(insight::analysis(&c, today, 90).unwrap()["compare"], false);
    assert!(insight::analysis(&c, today, 0).is_err());
}

#[test]
fn closed_shifts_can_be_read_and_printed_again() {
    let mut c = shop();
    assert!(extras::popular(&c).unwrap().is_empty());
    let (one, two) = (get(&c, 1).price, get(&c, 2).price);
    sell(&mut c, 1, order("shift-0001", &[(2, 1, None)], two, "Tunai", 100_000)).unwrap();
    sell(&mut c, 1, order("shift-0002", &[(2, 1, None), (1, 1, None)], one + two, "QRIS", one + two)).unwrap();
    cash_move(&c, 1, -20_000, "beli plastik").unwrap();
    assert!(shifts(&c).unwrap().is_empty(), "an open shift is not listed");
    let want = 100_000 + two - 20_000;
    let done = end_shift(&c, 1, want - 500).unwrap();
    assert_eq!(shifts(&c).unwrap()[0]["expected"], want);
    let shop = db::shop(&c).unwrap();
    let text = receipt::text(&receipt::shift(&shop, &done));
    assert!(text.lines().all(|l| l.chars().count() <= shop.printer.width()), "{text}");
    assert!(text.contains("beli plastik") && text.lines().any(|l| l.starts_with("Selisih") && l.ends_with("-500")), "{text}");
    assert_eq!(extras::popular(&c).unwrap()[0], 2);
}

#[test]
fn a_backup_can_be_put_back() {
    let dir = std::env::temp_dir().join(format!("pos-pulih-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("usb")).unwrap();
    let usb = dir.join("usb").to_string_lossy().into_owned();
    let mut c = shop();
    sell(&mut c, 1, order("sale-0001", &[(1, 1, None)], 13_500, "Tunai", 13_500)).unwrap();
    let file = db::backup(&c, &dir, &usb).unwrap();
    assert!(db::backed_up_today(&dir, &usb) && !db::backed_up_today(&dir, "/tidak/ada"));
    assert!(db::backup(&c, &dir, &dir.join("backup").to_string_lossy()).is_err(), "never onto itself");
    let on_stick: Vec<_> = std::fs::read_dir(&usb).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(on_stick, [file.file_name().unwrap()], "no half copy is left beside it");
    assert!(std::fs::metadata(&file).unwrap().len() > 0);
    sell(&mut c, 1, order("sale-0002", &[(1, 2, None)], 27_000, "Tunai", 27_000)).unwrap();
    assert_eq!(stock(&c, 1), 81);

    std::fs::write(dir.join("backup/rusak.db"), "bukan database").unwrap();
    let seen = db::copies(&dir, &usb);
    assert_eq!((seen.len(), seen[0].sales), (2, 1), "{seen:?}");
    assert!(db::restore(&mut c, &dir, &dir.join("backup/rusak.db")).is_err());
    assert_eq!(stock(&c, 1), 81, "a bad copy changes nothing");

    let safe = db::restore(&mut c, &dir, &file).unwrap();
    assert_eq!(stock(&c, 1), 83);
    batches_match(&c);
    sell(&mut c, 1, order("sale-0003", &[(1, 1, None)], 13_500, "Tunai", 13_500)).unwrap();
    db::restore(&mut c, &dir, &safe).unwrap();
    assert_eq!(stock(&c, 1), 81, "and what was there before can come back too");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_barcode_cut_short_by_excel_is_refused() {
    let mut c = shop();
    let csv = "Nama;Barcode;Harga\nGula Baru;8,99E+12;15000\nGula Lain;KE+12;15000\n";
    let r = import::run(&mut c, "a.csv", csv.as_bytes(), true).unwrap();
    assert_eq!((r["added"].as_i64(), r["failed"].as_i64()), (Some(1), Some(1)), "{r}");
}

fn dump(c: &Connection, tbl: &str) -> Vec<String> {
    let mut s = c.prepare(&format!("SELECT * FROM {tbl}")).unwrap();
    let names: Vec<String> = s.column_names().into_iter().map(String::from).collect();
    let mut rows: Vec<String> = s
        .query_map([], |r| Ok(names.iter().enumerate().filter(|(_, n)| !matches!(n.as_str(), "pin" | "cost" | "photo")).map(|(i, n)| format!("{n}={:?}", r.get_ref(i).unwrap())).collect::<Vec<_>>().join(",")))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    rows.sort();
    rows
}
fn same_data(a: &Connection, b: &Connection) {
    for t in sync::TABLES.iter().chain(&["sale_lines"]) {
        assert_eq!(dump(a, t), dump(b, t), "{t}");
    }
}
fn last(c: &Connection) -> i64 {
    c.query_row("SELECT COALESCE(MAX(seq),0) FROM sync_log", [], |r| r.get(0)).unwrap()
}

#[test]
fn the_online_copy_follows_the_shop() {
    let dir = std::env::temp_dir().join(format!("pos-online-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let mut c = shop();
    users::save(&c, &users::User { id: 0, name: "Siti".into(), role: "admin".into(), perms: vec![] }, Some("rahasia-pin")).unwrap();
    sell(&mut c, 1, order("sale-0001", &[(1, 1, None)], 13_500, "QRIS", 13_500)).unwrap();
    assert_eq!(last(&c), 0, "nothing is logged while there is no online copy");
    sync::connect(&c, "https://a.example", "rahasia-kode").unwrap();
    let two = 27_000 + get(&c, 2).price;
    let sold = sell(&mut c, 1, order("sale-0002", &[(1, 2, None), (2, 1, None)], two, "QRIS", two)).unwrap();

    // Everything at once, without what has to stay in the shop.
    let file = dir.join("semua.db");
    let upto = sync::snapshot(&c, &file).unwrap();
    assert_eq!(upto, last(&c));
    let bytes = std::fs::read(&file).unwrap();
    for secret in ["rahasia-pin", "rahasia-kode"] {
        assert!(!bytes.windows(secret.len()).any(|w| w == secret.as_bytes()), "{secret}");
    }
    let mut far = db::setup(Connection::open_in_memory().unwrap()).unwrap();
    far.execute_batch("PRAGMA foreign_keys=OFF").unwrap();
    online::replace(&mut far, &file, "mark-1").unwrap();
    same_data(&c, &far);
    assert_eq!(far.query_row("SELECT SUM(cost) FROM products", [], |r| r.get::<_, i64>(0)).unwrap(), 0);

    // Then only changes: a sale, a void, two products trading barcodes, a purchase.
    let price = get(&c, 3).price;
    sell(&mut c, 1, order("sale-0003", &[(3, 1, None)], price, "Tunai", price)).unwrap();
    void(&mut c, 1, sold, "salah").unwrap();
    bought(&mut c, "beli-0001", 4, 10, 50_000, Some("2027-01-01"));
    let (a, b) = (get(&c, 1).barcode, get(&c, 2).barcode);
    c.execute_batch("UPDATE products SET barcode=NULL WHERE id=1").unwrap();
    c.execute("UPDATE products SET barcode=?1 WHERE id=2", [&a]).unwrap();
    c.execute("UPDATE products SET barcode=?1 WHERE id=1", [&b]).unwrap();
    let batch = sync::collect(&c, "mark-1", "mark-2", last(&c)).unwrap();
    let text = serde_json::to_string(&batch).unwrap();
    assert!(!text.contains("rahasia"), "secrets stay in the shop");
    let batch: sync::Batch = serde_json::from_str(&text).unwrap();
    assert!(online::apply(&mut far, &batch).unwrap());
    same_data(&c, &far);
    // The answer got lost and it is sent again, with a sale made in between.
    sell(&mut c, 1, order("sale-0004", &[(3, 1, None)], price, "Tunai", price)).unwrap();
    assert!(online::apply(&mut far, &batch).unwrap());
    assert!(online::apply(&mut far, &sync::collect(&c, "mark-2", "mark-3", last(&c)).unwrap()).unwrap());
    same_data(&c, &far);
    // Data with another past is refused, so that everything is sent again.
    assert!(!online::apply(&mut far, &sync::collect(&c, "mark-1", "mark-9", last(&c)).unwrap()).unwrap());
    // A table or column that is not part of a shop is refused and changes nothing.
    let evil = sync::Batch { version: db::LATEST, prev: "mark-3".into(), next: "x".into(), shop: serde_json::json!({}), tables: vec![sync::Table { name: "settings".into(), cols: vec![], rows: vec![] }] };
    assert!(online::apply(&mut far, &evil).is_err());
    same_data(&c, &far);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn the_code_only_travels_safely() {
    for (given, want) in [
        ("https://laporan.toko.com/", Some("https://laporan.toko.com")),
        (" laporan.toko.com ", Some("https://laporan.toko.com")),
        ("http://127.0.0.1:7879", Some("http://127.0.0.1:7879")),
        ("http://laporan.toko.com", None),
        ("http://localhost.evil.com", None),
        ("https://a@evil.com", None),
        ("https://a.com/x", None),
        ("", None),
    ] {
        assert_eq!(sync::clean_url(given).as_deref(), want, "{given}");
    }
    assert!(users::hash_password("12345678901").is_err() && users::hash_password("pendek").is_err() && users::hash_password("bumbu dapur ibu").is_ok());
}

#[test]
fn a_resent_sale_must_really_be_the_same() {
    let mut c = shop();
    let o = order("sale-0001", &[(1, 1, None)], 13_500, "Tunai", 20_000);
    let a = sell(&mut c, 1, o.clone()).unwrap();
    assert_eq!(sell(&mut c, 1, o).unwrap(), a);
    // Same total, but paid another way, with another note, or for other goods.
    assert!(sell(&mut c, 1, order("sale-0001", &[(1, 1, None)], 13_500, "QRIS", 13_500)).is_err());
    assert!(sell(&mut c, 1, order("sale-0001", &[(1, 1, None)], 13_500, "Tunai", 50_000)).is_err());
    assert!(sell(&mut c, 1, order("sale-0001", &[(2, 1, None)], 13_500, "Tunai", 20_000)).is_err());
}

#[test]
fn small_rules_that_went_wrong_before() {
    // 10% of 8.500 is shown as 900, and is still 10%.
    assert!(!extras::over_limit(8_500, 900, 10) && extras::over_limit(8_500, 1_000, 10) && extras::over_limit(8_500, 100, 0));
    // A purchase without a price does not make the goods look cheaper.
    let mut c = shop();
    c.execute_batch("UPDATE products SET cost=10000 WHERE id=1").unwrap();
    bought(&mut c, "beli-0001", 1, 500, 0, None);
    assert_eq!(get(&c, 1).cost, 10_000);
    // Only a lasting problem with the online copy asks for attention.
    let s = |e: &str| {
        let mut s = sync::Status::default();
        s.error = Some(e.into());
        s
    };
    assert!(sync::worry(&c, &s("server tidak terjangkau")).unwrap().is_none());
    assert!(sync::worry(&c, &s("kode sambungan ditolak")).unwrap().is_some());
}

#[test]
fn thrown_away_goods_can_come_back() {
    let mut c = shop();
    let before = stock(&c, 1);
    bought(&mut c, "beli-0001", 1, 10, 100_000, Some("2027-01-01"));
    let batch: i64 = c.query_row("SELECT id FROM batches WHERE expires='2027-01-01'", [], |r| r.get(0)).unwrap();
    let doc = stock::discard(&mut c, "buang-0001", batch).unwrap();
    assert_eq!(stock(&c, 1), before);
    stock::cancel(&mut c, doc).unwrap();
    assert_eq!((stock(&c, 1), get(&c, 1).expires.as_deref()), (before + 10, Some("2027-01-01")));
    batches_match(&c);
}

#[test]
fn a_wrong_check_digit_is_not_printed_as_ean() {
    let c = shop();
    let kind = |code: &str| {
        c.execute("UPDATE products SET barcode=?1 WHERE id=1", [code]).unwrap();
        let b = extras::labels(&c, &db::Shop::default(), &[extras::Label { id: 1, copies: 1 }], false).unwrap();
        b[b.windows(2).position(|w| w == [0x1d, b'k']).unwrap() + 2]
    };
    assert_eq!((kind("8990000000013"), kind("8990000000014")), (67, 73));
    assert_eq!(kind(&extras::own_barcode(7)), 67);
}

#[test]
fn receipts_fit_the_paper_in_every_design() {
    let mut s = db::Shop { address: "Jl. Pasar Lama 5, Bandung\nWA 0812-3456-7890".into(), footer: "Terima kasih\nBarang yang sudah dibeli bisa ditukar dalam dua hari dengan struk".into(), ..Default::default() };
    for paper in [58, 80] {
        for n in 0..64 {
            let on = |b: i32| n & (1 << b) != 0;
            s.printer.paper = paper;
            s.receipt = receipt::Design { auto: true, logo: on(0), big_name: on(1), compact: on(2), cashier: on(3), saved: on(4), code: on(5) };
            let (w, rows) = (s.printer.width(), receipt::example(&s));
            assert!(rows.iter().all(|r| r.t.chars().count() <= if r.big { w / 2 } else { w }), "{}", receipt::text(&rows));
            let t = receipt::text(&rows);
            assert_eq!((t.contains("Anda hemat Rp5.000"), t.contains("Siti"), t.contains("x2")), (on(4), on(3), on(2)), "{t}");
            assert!(t.contains("Rp94.500") && t.contains("WA 0812"), "{t}");
            assert_eq!((rows.iter().any(|r| r.code), rows[0].logo, rows.iter().any(|r| r.big)), (on(5), on(0), on(1)));
        }
    }
    s.name = "Toko Bumbu dan Bahan Kue Ibu Hajah Siti Aminah Bandung".into();
    s.receipt.big_name = true;
    assert!(!receipt::example(&s).iter().any(|r| r.big), "a long name stays small");
}

#[test]
fn a_scanned_receipt_finds_its_sale() {
    let mut c = shop();
    let a = sell(&mut c, 1, order("sale-0001", &[(1, 1, None)], 13_500, "Tunai", 13_500)).unwrap();
    let r = sale(&c, a, &db::Shop::default()).unwrap();
    let code = r["receipt"].as_array().unwrap().iter().find(|x| x["code"] == true).unwrap()["t"].as_str().unwrap().to_string();
    assert_eq!((code.len(), by_code(&c, &code).unwrap()), (13, a));
    for wrong in ["2901000000990", "8990000000013", "2901", "", "29é1000000012"] {
        assert!(by_code(&c, wrong).is_err(), "{wrong}");
    }
}

#[test]
fn logo_and_styles_become_escpos() {
    let logo = receipt::Logo { w: 16, h: 2, hex: "ff00a55a".into() };
    let rows = [receipt::Row { logo: true, ..Default::default() }, receipt::Row { t: "TOTAL".into(), bold: true, tall: true, ..Default::default() }];
    let b = printer::job(&Default::default(), &rows, Some(&logo), false);
    let has = |part: &[u8]| b.windows(part.len()).any(|w| w == part);
    assert!(has(&[0x1d, b'v', b'0', 0, 2, 0, 2, 0, 0xff, 0, 0xa5, 0x5a]));
    assert!(has(b"\x1bE\x01\x1d!\x01TOTAL\n\x1d!\x00\x1bE\x00"));
    assert!(!printer::job(&Default::default(), &rows, None, false).contains(&b'v'), "no logo saved");
    for (w, h, hex) in [(12, 2, "fffff0"), (16, 2, "ff00a5"), (16, 2, "zz00a55a"), (400, 1, "00"), (0, 0, "")] {
        assert!(receipt::Logo { w, h, hex: hex.into() }.bits().is_none());
    }
}

#[test]
fn printer_tells_what_is_wrong() {
    let say = |b: &[u8]| device::understand(b).map(|h| (h.level, h.text));
    assert_eq!(say(&[0x12, 0x12, 0x12]).unwrap().0, "ok");
    assert_eq!(say(&[0x11, 0x12, 0x12, 0x13, 0x12]).unwrap().0, "ok", "flow control in between");
    assert_eq!(say(&[0x1a, 0x32, 0x72]).unwrap().1, "Kertas habis");
    assert_eq!(say(&[0x1a, 0x16, 0x12]).unwrap().1, "Tutup printer terbuka");
    assert_eq!(say(&[0x12, 0x12, 0x1e]).unwrap(), ("warn", "Kertas hampir habis".into()));
    assert_eq!((say(&[]), say(b"OK\n")), (None, None));
    assert_eq!(device::windows_health(0, 0x400, 0).text, "Tidak tersambung");
    assert_eq!((device::windows_health(0, 0, 1).level, device::windows_health(0, 0, 5).level), ("ok", "warn"));

    // Over the network: one that answers, one that keeps silent, and one that is off.
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let mut cfg = printer::Config { kind: "lan".into(), target: l.local_addr().unwrap().to_string(), ..Default::default() };
    let there = std::thread::spawn(move || {
        use std::io::Write;
        let mut s = l.accept().unwrap().0;
        let mut b = [0u8; 9];
        s.read_exact(&mut b).unwrap();
        assert_eq!(b, [0x10, 4, 1, 0x10, 4, 2, 0x10, 4, 4]);
        s.write_all(&[0x1a, 0x32, 0x72]).unwrap();
        let mut quiet = l.accept().unwrap().0;
        quiet.read_exact(&mut b).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(900));
        let mut left = Vec::new();
        l.accept().unwrap().0.read_to_end(&mut left).unwrap();
        assert!(left.is_empty(), "nothing is sent when not asking");
    });
    assert_eq!(device::check(&cfg, true).0.text, "Kertas habis");
    let (h, spoke) = device::check(&cfg, true);
    assert_eq!((h.level, spoke), ("ok", false));
    assert_eq!(device::check(&cfg, false).0.level, "ok");
    there.join().unwrap();
    assert_eq!(device::check(&cfg, true).0.level, "bad");
    cfg.target.clear();
    assert_eq!(device::check(&cfg, true).0.level, "bad");
    assert_eq!(device::check(&Default::default(), true).0.level, "off");
}

#[cfg(target_os = "linux")]
#[test]
fn the_search_finds_printers_beside_this_computer() {
    let _printer = std::net::TcpListener::bind("127.0.77.50:9100").unwrap();
    let start = std::time::Instant::now();
    assert_eq!(device::beside([127, 0, 77, 1]), ["127.0.77.50"]);
    assert!(start.elapsed().as_secs() < 5);
}

#[test]
fn a_copy_says_so_once() {
    let s = db::Shop::default();
    let mut rows = receipt::example(&s);
    let n = rows.len();
    receipt::copy(&s, &mut rows);
    assert_eq!((rows.len(), receipt::text(&rows).matches("SALINAN").count()), (n + 1, 1));
    assert!(rows.iter().all(|r| r.t.chars().count() <= 32));
}

#[test]
fn prices_change_together_or_not_at_all() {
    let mut c = shop();
    let all = crate::sell::products(&c).unwrap();
    let (a, b) = (all.iter().find(|p| !p.tiers.is_empty()).unwrap().clone(), all.iter().find(|p| p.kind == "curah").unwrap().clone());
    let new = |p: &Product, was: i64, price: i64| crate::sell::NewPrice { id: p.id, was, was_tiers: p.tiers.clone(), price, tiers: p.tiers.iter().map(|t| crate::sell::Tier { min: t.min, price: t.price + 500 }).collect() };
    // The second one is out of date, so the first stays as it was too.
    assert_eq!(crate::sell::reprice(&mut c, vec![new(&a, a.price, a.price + 500), new(&b, b.price - 1, 9000)]).unwrap_err().0, 409);
    assert!(crate::sell::reprice(&mut c, vec![new(&a, a.price, a.price + 500), new(&b, b.price, 0)]).unwrap_err().1.starts_with(&b.name));
    assert_eq!(get(&c, a.id).price, a.price);
    assert!(crate::sell::old_labels(&c).unwrap().is_empty());

    assert_eq!(crate::sell::reprice(&mut c, vec![new(&a, a.price, a.price + 500), new(&b, b.price, 9000)]).unwrap(), 2);
    let now = get(&c, a.id);
    assert_eq!((now.price, now.tiers[0].price, now.stock), (a.price + 500, a.tiers[0].price + 500, a.stock));
    let mut old = crate::sell::old_labels(&c).unwrap();
    old.sort();
    assert_eq!(old, { let mut x = vec![a.id, b.id]; x.sort(); x });
    crate::sell::labelled(&mut c, &[a.id]).unwrap();
    assert_eq!(crate::sell::old_labels(&c).unwrap(), [b.id]);
}
