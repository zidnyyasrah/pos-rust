# pos-rust

Point of sale for a bumbu and bahan kue shop. One Rust program holds the database, serves the screen, and talks to the printer and cash drawer. It works without internet.

**Done (stages 2 to 4):** users and roles, discounts, recipe bundles, labels, dashboard, sales reports and analysis, selling, cash/QRIS/transfer, held carts, receipts and drawer, cashier shifts, sale history and voids, products with photos, Excel/CSV import, daily backups with restore, view-only online copy, purchases with average cost, repacking, expiry dates, stock counts, low-stock list.
**Not yet:** live scale and barcodes printed by a scale, registers 2 and 3, dynamic QRIS, editing from the online side.

## Run

    cd web && npm install && npm run build && cd ..
    cargo run --release

Open http://127.0.0.1:7878. The web build must exist before Rust compiles, because it is embedded in the program.

- `POS_ADDR`: another address. `POS_DATA`: another data folder. `POS_NO_BROWSER`: do not open a browser on Windows.
- Data lives in `%LOCALAPPDATA%\KasirPOS` on Windows and `~/.local/share/kasir-pos` on Linux: `pos.db`, `backup/`, `pos.log`.
- To restore a backup, an admin opens Pengaturan > Pulihkan dari cadangan. The current data is saved first as `backup/sebelum-pulih-….db`. On a new PC, set the second backup folder to the USB stick first. A backup is made each day, when the till closes, and again after every two hours of selling. A failed backup shows a dot on Pengaturan and is tried again every half hour.
- The drawer also opens for cash in or out, counting, and cash refunds. Openings without a sale are written to `pos.log` with the person's name.

## Windows

Needs no installer: copy `pos.exe` to the cashier PC and open it. It starts full-screen in Edge or Chrome. "Jalankan saat Windows menyala" is in Pengaturan. Build it on Windows with `cargo build --release`, or from Linux:

    rustup target add x86_64-pc-windows-gnu
    pip install ziglang cargo-zigbuild
    cargo zigbuild --release --target x86_64-pc-windows-gnu

## Devices and receipts

Pengaturan > Perangkat shows the receipt printer, cash drawer, scanner and computer, each with a test. The program looks at the printer every 15 seconds and shows a warning on every page when something is wrong.

- **Network, serial and Linux USB printers** are asked for paper, cover and errors with the ESC/POS status command (`DLE EOT`). One that never answers is only checked for being connected.
- **Printers installed in Windows** show what Windows reports. Many receipt printer drivers report being unplugged but not being out of paper.
- **Drawers** cannot report anything; the test asks whether it opened and tries the other pin.
- **Scanners** are keyboards to the computer, so they are only seen when used. The test names common faults: no Enter, wrong keyboard layout, missing digits.
- "Cari di jaringan" tries port 9100 on the addresses next to this computer, only when pressed and only on private networks.

Pengaturan > Struk changes the receipt: address, footer, logo (black and white, at most 320 dots wide), and what is shown. The preview comes from the same code that prints. The barcode on a receipt is `29`, two digits for the register, eight for the sale number and a check digit; scanning it opens the sale in Riwayat. The logo is not sent to the online copy. A second print of the same sale says SALINAN; after a restart every print of an older sale does. Receipts that failed are offered again once the printer works, until the program is closed.

## Online reports

The same program can run on a server and show a view-only copy: reports, history, stock and closed shifts. The shop's database stays the real one. Changes are queued in the same transaction as the sale and sent every few seconds; without internet they wait. PINs, cost prices and photos are never sent, so this copy does not replace a backup.

On a Linux server, behind a proxy that does HTTPS:

    POS_DATA=/var/lib/kasir-online ./pos online        # listens on 127.0.0.1:7879
    POS_DATA=/var/lib/kasir-online ./pos online kode   # prints the connection code

`/etc/systemd/system/kasir-online.service`:

    [Service]
    ExecStart=/opt/kasir/pos online
    Environment=POS_DATA=/var/lib/kasir-online
    StateDirectory=kasir-online
    DynamicUser=yes
    Restart=always
    [Install]
    WantedBy=multi-user.target

With `DynamicUser`, print the code with `sudo POS_DATA=/var/lib/kasir-online /opt/kasir/pos online kode` after the service has started once. Caddyfile:

    laporan.example.com {
        encode gzip
        reverse_proxy 127.0.0.1:7879
    }

Then in the shop: Pengaturan > Online, fill in the address, the code and a password for signing in. Forgot the password? Set a new one there. Update the server program first, then the shop's. Anyone with the code can overwrite the online copy, so keep it private. After a restore the whole copy is sent again; on a new PC, connect again.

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
| F7 | print the last receipt |
| + / − / Delete | change or remove the last item while the search box is empty |
| F9 / F8 while paying | exact cash / QRIS |
| Esc | close or clear |

## Layout

- `src/main.rs`: web server and who may call what. `src/users.rs`: people, rights, PINs, sessions, approvals. `src/sell.rs`: products, sales, shifts, receipt text
- `src/db.rs`: schema, settings, backups. `src/import.rs`: Excel and CSV. `src/printer.rs`: ESC/POS. `src/desktop.rs`: Windows bits
- `web/src/pos.ts`: prices and search. `web/src/Sell.tsx` and friends: one file per page
- `src/stock.rs`: purchases, repacking, counts, batches and expiry
- `src/insight.rs`: dashboard and analysis. Reports use their own read-only connection, so they never hold up a sale
- `src/sync.rs`: sends changes to the online copy. `src/online.rs`: the server that receives and shows it. `web/src/Online.tsx`: its screens
- `src/extras.rs`: reports, recipe bundles, own barcodes, labels on the receipt printer

Prices are worked out in both `pos.ts` and `sell.rs`; the server refuses a sale when they differ, so change them together. `stock.rs` keeps an average cost per product, but no screen shows it.

Database upgrades run by themselves when a newer program opens an older file. A copy is saved first as `backup/sebelum-versi-N.db`. An older program must not open an upgraded file.
