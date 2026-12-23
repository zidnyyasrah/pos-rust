# pos-rust

Point of sale for a shop that sells bumbu and bahan kue: packed goods by the piece and loose goods by weight. It is one program written in Rust that holds the database, serves the screens, and talks to the receipt printer and cash drawer. It works without internet. The screens are in Indonesian.

**Contents:** [What it does](#what-it-does) · [Install on the cashier PC](#install-on-the-cashier-pc) · [First day](#first-day) · [A normal day](#a-normal-day) · [Keyboard](#keyboard) · [People and rights](#people-and-rights) · [Goods and import](#goods-and-import) · [Stock](#stock) · [Devices](#devices) · [Receipts](#receipts) · [Backups](#backups-and-moving-to-another-pc) · [Online reports](#online-reports) · [When something goes wrong](#when-something-goes-wrong) · [Development](#development)

## What it does

| Page | For |
| --- | --- |
| **Jual** | Selling: search, scan, loose goods by rupiah or by weight, wholesale prices, recipe bundles, discounts, held carts; cash, QRIS and transfer |
| **Riwayat** | Past sales: find by number or by scanning a receipt, print again, buy again, cancel |
| **Kas** | Open and close the till, cash in and out, counting the drawer, earlier closings |
| **Barang** | Products with photos, prices and wholesale prices; Excel/CSV import; recipe bundles; barcode labels |
| **Stok** | Expiry dates and low stock, purchases, repacking sacks into small packs, stock counts |
| **Laporan** | Dashboard, sales reports with CSV download, analysis (busy hours, bought together, not selling) |
| **Admin** | For admins only: today, what needs attention, gross profit and margins, money in stock, cashiers, cancelled sales, discounts, drawer differences and cash out |
| **Pengaturan** | Shop, devices, receipt design, people, online copy |

**Not there yet:** registers 2 and 3, a scale that sends the weight by itself, barcodes printed by a scale, QRIS that confirms itself, editing from the online copy.

**Not tried on a real shop PC yet:** `pos.exe` has only run in Wine, a Windows stand-in, where the WebView2 window could not be tested with the real engine. The printer, drawer and scanner code has only been tested with a simulated printer. Open the program and run the three tests under [Devices](#devices) before relying on it.

QRIS and transfer payments are only recorded. The cashier has to check that the money arrived.

## Install on the cashier PC

There is no installer. You need 64-bit Windows 10 or 11.

1. Copy `pos.exe` to a folder that stays in place, such as `C:\Kasir`.
2. Open it. Windows may say "Windows protected your PC" because the file is not signed: choose **More info**, then **Run anyway**.
3. Setting up the shop puts a **Kasir** icon on the desktop. It can be switched off and on in Pengaturan > Toko. After moving `pos.exe`, switch it off and on again.
4. Turn on **Pengaturan > Toko > Jalankan saat Windows menyala**.

The program has its own window. `F11` makes it full-screen and back, and it remembers that. Opening the program a second time brings the same window forward.

**Closing** the window, with ×, `Alt+F4`, or **Tutup program** under your name, ends the program. A receipt that is printing is finished first, and new sales are put in the backup. The unpaid cart is kept. While it is closed, nothing is sent to the online copy.

**The window uses WebView2**, the Edge engine that is part of Windows 11 and most Windows 10 PCs. When it is missing or does not start, the screens open in Edge or Chrome instead, and the reason is in `pos.log`. Then closing the browser does not end the program: use **Tutup program**. To install WebView2, search for "WebView2 Runtime" on microsoft.com. To always use the browser, start `pos.exe browser`.

**Updating:** close the program, replace the file, and open it. The database is upgraded by itself after a copy is saved. Never open the data with an older program afterwards.

Only this PC can reach the program (`127.0.0.1:7878`).

## First day

1. Fill in the shop name, your name and a PIN of 4 to 8 digits. This becomes the first admin. **Write the PIN down**: only another admin can set a new one. The 69 sample products are optional.
2. **Pengaturan > Perangkat**: choose the printer and run the three tests.
3. **Pengaturan > Struk**: address, footer, logo.
4. **Pengaturan > Toko**: set a second backup folder on a USB stick.
5. Remove the sample products in **Pengaturan > Toko** and import your own in **Barang** ([columns](#goods-and-import)).
6. **Pengaturan > Pengguna**: give everyone their own name and PIN.
7. **Stok > Hitung stok**: count what is on the shelves.

## A normal day

1. **Open:** choose your name, type the PIN, enter the cash that is in the drawer.
2. **Sell:** scan or type a name, `F9` to pay, type the cash, `Enter`. The drawer opens and the receipt prints.
3. **Someone forgot something:** `F4` holds the cart, `F8` brings it back.
4. **Cash taken for errands:** Kas > Kas keluar, with a note.
5. **Close:** Kas > Tutup kasir, count the drawer (by note if you like). The expected amount is only shown afterwards, so the count is honest.

An unpaid cart survives a power cut or a restart. A paid sale is on disk before the receipt prints, so a printer problem never loses a sale.

## Keyboard

Everything can be done without a mouse. **`F1` shows the keys for the page you are on**, and buttons with a shortcut show it. The function keys keep one meaning where possible: `F2` search, `F3` new, `F7` print, `F9` the big green button.

### Everywhere

| Key | Does |
| --- | --- |
| `F1` | List of keys |
| `Alt+1` … `Alt+8` | Go to a page, counted from the left. People who see fewer pages have fewer numbers |
| `Alt+←` `Alt+→` | Previous or next tab |
| `Alt+0` | Your account: change person, change PIN, close the program (`F4`) |
| `Ctrl++` `Ctrl+−` `Ctrl+0` | Text larger, smaller, normal |
| `F11` | Full-screen and back, in the program's own window |
| `Alt+F4` | Close the program |
| `F2` | Go to the search box. On list pages you can also just start typing |
| `↑` `↓`, then `Enter` | Choose a row and open it |
| `Tab` / `Shift+Tab` | Next or previous field or button |
| `←` `→` | Move between buttons in one row |
| `F9` | The big green button: save, pay, close |
| `Esc` | Close the dialog, or empty the search |
| `Ctrl+Delete` | Remove the line the cursor is in. In a dialog without lines: delete or cancel, asked twice or with a reason |
| `Ctrl+Z` | Undo, while the message offering it is on screen |
| `Ctrl+Enter` | Press the button inside a message |

### Selling (Jual)

| Key | Does |
| --- | --- |
| type or scan | Search, or add by barcode |
| `3*`, then a name or scan | Add three |
| `↓`, then the arrows and `Enter` | Walk through the products on screen and add one |
| `PageUp` `PageDown` | Previous or next category |
| `Ctrl+↑` `Ctrl+↓` | Choose a line in the cart (otherwise it is the last one touched) |
| `+` `−` | Change the amount of that line, while the search box is empty |
| `F3` | Type the amount or weight of that line |
| `Delete` | Remove that line, while the search box is empty |
| `Ctrl+Delete` | Empty the cart; `Ctrl+Z` brings it back |
| `F4` / `F8` | Hold the cart / show held carts |
| `F6` | Discount |
| `F7` | Print the receipt of the last sale |
| `F9` | Pay |

### Paying

| Key | Does |
| --- | --- |
| digits | Cash received |
| `↑` `↓` | Go through the suggested amounts |
| `F9` | Exact cash |
| `F8` / `F7` | QRIS / transfer |
| `Enter` | Finish. On the next screen, `Enter`, typing or scanning starts the next sale |

In the loose goods dialog `F8` switches between rupiah and weight. In the discount dialog `F8` switches between rupiah and percent, and `F6` chooses the product.

### Other pages

| Page | Keys |
| --- | --- |
| Riwayat | `F3` / `F4` day before / after, `F6` payment method. In a sale: `F7` print, `F9` buy again, `Ctrl+Delete` cancel |
| Kas | `F3` cash in, `F4` cash out, `F9` close or open the till. While closing: `F6` count by note |
| Barang | `F3` new, `F4` import, `F6` category, `F8` change prices. While changing prices: `Enter` next product, `F4` all at once, `F7` undo all, `F9` save, `F8` leave. In a product: `F4` wholesale price, `F8` save and add another, `F9` save |
| Barang > Paket resep | `F3` new, `F8` delete (in the dialog), `F9` save |
| Barang > Cetak label | `F7` all goods whose price changed, `F4` all goods without a barcode, `F6` paper, `F8` make barcodes, `F9` print |
| Stok | `Enter` goes to the next field, `↑` `↓` to the same field on another line, `F9` saves. In Perlu dicek `Space` ticks a product to buy and `F4` ticks all. In Barang masuk `F4` fills in the whole shopping list. `F6` copies the low-stock list, or chooses the category while counting. `F4` picks another sack while repacking |
| Laporan | `PageDown` scrolls. `Tab` to a chart, then the arrows read each bar. In Penjualan: `F8` changes the ranking, `F4` downloads the CSV |
| Admin | `F8` changes the chart between sales and profit, `F6` opens the cost prices, `F4` downloads the CSV |
| Pengaturan > Perangkat | `F3` search the network, `F4` test scanner, `F6` check now, `F7` test print, `F8` test drawer |
| Pengaturan | `F9` saves. In Toko `F4` makes a backup, in Struk `F7` prints a test, in Pengguna `F3` adds a person |

## People and rights

Everyone signs in with a name and PIN. An **admin** can do everything and is the only one who manages people, restores backups and connects the online copy. The other roles are starting sets of checkboxes, and each person can be changed:

| Right | Allows | Supervisor | Kasir | Gudang |
| --- | --- | :-: | :-: | :-: |
| sell | Selling, till, today's sales | ✓ | ✓ | |
| void | Cancelling a sale | ✓ | | |
| discount | Discounts above the limit | ✓ | | |
| goods | Products, prices, bundles, labels | ✓ | | |
| stock | Purchases, repacking, counting | ✓ | | ✓ |
| report | Reports, and sales of every date | | | |
| settings | Shop, devices, receipt, backups | | | |

- Someone without the right to cancel a sale or give a large discount can ask a person who has it to type their PIN. That allows one action. The discount that needs no approval is set in Pengaturan > Toko and starts at 0%.
- People with more than the sell right are signed out after 10 idle minutes.
- After several wrong PINs there is a waiting time.
- The server checks every right again on each request; hiding a button is not the protection.

## Goods and import

A product is sold **per buah** (whole pieces) or **curah** (by weight, priced per kg). The wholesale price starts at an amount you choose.

Import `.xlsx`, `.xls` or `.csv` in Barang > Impor. You see every row before anything is saved. A template can be downloaded there. Columns are found by their title, in any order:

| Column | Also read as | |
| --- | --- | --- |
| Nama | Nama Barang, Produk, Item | required |
| Harga | Harga Jual, Harga Satuan | required |
| Barcode | Kode, Kode Barang, SKU, PLU | keep the file as `.xlsx`, or Excel shortens long codes |
| Kategori | Kelompok, Golongan | |
| Satuan | Unit | `kg` makes it curah |
| Curah | Tipe, Jenis Jual | `ya` makes it curah |
| Stok | Sisa, Jumlah, Qty | in kg for curah |
| Stok Minimum | Min Stok | |
| Min Grosir, Harga Grosir | Grosir | both are needed |

**Changing prices.** Barang > Ubah harga (`F8`) opens every price in the list for typing, wholesale prices too. A scan jumps to that product. **Ubah sekaligus** raises or lowers everything the list shows, by percent or rupiah, rounded up to Rp100, Rp500 or Rp1.000. So choose a category or search first. Changed prices turn yellow with the old price beside them, and nothing changes in the shop until **Simpan harga**. All prices are saved together. If someone else changed one of them meanwhile, none are saved and the program says which one.

After saving, the message offers to print the labels. Cetak label also keeps a list of goods whose price changed in the last 30 days and whose label was not printed since. For label printers and A4 sheets, answer **Sudah** once the labels came out: the browser cannot tell the program.

Photos, logos and Excel files can be chosen with the button or dragged onto it.

**Labels** print on 40 × 30 mm or 50 × 30 mm label printers, A4 sticker sheets of 24, or the receipt printer. Goods without a barcode can be given one.

## Stock

- **Barang masuk:** boxes × contents, total price and expiry date. Scanning the same box again adds one. The page offers the shopping list, the last purchase of each supplier, and per product the amount and price of last time. A repeated purchase fills in the amounts but not the prices, so check both.
- **Kemas ulang:** open a sack, enter the packs that came out. The rest is recorded as loss. Packs need a net weight (Isi bersih) in Barang.
- **Hitung stok:** only fill in what was counted. Selling can go on: sales made between counting and saving are taken into account.
- **Perlu dicek:** goods close to their date, and goods below their minimum or not enough for a week of sales. Tick what you are going to buy; it waits in Barang masuk, on this computer, until it arrives. A sale uses up stock without a date first, then the earliest dates.
- Purchases, repacking and discarded goods can be cancelled from the list on the same page.

## Profit

**Admin** shows gross profit: sales after discounts, minus what the goods cost. Wages, rent and cash out are not taken off. Barang masuk keeps the average cost by itself. For goods that were already in the shop, type it in Admin > Isi modal barang (`F6`), or import a Modal column. Sales made before a cost was known are worked out with the cost of now. Sales of goods without any cost are left out of the profit, and the page says how much of the sales it covers.

## Text size

Pengaturan > Toko > Layar has **Normal**, **Besar** and **Sangat besar**. Everyone can also change it under their name at the top right, or with `Ctrl++`. Each computer remembers its own size. Receipts and labels keep theirs.

## Devices

Pengaturan > Perangkat shows the printer, drawer, scanner and computer. The program looks at the printer every 15 seconds and warns on every page when something is wrong.

| Device | How it connects | What can be seen |
| --- | --- | --- |
| Receipt printer (ESC/POS, 58 or 80 mm) | Installed in Windows, network (port 9100), serial/COM, or USB on Linux | Network, serial and Linux USB: paper, cover and errors, if the printer answers `DLE EOT`; otherwise only whether it is connected. Installed in Windows: what the driver reports, often not "out of paper" |
| Cash drawer | Cable into the printer | Nothing; the test asks whether it opened and tries the other pin |
| Barcode scanner | USB, works as a keyboard | Only when used. The test names common faults: no Enter, wrong keyboard layout, missing digits |

- **Cari di jaringan** tries port 9100 on the addresses next to this computer, only when pressed and only on private networks.
- Without a printer everything still works, and the receipt is shown on screen.
- The drawer also opens for cash in or out, counting and cash refunds. Openings without a sale are written to `pos.log` with the person's name.

## Receipts

Pengaturan > Struk changes the address, footer, logo (black and white, at most 320 dots wide) and what is shown. The preview comes from the same code that prints.

- **Automatic printing** can be switched off. The drawer still opens, and `F7` prints when a buyer asks.
- **The printer was down:** the receipts that failed are offered again once it works, until the program is closed. After that, print them from Riwayat.
- **SALINAN** marks a second print of the same sale. After a restart, every print of an older sale is marked.
- The barcode is `29`, two digits for the register, eight for the sale number and a check digit. Scanning it opens the sale in Riwayat.

## Backups and moving to another PC

| | Windows | Linux |
| --- | --- | --- |
| Data folder | `%LOCALAPPDATA%\KasirPOS` | `~/.local/share/kasir-pos` |

It holds `pos.db` (everything), `backup/`, `pos.log`, and on Windows `webview/`, the window's own files. Held carts and half-filled forms are kept in `webview/`, so they are not in the backup.

- One backup file per day, updated when the till closes, when the program closes, and after every two hours of selling. The last 30 are kept, in the second folder too. A failed backup shows a dot on Pengaturan and is tried again every half hour.
- **Set the second folder** (Pengaturan > Toko) to a USB stick or a synced folder. Without it, backups are on the same disk as the data and are lost with it.
- **Restore:** Pengaturan > Toko > Pulihkan dari cadangan, admin only. The current data is saved first as `backup/sebelum-pulih-….db`.
- **New PC:** install, make an admin, set the second backup folder to the USB stick, restore. Then choose the printer and connect the online copy again.

Backups are not encrypted. Keep the USB stick somewhere safe.

## Online reports

The same program can run on a server and show a view-only copy: reports, history, stock and closed shifts. The shop's database stays the real one. Changes are queued in the same transaction as the sale and sent every few seconds; without internet they wait. PINs, cost prices, photos and the logo are never sent, so this copy does not replace a backup.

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

Then in the shop: Pengaturan > Online, fill in the address, the code and a password of at least 10 characters that is not only digits. Forgot the password? Set a new one there. Update the server program first, then the shop's. Anyone with the code can overwrite the online copy, so keep it private. After a restore the whole copy is sent again.

## When something goes wrong

| Problem | Try |
| --- | --- |
| The screen is gone | Open the Kasir icon again |
| The window stays white, or opens in a browser | WebView2 has a problem: read `pos.log`. Close the program, delete the `webview` folder in the data folder (this also removes held carts) and open it again |
| Function keys change volume or brightness | It is a laptop setting: press `Fn+Esc`, or hold `Fn` |
| Nothing prints | Pengaturan > Perangkat > Tes cetak; it says what it found. Sales go on without the printer |
| Drawer stays shut | Tes laci tries the other pin. The cable goes into the printer, not the PC |
| Scanner types strange signs, or nothing happens | Tes scanner explains the cause. Usually the keyboard layout must be English (US), or the scanner must send Enter |
| Labels scan badly | Print at 100%, without "fit to page" |
| The program does not start | Read the last lines of `pos.log`. Another program may be using port 7878 |
| A cashier forgot their PIN | An admin sets a new one in Pengaturan > Pengguna |

## Development

Needs Rust 1.89 or newer and Node 22.

    cd web && npm install && npm run build && cd ..
    cargo run --release

Open http://127.0.0.1:7878. Build the web part **before** Rust: it is embedded in the program. While working on the screens, run the program and `npm run dev` in `web/`; `/api` is passed on to port 7878.

| Variable | Does |
| --- | --- |
| `POS_ADDR` | Listen on another address. Use another port to run a test copy beside the real one |
| `POS_DATA` | Use another data folder. **Always set this for a test copy** |
| `POS_NO_BROWSER` | Only serve: no window and no browser (Windows) |

**Windows program:** `cargo build --release` on Windows, or from Linux:

    rustup target add x86_64-pc-windows-gnu
    pip install ziglang cargo-zigbuild
    cargo zigbuild --release --target x86_64-pc-windows-gnu

**Tests:**

    cargo test
    cd web && npm test

### How it is built

Rust with axum and SQLite (WAL); SolidJS and TypeScript for the screens. Money is whole rupiah and weight is whole grams, so nothing is rounded twice.

| File | Holds |
| --- | --- |
| `src/main.rs` | Web server, and who may call what |
| `src/db.rs` | Schema, settings, backups |
| `src/users.rs` | People, rights, PINs, sessions, approvals |
| `src/sell.rs` | Products, sales, shifts |
| `src/stock.rs` | Purchases, repacking, counts, batches and expiry |
| `src/extras.rs` | Reports, bundles, own barcodes, labels on the receipt printer |
| `src/insight.rs` | Dashboard and analysis |
| `src/import.rs` | Excel and CSV |
| `src/receipt.rs`, `src/printer.rs` | What is on a receipt; ESC/POS and sending it |
| `src/device.rs` | Device status and network search |
| `src/sync.rs`, `src/online.rs` | Sending changes; the server that receives and shows them |
| `src/desktop.rs` | Folders, log, start with Windows |
| `src/window.rs` | The Windows window (WebView2) and the desktop icon |
| `build.rs`, `assets/` | Icon, version and manifest of `pos.exe`; `WebView2Loader.dll` is Microsoft's, from the `webview2-com-sys` crate |
| `web/src/pos.ts` | Prices and search |
| `web/src/keys.ts`, `Help.tsx` | The keyboard, and the `F1` page |
| `web/src/scanner.ts` | Telling a scan from typing |
| `web/src/*.tsx` | One file per page |

Rules to keep:

- Prices are worked out in both `pos.ts` and `sell.rs`. The server refuses a sale when they differ, so **change them together**.
- A sale, purchase or count carries a key. Sending it twice records it once.
- Reports use their own read-only connection, so they never hold up a sale.
- To give a button a shortcut, add `data-k="F3"`. The hint on the button and the line in `F1` follow by themselves. A key may be used once per page or dialog. The sell page handles its own keys in `Sell.tsx`; add those to the list in `Help.tsx` and to the tables above.
- After raising the version of `webview2-com`, copy `x64/WebView2Loader.dll` from `webview2-com-sys` to `assets/`.
- `stock.rs` keeps an average cost per product. Only the Admin page shows cost and profit; `/api/admin` and `/api/costs` are for admins, and the online copy never gets them.
- For a schema change, raise `LATEST` in `db.rs` and add the step. Old files upgrade by themselves, after a copy is saved as `backup/sebelum-versi-N.db`.
