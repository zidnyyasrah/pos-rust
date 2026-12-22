use crate::{db, import, printer, sell::*};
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
