# pos-rust

Point of sale for a bumbu and bahan kue shop. One Rust program holds the database, serves the screen, and talks to the printer and cash drawer. It works without internet.

**Done (stages 2 to 4):** users and roles, discounts, recipe bundles, labels, dashboard, sales reports and analysis, selling, cash/QRIS/transfer, held carts, receipts and drawer, cashier shifts, sale history and voids, products with photos, Excel/CSV import, daily backups with restore, purchases with average cost, repacking, expiry dates, stock counts, low-stock list.
**Not yet:** live scale and barcodes printed by a scale, registers 2 and 3, dynamic QRIS.

## Run

    cd web && npm install && npm run build && cd ..
    cargo run --release

Open http://127.0.0.1:7878. The web build must exist before Rust compiles, because it is embedded in the program.

- `POS_ADDR`: another address. `POS_DATA`: another data folder. `POS_NO_BROWSER`: do not open a browser on Windows.
- Data lives in `%LOCALAPPDATA%\KasirPOS` on Windows and `~/.local/share/kasir-pos` on Linux: `pos.db`, `backup/`, `pos.log`.
- To restore a backup, an admin opens Pengaturan > Pulihkan dari cadangan. The current data is saved first as `backup/sebelum-pulih-….db`. On a new PC, set the second backup folder to the USB stick first. A failed backup shows a dot on Pengaturan and is tried again every half hour.
- The drawer also opens for cash in or out, counting, and cash refunds. Openings without a sale are written to `pos.log` with the person's name.

## Windows

Needs no installer: copy `pos.exe` to the cashier PC and open it. It starts full-screen in Edge or Chrome. "Jalankan saat Windows menyala" is in Pengaturan. Build it on Windows with `cargo build --release`, or from Linux:

    rustup target add x86_64-pc-windows-gnu
    pip install ziglang cargo-zigbuild
    cargo zigbuild --release --target x86_64-pc-windows-gnu

## Test

    cargo test
    cd web && npm test

## Users

Everyone signs in with a name and PIN. An admin can do everything and manages people in Pengaturan > Pengguna. Other roles (supervisor, kasir, gudang) are only starting sets of checkboxes: sell, void, discount, goods, stock, report, settings. The server checks each right again on every request.

Someone without the right to void or give a large discount can ask a person who has it to enter their PIN, which allows that one action. People with more than the sell right are signed out after 10 idle minutes. A database from before version 3 turns its owner PIN into an admin named "Pemilik".

## Keys on the sell screen

| Key | Does |
| --- | --- |
| type or scan | search, or add by barcode |
| `3*` before a name or scan | add three |
| ↑ ↓ Enter | choose a search result |
| F1 | list of all keys |
| F2 / F4 / F6 / F8 / F9 | search / hold cart / discount / held carts / pay |
| + / − / Delete | change or remove the last item while the search box is empty |
| F9 / F8 while paying | exact cash / QRIS |
| Esc | close or clear |

## Layout

- `src/main.rs`: web server and who may call what. `src/users.rs`: people, rights, PINs, sessions, approvals. `src/sell.rs`: products, sales, shifts, receipt text
- `src/db.rs`: schema, settings, backups. `src/import.rs`: Excel and CSV. `src/printer.rs`: ESC/POS. `src/desktop.rs`: Windows bits
- `web/src/pos.ts`: prices and search. `web/src/Sell.tsx` and friends: one file per page
- `src/stock.rs`: purchases, repacking, counts, batches and expiry
- `src/insight.rs`: dashboard and analysis. Reports use their own read-only connection, so they never hold up a sale
- `src/extras.rs`: reports, recipe bundles, own barcodes, labels on the receipt printer

Prices are worked out in both `pos.ts` and `sell.rs`; the server refuses a sale when they differ, so change them together. `stock.rs` keeps an average cost per product, but no screen shows it.

Database upgrades run by themselves when a newer program opens an older file. A copy is saved first as `backup/sebelum-versi-N.db`. An older program must not open an upgraded file.
