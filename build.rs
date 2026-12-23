//! Puts the icon, the version and the manifest into the Windows program.
//! A .res file is a plain list of entries, so no resource compiler is needed.
use std::{env, fs, path::Path};

const MANIFEST: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
<dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/></dependentAssembly></dependency>
<trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false"/></requestedPrivileges></security></trustInfo>
<compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1"><application><supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/></application></compatibility>
<application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings><dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness><dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware></windowsSettings></application>
</assembly>"#;

fn pad(v: &mut Vec<u8>) {
    v.resize(v.len().next_multiple_of(4), 0);
}
/// One entry: sizes, type and name as numbers, then the data.
fn entry(out: &mut Vec<u8>, kind: u16, name: u16, data: &[u8]) {
    pad(out);
    out.extend((data.len() as u32).to_le_bytes());
    out.extend(32u32.to_le_bytes());
    for n in [0xffff, kind, 0xffff, name] {
        out.extend(n.to_le_bytes());
    }
    out.extend(0u32.to_le_bytes()); // data version
    out.extend(0x1030u16.to_le_bytes()); // movable, pure, discardable
    out.extend(if kind == 0 { 0u16 } else { 0x409 }.to_le_bytes());
    out.extend([0; 8]);
    out.extend(data);
}
/// A block of version information: length, value length, type, key, value, children.
fn block(key: &str, value: &[u8], text: bool, children: &[Vec<u8>]) -> Vec<u8> {
    let mut b = vec![0, 0];
    b.extend((if text { value.len() / 2 } else { value.len() } as u16).to_le_bytes());
    b.extend((text as u16).to_le_bytes());
    b.extend(wide(key));
    pad(&mut b);
    b.extend(value);
    for c in children {
        pad(&mut b);
        b.extend(c);
    }
    let n = (b.len() as u16).to_le_bytes();
    b[..2].copy_from_slice(&n);
    b
}
fn wide(s: &str) -> Vec<u8> {
    s.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect()
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=assets/icon.ico");
    if env::var_os("CARGO_CFG_WINDOWS").is_none() {
        return;
    }
    let mut res = Vec::new();
    entry(&mut res, 0, 0, &[]);

    // An .ico is a list of pictures with their places; Windows wants each as its own entry.
    let ico = fs::read("assets/icon.ico").expect("assets/icon.ico");
    let count = u16::from_le_bytes([ico[4], ico[5]]);
    let mut group = ico[..6].to_vec();
    for i in 0..count {
        let d = &ico[6 + 16 * i as usize..][..16];
        let at = |n: usize| u32::from_le_bytes(d[n..n + 4].try_into().unwrap()) as usize;
        entry(&mut res, 3, i + 1, &ico[at(12)..][..at(8)]);
        group.extend(&d[..12]);
        group.extend((i + 1).to_le_bytes());
    }
    entry(&mut res, 14, 1, &group);
    entry(&mut res, 24, 1, MANIFEST.as_bytes());

    let version = env::var("CARGO_PKG_VERSION").unwrap();
    let n: Vec<u32> = version.split(['.', '-']).map(|x| x.parse().unwrap_or(0)).chain([0; 4]).take(4).collect();
    let (hi, lo) = (n[0] << 16 | n[1], n[2] << 16 | n[3]);
    let fixed: Vec<u8> = [0xfeef04bd, 0x10000, hi, lo, hi, lo, 0x3f, 0, 0x40004, 1, 0, 0, 0].into_iter().flat_map(u32::to_le_bytes).collect();
    let text = |k: &str, v: &str| block(k, &wide(v), true, &[]);
    let strings = block("040904b0", &[], true, &[text("FileDescription", "Kasir"), text("ProductName", "Kasir"), text("OriginalFilename", "pos.exe"), text("FileVersion", &version), text("ProductVersion", &version)]);
    let lang = block("Translation", &[0x09, 0x04, 0xb0, 0x04], false, &[]);
    entry(&mut res, 16, 1, &block("VS_VERSION_INFO", &fixed, false, &[block("StringFileInfo", &[], true, &[strings]), block("VarFileInfo", &[], true, &[lang])]));

    let file = Path::new(&env::var("OUT_DIR").unwrap()).join("pos.res");
    fs::write(&file, res).unwrap();
    println!("cargo:rustc-link-arg-bins={}", file.display());
}
