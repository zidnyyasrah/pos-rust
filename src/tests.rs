use crate::{db, import, printer, sell::*, stock};
use rusqlite::Connection;
use std::io::Read;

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
fn order(key: &str, lines: &[(i64, i64, Option<i64>)], total: i64, method: &str, paid: i64) -> SaleIn {
    SaleIn { key: key.into(), total, method: method.into(), paid, lines: lines.iter().map(|&(id, qty, total)| LineIn { id, qty, total }).collect() }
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
    let text = r["receipt"].as_str().unwrap();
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
    printer::send(&cfg, &printer::job(&cfg, "Dus 20×20\nTOTAL", true)).unwrap();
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
    drop(c);
    for _ in 0..2 {
        let c = db::open(&file).unwrap();
        assert_eq!((get(&c, 1).stock, get(&c, 1).grams, get(&c, 2).stock), (7, 500, -20));
        batches_match(&c);
    }
    assert!(dir.join("backup/sebelum-versi-2.db").exists());
    std::fs::remove_dir_all(dir).unwrap();
}
