//! What is plugged in and whether it works, as far as it can be known: receipt
//! printers may answer a question about paper and cover, the rest is Windows' word.
use crate::printer::Config;
use serde::Serialize;
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs, UdpSocket};
use std::time::{Duration, Instant};

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Health {
    /// ok | warn | bad | off
    pub level: &'static str,
    pub text: String,
    /// What to do about it, or what is not known.
    pub hint: String,
}
fn health(level: &'static str, text: impl Into<String>, hint: impl Into<String>) -> Health {
    Health { level, text: text.into(), hint: hint.into() }
}
pub fn failed(e: &str) -> Health {
    health("bad", "Gagal mencetak", format!("Pesan terakhir: {e}. Cek kabel dan listriknya, lalu tekan Cek sekarang."))
}

/// ESC/POS "how are you", three questions of one answer byte each: printer, cover, paper.
const ASK: [u8; 9] = [0x10, 4, 1, 0x10, 4, 2, 0x10, 4, 4];
const PATIENCE: Duration = Duration::from_millis(700);

/// Reads the three answer bytes, or None when this printer does not speak ESC/POS status.
pub fn understand(bytes: &[u8]) -> Option<Health> {
    // Four bits are the same in every answer; anything else is flow control or noise.
    let a: Vec<u8> = bytes.iter().copied().filter(|b| b & 0x93 == 0x12).collect();
    let &[state, cause, paper] = a.as_slice() else { return None };
    Some(if cause & 0x04 != 0 {
        health("bad", "Tutup printer terbuka", "Tutup sampai berbunyi klik.")
    } else if paper & 0x60 != 0 || cause & 0x20 != 0 {
        health("bad", "Kertas habis", "Pasang gulungan baru, sisi yang mengilap menghadap ke kepala cetak.")
    } else if cause & 0x40 != 0 {
        health("bad", "Printer bermasalah", "Matikan, periksa kertas yang tersangkut, lalu nyalakan lagi.")
    } else if state & 0x08 != 0 {
        health("bad", "Printer sedang tidak siap", "Tekan tombol FEED atau matikan lalu nyalakan lagi.")
    } else if paper & 0x0c != 0 {
        health("warn", "Kertas hampir habis", "Siapkan gulungan baru.")
    } else {
        health("ok", "Siap, kertas ada", "")
    })
}

