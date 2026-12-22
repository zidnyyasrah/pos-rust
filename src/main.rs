//! Shop server: serves the sell screen and the product list from one program.
use axum::{
    Router,
    http::{StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::get,
};
use rust_embed::RustEmbed;

/// The built web UI. Run `npm run build` in `web/` before compiling.
#[derive(RustEmbed)]
#[folder = "web/dist"]
struct Ui;

/// Sample catalogue for stage 1; stage 2 replaces it with SQLite.
const PRODUCTS: &str = include_str!("../data/products.json");

async fn products() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "application/json")], PRODUCTS)
}

async fn ui(uri: Uri) -> Response {
    let path = match uri.path().trim_start_matches('/') {
        "" => "index.html",
        p => p,
    };
    let Some(file) = Ui::get(path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // Vite puts a content hash in asset names, so those can be cached forever.
    let cache = if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    (
        [
            (header::CONTENT_TYPE, file.metadata.mimetype().to_owned()),
            (header::CACHE_CONTROL, cache.to_owned()),
        ],
        file.data,
    )
        .into_response()
}

#[tokio::main]
async fn main() -> std::io::Result<()> {
    // Only this PC can connect until registers get logins.
    let addr = std::env::var("POS_ADDR").unwrap_or_else(|_| "127.0.0.1:7878".into());
    let app = Router::new()
        .route("/api/products", get(products))
        .fallback(get(ui));
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    println!("Kasir siap di http://{addr}");
    axum::serve(listener, app).await
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    #[test]
    fn sample_products_are_valid() {
        let list: Vec<serde_json::Value> = serde_json::from_str(super::PRODUCTS).unwrap();
        let mut codes = HashSet::new();
        for p in &list {
            assert!(p["price"].as_u64().unwrap() > 0);
            let code = p["barcode"].as_str().unwrap();
            assert_eq!(code.len(), 13);
            assert!(codes.insert(code), "duplicate barcode {code}");
        }
    }
}
