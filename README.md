# pos-rust

Point of sale for a bumbu and bahan kue shop. One Rust program serves the screen and, later, talks to the printer and cash drawer.

**Stage 1 (now):** a clickable sell screen with sample products. Nothing is saved to a database, printed, or charged yet.

## Run

    cd web && npm install && npm run build && cd ..
    cargo run --release

Open http://127.0.0.1:7878. Set `POS_ADDR` to use another address. The web build must exist before Rust compiles, because it is embedded in the program.

While working on the screen, keep the server running and use `cd web && npm run dev`.

## Test

    cargo test
    cd web && npm test

## Keys

| Key | Does |
| --- | --- |
| type or scan | search, or add by barcode |
| `3*` before a name or scan | add three |
| ↑ ↓ Enter | choose a search result |
| F2 / F4 / F8 / F9 | search / hold cart / held carts / pay |
| Esc | close or clear |

## Layout

- `src/main.rs`: server
- `data/products.json`: sample products
- `web/src/pos.ts`: prices, weights, search, receipt text (no UI, tested)
- `web/src/scanner.ts`: tells a barcode scan from typing
- `web/src/App.tsx`: the screen
