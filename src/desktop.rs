//! Where files live, and the few things that only make sense on the cashier PC.
use std::io::Write;
use std::path::PathBuf;

pub fn data_dir() -> PathBuf {
    let var = |k| std::env::var_os(k).map(PathBuf::from);
    var("POS_DATA").unwrap_or_else(|| {
        if cfg!(windows) {
            var("LOCALAPPDATA").unwrap_or_default().join("KasirPOS")
        } else {
            var("XDG_DATA_HOME").or_else(|| var("HOME").map(|h| h.join(".local/share"))).unwrap_or_default().join("kasir-pos")
        }
    })
}

pub fn log(m: &str) {
    eprintln!("{m}");
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(data_dir().join("pos.log")) {
        let _ = writeln!(f, "{} {m}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"));
    }
}

/// Opens the sell screen full-screen in Edge or Chrome, without browser bars.
#[cfg(windows)]
pub fn open(url: &str) {
    if std::env::var_os("POS_NO_BROWSER").is_some() {
        return;
    }
    let roots = ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"].iter().filter_map(std::env::var_os);
    for root in roots {
        for exe in ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"] {
            let path = PathBuf::from(&root).join(exe);
            if path.exists() && std::process::Command::new(path).args([&format!("--app={url}"), "--start-fullscreen"]).spawn().is_ok() {
                return;
            }
        }
    }
    let _ = std::process::Command::new("explorer").arg(url).spawn();
}
#[cfg(not(windows))]
pub fn open(_: &str) {}

/// Reads, or with Some changes, "start with Windows" for this user.
#[cfg(windows)]
pub fn autostart(set: Option<bool>) -> bool {
    use std::os::windows::process::CommandExt;
    const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    let reg = |args: &[&str]| std::process::Command::new("reg").args(args).creation_flags(0x0800_0000).output().is_ok_and(|o| o.status.success());
    match set {
        Some(true) => {
            let exe = format!("\"{}\"", std::env::current_exe().unwrap_or_default().display());
            reg(&["add", KEY, "/v", "KasirPOS", "/t", "REG_SZ", "/d", &exe, "/f"]);
        }
        Some(false) => drop(reg(&["delete", KEY, "/v", "KasirPOS", "/f"])),
        None => {}
    }
    reg(&["query", KEY, "/v", "KasirPOS"])
}
#[cfg(not(windows))]
pub fn autostart(_: Option<bool>) -> bool {
    false
}