fn answers(io: &mut (impl Read + Write)) -> Option<Health> {
    io.write_all(&ASK).and_then(|_| io.flush()).ok()?;
    let (start, mut got) = (Instant::now(), Vec::new());
    let mut b = [0u8; 16];
    while start.elapsed() < PATIENCE {
        match io.read(&mut b) {
            Ok(0) => break,
            Ok(n) => got.extend(&b[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(20)),
            Err(_) => break,
        }
        if let Some(h) = understand(&got) {
            return Some(h);
        }
    }
    None
}
const SILENT: &str = "Printer ini tidak melaporkan kertas dan tutupnya. Pakai Tes cetak kalau ragu.";

/// Looks at the chosen printer. With `ask` false nothing is sent to it, only connected.
/// The second answer says whether it replied, so a silent one need not be asked each time.
pub fn check(cfg: &Config, ask: bool) -> (Health, bool) {
    let to = cfg.target.trim();
    let lost = |hint: &str| (health("bad", "Tidak tersambung", hint), true);
    let told = |h: Option<Health>, text: &str| match h {
        Some(h) => (h, true),
        None => (health("ok", text, SILENT), false),
    };
    match cfg.kind.as_str() {
        "virtual" => (health("off", "Belum ada printer", "Struk hanya tampil di layar. Pilih printer di bawah."), true),
        _ if to.is_empty() => (health("bad", "Printer belum dipilih", "Pilih printer di bawah."), true),
        "lan" => {
            let full = if to.contains(':') { to.to_string() } else { format!("{to}:9100") };
            let Some(addr) = full.to_socket_addrs().ok().and_then(|mut a| a.next()) else { return lost("Alamat IP printer salah.") };
            match TcpStream::connect_timeout(&addr, Duration::from_millis(1500)) {
                Err(_) => lost("Printer tidak menjawab. Cek listrik dan kabel jaringan. Kalau alamatnya berubah, tekan Cari di jaringan."),
                Ok(mut s) => {
                    s.set_read_timeout(Some(PATIENCE)).ok();
                    s.set_write_timeout(Some(PATIENCE)).ok();
                    told(ask.then(|| answers(&mut s)).flatten(), "Tersambung")
                }
            }
        }
        "serial" => match serialport::new(to, cfg.baud).timeout(PATIENCE).open() {
            Err(_) => lost("Port tidak bisa dibuka. Cek kabelnya, atau pilih port lain."),
            Ok(mut s) => match ask.then(|| answers(&mut s)).flatten() {
                Some(h) => (h, true),
                // An open port says nothing about what is at the other end.
                None => (health("warn", "Port terbuka, printer tidak menjawab", "Bisa jadi printer mati, kecepatan (baud) salah, atau memang tidak bisa melapor. Pakai Tes cetak."), false),
            },
        },
        "file" => file(to, ask).map_or_else(|| lost("Perangkat tidak ditemukan. Cek kabel USB dan listriknya."), |h| told(h, "Tersambung")),
        "windows" => match about(to) {
            None => lost("Windows tidak mengenal printer ini lagi. Pilih printer yang ada di bawah."),
            Some(f) => (f.health, true),
        },
        _ => lost("Jenis printer tidak dikenal."),
    }
}

/// None when it cannot be opened, Some(None) when it does not answer.
#[cfg(unix)]
fn file(path: &str, ask: bool) -> Option<Option<Health>> {
    use std::os::unix::fs::{FileTypeExt, OpenOptionsExt};
    let real = std::fs::metadata(path).ok()?.file_type().is_char_device();
    let mut f = std::fs::OpenOptions::new().read(real).write(true).custom_flags(libc::O_NONBLOCK).open(path).ok()?;
    Some((ask && real).then(|| answers(&mut f)).flatten())
}
#[cfg(not(unix))]
fn file(path: &str, _: bool) -> Option<Option<Health>> {
    std::path::Path::new(path).exists().then_some(None)
}

/// A printer Windows knows.
#[derive(Serialize, Clone, Debug)]
pub struct Found {
    pub name: String,
    pub port: String,
    pub driver: String,
    /// Prints to a file or a screen, so never a receipt printer.
    pub paperless: bool,
    pub health: Health,
}
/// Windows' own status words, worst first. Many receipt printer drivers only report being unplugged.
#[cfg(any(windows, test))]
pub fn windows_health(status: u32, attributes: u32, jobs: u32) -> Health {
    let is = |bits: u32| status & bits != 0;
    if attributes & 0x400 != 0 || is(0x80 | 0x1000) {
        health("bad", "Tidak tersambung", "Windows melihat printer ini offline. Cek kabel USB dan listriknya.")
    } else if is(0x10) {
        health("bad", "Kertas habis", "Pasang gulungan baru.")
    } else if is(0x40_0000) {
        health("bad", "Tutup printer terbuka", "Tutup sampai berbunyi klik.")
    } else if is(0x8 | 0x40) {
        health("bad", "Kertas tersangkut", "Buka tutupnya dan keluarkan kertasnya.")
    } else if is(0x2 | 0x10_0000) {
        health("bad", "Printer bermasalah", "Matikan lalu nyalakan lagi.")
    } else if is(0x1) {
        health("bad", "Dijeda di Windows", "Buka antrean printer di Windows, lalu lanjutkan.")
    } else if jobs > 2 {
        health("warn", format!("{jobs} cetakan menumpuk"), "Printer mungkin mati atau macet. Hapus antreannya di Windows kalau tidak keluar juga.")
    } else {
        health("ok", "Siap", "Menurut Windows. Banyak printer struk tidak melaporkan kertas habis, jadi pakai Tes cetak kalau ragu.")
    }
}
pub use win::{about, disk_free};
pub fn printers() -> Vec<Found> {
    crate::printer::list().iter().filter_map(|n| about(n)).collect()
}

#[derive(Serialize)]
pub struct Port {
    name: String,
    about: String,
}
pub fn ports() -> Vec<Port> {
    let kind = |t: serialport::SerialPortType| match t {
        serialport::SerialPortType::UsbPort(u) => u.product.or(u.manufacturer).unwrap_or_else(|| "USB".into()),
        serialport::SerialPortType::BluetoothPort => "Bluetooth".into(),
        _ => String::new(),
    };
    serialport::available_ports().unwrap_or_default().into_iter().map(|p| Port { name: p.port_name, about: kind(p.port_type) }).collect()
}

/// Addresses next to this computer where something listens on the receipt printer port.
pub fn search() -> Vec<String> {
    // Choosing a route to a documentation address tells our own; nothing is sent.
    let mine = UdpSocket::bind("0.0.0.0:0").and_then(|s| s.connect("192.0.2.1:9").and_then(|_| s.local_addr())).map(|a| a.ip());
    let Ok(IpAddr::V4(me)) = mine else { return vec![] };
    if !me.is_private() {
        return vec![]; // never knock on strangers' doors
    }
    beside(me.octets())
}
pub fn beside([a, b, c, own]: [u8; 4]) -> Vec<String> {
    let knock = move |d: u8| TcpStream::connect_timeout(&SocketAddr::from(([a, b, c, d], 9100)), Duration::from_millis(600)).is_ok();
    let hands: Vec<_> = (1..=254u8).filter(|d| *d != own).map(|d| std::thread::spawn(move || knock(d).then(|| format!("{a}.{b}.{c}.{d}")))).collect();
    hands.into_iter().filter_map(|h| h.join().ok().flatten()).collect()
}

#[cfg(windows)]
mod win {
    use super::{Found, windows_health};
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Graphics::Printing::*;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }
    /// # Safety
    /// `p` is null or points at text that ends in zero.
    unsafe fn read(p: *const u16) -> String {
        if p.is_null() {
            return String::new();
        }
        unsafe {
            let len = (0..).take_while(|&i| *p.add(i) != 0).count();
            String::from_utf16_lossy(std::slice::from_raw_parts(p, len))
        }
    }
    pub fn about(name: &str) -> Option<Found> {
        let name_w = wide(name);
        // SAFETY: the buffer is u64-aligned, holds `need` bytes, and outlives the texts read from it.
        unsafe {
            let mut h = std::mem::zeroed();
            if OpenPrinterW(name_w.as_ptr(), &mut h, null()) == 0 {
                return None;
            }
            let mut need = 0u32;
            GetPrinterW(h, 2, null_mut(), 0, &mut need);
            let mut buf = vec![0u64; (need as usize).div_ceil(8)];
            let ok = need > 0 && GetPrinterW(h, 2, buf.as_mut_ptr().cast(), need, &mut need) != 0;
            ClosePrinter(h);
            if !ok {
                return None;
            }
            let p = &*buf.as_ptr().cast::<PRINTER_INFO_2W>();
            let (port, driver) = (read(p.pPortName), read(p.pDriverName));
            let paperless = ["PDF", "XPS", "OneNote", "Fax"].iter().any(|k| driver.contains(k) || name.contains(k));
            Some(Found { name: name.into(), port, driver, paperless, health: windows_health(p.Status, p.Attributes, p.cJobs) })
        }
    }
    pub fn disk_free(dir: &std::path::Path) -> Option<u64> {
        let (dir, mut free) = (wide(&dir.to_string_lossy()), 0u64);
        // SAFETY: both pointers refer to locals that outlive the call.
        (unsafe { GetDiskFreeSpaceExW(dir.as_ptr(), &mut free, null_mut(), null_mut()) } != 0).then_some(free)
    }
}
#[cfg(not(windows))]
mod win {
    pub fn about(_: &str) -> Option<super::Found> {
        None
    }
    pub fn disk_free(dir: &std::path::Path) -> Option<u64> {
        use std::os::unix::ffi::OsStrExt;
        let dir = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
        // SAFETY: `s` is plain numbers, and both pointers outlive the call.
        unsafe {
            let mut s: libc::statvfs = std::mem::zeroed();
            #[allow(clippy::unnecessary_cast)]
            (libc::statvfs(dir.as_ptr(), &mut s) == 0).then(|| s.f_bavail as u64 * s.f_frsize as u64)
        }
    }
}
