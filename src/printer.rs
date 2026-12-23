//! ESC/POS over whatever the shop has: a Windows printer, LAN, serial or a device file.
use crate::receipt::{Logo, Row};
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::time::Duration;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Config {
    /// virtual | windows | lan | serial | file
    pub kind: String,
    /// Printer name, IP address, COM port or device path.
    pub target: String,
    pub baud: u32,
    /// Paper width in mm: 58 or 80.
    pub paper: u32,
    pub cut: bool,
    pub drawer: bool,
    /// Drawer connector pin: 0 is pin 2, 1 is pin 5.
    pub pin: u8,
    /// Drawer pulse in milliseconds.
    pub pulse: u32,
}

impl Default for Config {
    fn default() -> Self {
        Config { kind: "virtual".into(), target: String::new(), baud: 9600, paper: 58, cut: true, drawer: true, pin: 0, pulse: 100 }
    }
}

impl Config {
    pub fn width(&self) -> usize {
        if self.paper >= 80 { 48 } else { 32 }
    }
}

/// Thermal printers only agree on plain letters.
pub fn ascii(s: &str) -> Vec<u8> {
    s.chars()
        .map(|c| match c {
            ' '..='~' => c as u8,
            '×' => b'x',
            'é' | 'è' | 'ê' => b'e',
            '–' | '—' | '−' => b'-',
            '“' | '”' => b'"',
            '‘' | '’' => b'\'',
            _ => b'?',
        })
        .collect()
}

/// Bytes for one job. The drawer opens first, so change is ready while paper prints.
pub fn job(cfg: &Config, rows: &[Row], logo: Option<&Logo>, drawer: bool) -> Vec<u8> {
    let mut b = vec![0x1b, b'@'];
    if drawer && cfg.drawer {
        let t = (cfg.pulse / 2).clamp(10, 255) as u8;
        b.extend([0x1b, b'p', cfg.pin.min(1), t, t]);
    }
    if !rows.is_empty() {
        for r in rows {
            if r.logo {
                if let Some((l, bits)) = logo.and_then(|l| Some((l, l.bits()?))) {
                    let (w, h) = ((l.w / 8) as u16, l.h as u16);
                    b.extend([0x1b, b'a', 1, 0x1d, b'v', b'0', 0]);
                    b.extend(w.to_le_bytes().into_iter().chain(h.to_le_bytes()).chain(bits));
                    b.extend([0x1b, b'a', 0]);
                }
                continue;
            }
            if r.code {
                b.extend([0x1b, b'a', 1, 0x1d, b'H', 0, 0x1d, b'h', 56, 0x1d, b'w', 2, 0x1d, b'k', 67, 13]);
                b.extend(r.t.bytes());
                b.extend([b'\n', 0x1b, b'a', 0]);
                continue;
            }
            let size = if r.big { 0x11 } else { r.tall as u8 };
            if r.bold {
                b.extend([0x1b, b'E', 1]);
            }
            if size > 0 {
                b.extend([0x1d, b'!', size]);
            }
            b.extend(ascii(&r.t));
            b.push(b'\n');
            if size > 0 {
                b.extend([0x1d, b'!', 0]);
            }
            if r.bold {
                b.extend([0x1b, b'E', 0]);
            }
        }
        b.extend([0x1b, b'd', 4]);
        if cfg.cut {
            b.extend([0x1d, b'V', 1]);
        }
    }
    b
}

/// Sends bytes and waits until the device or the Windows queue has taken them.
pub fn send(cfg: &Config, bytes: &[u8]) -> Result<(), String> {
    let to = cfg.target.trim();
    let wait = Duration::from_secs(3);
    match cfg.kind.as_str() {
        "virtual" => Ok(()),
        _ if to.is_empty() => Err("printer belum dipilih".into()),
        "lan" => {
            use std::net::{TcpStream, ToSocketAddrs};
            let full = if to.contains(':') { to.to_string() } else { format!("{to}:9100") };
            let addr = full.to_socket_addrs().ok().and_then(|mut a| a.next()).ok_or(format!("alamat {to} salah"))?;
            let mut s = TcpStream::connect_timeout(&addr, wait).map_err(|_| format!("printer {to} tidak menjawab"))?;
            s.set_write_timeout(Some(wait)).ok();
            s.write_all(bytes).and_then(|_| s.flush()).map_err(|e| e.to_string())
        }
        "serial" => {
            let mut s = serialport::new(to, cfg.baud).timeout(wait).open().map_err(|e| format!("{to}: {e}"))?;
            s.write_all(bytes).and_then(|_| s.flush()).map_err(|e| e.to_string())
        }
        "file" => std::fs::OpenOptions::new().write(true).open(to).and_then(|mut f| f.write_all(bytes)).map_err(|e| format!("{to}: {e}")),
        "windows" => spool::send(to, bytes),
        k => Err(format!("jenis printer {k} tidak dikenal")),
    }
}

pub use spool::list;

#[cfg(windows)]
mod spool {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Graphics::Printing::*;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }
    fn oops(what: &str) -> String {
        format!("{what}: {}", std::io::Error::last_os_error())
    }

    pub fn send(name: &str, bytes: &[u8]) -> Result<(), String> {
        let (name_w, mut doc, mut raw) = (wide(name), wide("Struk"), wide("RAW"));
        // SAFETY: every pointer refers to a local that outlives the call using it.
        unsafe {
            let mut h = std::mem::zeroed();
            if OpenPrinterW(name_w.as_ptr(), &mut h, null()) == 0 {
                return Err(oops(&format!("printer {name}")));
            }
            let info = DOC_INFO_1W { pDocName: doc.as_mut_ptr(), pOutputFile: null_mut(), pDatatype: raw.as_mut_ptr() };
            let mut done = 0u32;
            let result = if StartDocPrinterW(h, 1, &info) == 0 {
                Err(oops("antrean printer"))
            } else {
                let ok = StartPagePrinter(h) != 0 && WritePrinter(h, bytes.as_ptr().cast(), bytes.len() as u32, &mut done) != 0 && done as usize == bytes.len();
                let r = if ok { Ok(()) } else { Err(oops("kirim ke printer")) };
                EndPagePrinter(h);
                EndDocPrinter(h);
                r
            };
            ClosePrinter(h);
            result
        }
    }

    pub fn list() -> Vec<String> {
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let (mut need, mut count) = (0u32, 0u32);
        // SAFETY: the buffer is u64-aligned, at least `need` bytes, and outlives the names read from it.
        unsafe {
            EnumPrintersW(flags, null(), 4, null_mut(), 0, &mut need, &mut count);
            let mut buf = vec![0u64; (need as usize).div_ceil(8)];
            if need == 0 || EnumPrintersW(flags, null(), 4, buf.as_mut_ptr().cast(), need, &mut need, &mut count) == 0 {
                return vec![];
            }
            std::slice::from_raw_parts(buf.as_ptr().cast::<PRINTER_INFO_4W>(), count as usize)
                .iter()
                .map(|p| {
                    let len = (0..).take_while(|&i| *p.pPrinterName.add(i) != 0).count();
                    String::from_utf16_lossy(std::slice::from_raw_parts(p.pPrinterName, len))
                })
                .collect()
        }
    }
}

#[cfg(not(windows))]
mod spool {
    pub fn send(_: &str, _: &[u8]) -> Result<(), String> {
        Err("printer Windows hanya ada di Windows".into())
    }
    pub fn list() -> Vec<String> {
        vec![]
    }
}
