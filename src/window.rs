//! The program's own window on Windows. The screens are drawn by WebView2, the
//! Edge engine that is part of Windows. Without it, main.rs opens a browser.
#![cfg(windows)]
use crate::desktop::log;
use std::{
    cell::{Cell, RefCell},
    ffi::c_void,
    path::Path,
    sync::atomic::{AtomicIsize, Ordering},
};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        System::{Com::*, LibraryLoader::*},
        UI::{Shell::*, WindowsAndMessaging::*},
    },
    core::{Result, *},
};

/// Microsoft's loader finds the engine. Carried along, so the program stays one file.
const LOADER: &[u8] = include_bytes!("../assets/WebView2Loader.dll");
/// Another start of the program asks this one to come forward. Answers 1, or 2 while closing.
const SHOW: u32 = WM_APP + 1;
const FULL: u32 = WM_APP + 2;
/// The engine stopped and must be started again.
const AGAIN: u32 = WM_APP + 3;
/// The engine cannot be used.
const FAILED: u32 = WM_APP + 4;
/// How long the first screen may take before the browser is used instead.
const PATIENCE: u32 = 40_000;

type Create = unsafe extern "system" fn(PCWSTR, PCWSTR, *mut c_void, *mut c_void) -> HRESULT;
type Version = unsafe extern "system" fn(PCWSTR, *mut PWSTR) -> HRESULT;

struct Ui {
    hwnd: HWND,
    url: String,
    /// Where the engine keeps its files.
    files: HSTRING,
    /// Exists when the window was last used full-screen.
    full_mark: std::path::PathBuf,
    create: Create,
    view: RefCell<Option<(ICoreWebView2Controller, ICoreWebView2)>>,
    /// Where the window was before full-screen.
    before: Cell<Option<WINDOWPLACEMENT>>,
    shown: Cell<bool>,
    closing: Cell<bool>,
    failed: Cell<bool>,
    crashes: Cell<u32>,
}
thread_local!(static UI: RefCell<Option<std::rc::Rc<Ui>>> = const { RefCell::new(None) });
fn ui() -> Option<std::rc::Rc<Ui>> {
    UI.with(|u| u.borrow().clone())
}
/// The window, for the web server's threads.
static WINDOW: AtomicIsize = AtomicIsize::new(0);

fn class(url: &str) -> HSTRING {
    format!("KasirPOS {url}").into()
}

/// Brings the window of a running program forward. `None`: it has no window. `Some(false)`: it is just closing.
pub fn show_running(url: &str) -> Option<bool> {
    // SAFETY: plain calls; every pointer refers to a local that outlives them.
    unsafe {
        let hwnd = FindWindowW(&class(url), None).ok()?;
        let mut answer = 0usize;
        SendMessageTimeoutW(hwnd, SHOW, WPARAM(0), LPARAM(0), SMTO_ABORTIFHUNG, 5000, Some(&mut answer));
        // This program was just started by the person, so only it may move a window to the front.
        let _ = SetForegroundWindow(hwnd);
        Some(answer != 2)
    }
}

/// Closes the window as if by hand. False when there is none.
pub fn close() -> bool {
    let h = WINDOW.load(Ordering::Acquire);
    // SAFETY: a window that is gone only makes this fail.
    h != 0 && unsafe { PostMessageW(Some(HWND(h as _)), WM_CLOSE, WPARAM(0), LPARAM(0)) }.is_ok()
}

fn load(dir: &Path) -> std::result::Result<Create, String> {
    let file = dir.join("WebView2Loader.dll");
    if std::fs::read(&file).ok().as_deref() != Some(LOADER) {
        std::fs::create_dir_all(dir).and_then(|_| std::fs::write(&file, LOADER)).map_err(|e| e.to_string())?;
    }
    // SAFETY: the two functions have these types in Microsoft's header, and the library is never unloaded.
    unsafe {
        let dll = LoadLibraryExW(&HSTRING::from(file.as_path()), None, LOAD_WITH_ALTERED_SEARCH_PATH).map_err(|e| e.to_string())?;
        let get = |name| GetProcAddress(dll, name).ok_or("loader tidak lengkap");
        let version: Version = std::mem::transmute(get(s!("GetAvailableCoreWebView2BrowserVersionString"))?);
        let create: Create = std::mem::transmute(get(s!("CreateCoreWebView2EnvironmentWithOptions"))?);
        let mut text = PWSTR::null();
        version(PCWSTR::null(), &mut text).ok().map_err(|_| "WebView2 tidak terpasang")?;
        if text.is_null() {
            return Err("WebView2 tidak terpasang".into());
        }
        CoTaskMemFree(Some(text.0.cast()));
        Ok(create)
    }
}

/// Shows the window until it is closed. An error means the screens must open in a browser.
pub fn run(url: &str, data: &Path, title: &str) -> std::result::Result<(), String> {
    let dir = data.join("webview");
    // SAFETY: all of this happens on one thread, which owns the window and the engine's objects.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().map_err(|e| e.to_string())?;
        let create = load(&dir)?;
        let me: HINSTANCE = GetModuleHandleW(None).map_err(|e| e.to_string())?.into();
        let name = class(url);
        let icon = LoadIconW(Some(me), PCWSTR(1 as _)).unwrap_or_default();
        RegisterClassW(&WNDCLASSW {
            lpfnWndProc: Some(on_message),
            hInstance: me,
            hIcon: icon,
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            hbrBackground: HBRUSH(GetStockObject(WHITE_BRUSH).0),
            lpszClassName: PCWSTR(name.as_ptr()),
            ..Default::default()
        });
        let hwnd = CreateWindowExW(Default::default(), &name, &HSTRING::from(title), WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, CW_USEDEFAULT, CW_USEDEFAULT, 1280, 800, None, None, Some(me), None).map_err(|e| e.to_string())?;
        let u = std::rc::Rc::new(Ui {
            hwnd,
            url: url.into(),
            files: dir.as_path().into(),
            full_mark: data.join("layar-penuh"),
            create,
            view: RefCell::new(None),
            before: Cell::new(None),
            shown: Cell::new(false),
            closing: Cell::new(false),
            failed: Cell::new(false),
            crashes: Cell::new(0),
        });
        UI.with(|x| *x.borrow_mut() = Some(u.clone()));
        WINDOW.store(hwnd.0 as isize, Ordering::Release);
        let _ = ShowWindow(hwnd, SW_SHOWMAXIMIZED);
        if u.full_mark.exists() {
            u.full(true);
        }
        SetTimer(Some(hwnd), 1, PATIENCE, None);
        u.start();
        let mut m = MSG::default();
        while GetMessageW(&mut m, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&m);
            DispatchMessageW(&m);
        }
        if u.failed.get() {
            // Another start must not find a window that no longer answers.
            let _ = DestroyWindow(hwnd);
            return Err("WebView2 tidak mau menyala".into());
        }
        Ok(())
    }
}

impl Ui {
    fn post(&self, m: u32) {
        // SAFETY: only puts a message in this thread's queue.
        let _ = unsafe { PostMessageW(Some(self.hwnd), m, WPARAM(0), LPARAM(0)) };
    }
    /// Starts the engine. It answers later, through the message loop.
    unsafe fn start(&self) {
        let ready = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(|r, env| {
            let Some(u) = ui() else { return Ok(()) };
            let (Ok(()), Some(env)) = (r, env) else {
                u.post(FAILED);
                return Ok(());
            };
            let done = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(|r, c| {
                let Some(u) = ui() else { return Ok(()) };
                match (r, c) {
                    (Ok(()), Some(c)) if !u.closing.get() => {
                        if let Err(e) = unsafe { u.dress(c) } {
                            log(&format!("jendela: {e}"));
                            u.post(FAILED);
                        }
                    }
                    (_, Some(c)) => unsafe { c.Close()? },
                    _ => u.post(FAILED),
                }
                Ok(())
            }));
            unsafe { env.CreateCoreWebView2Controller(u.hwnd, &done) }.inspect_err(|_| u.post(FAILED))
        }));
        let r = unsafe { (self.create)(PCWSTR::null(), PCWSTR(self.files.as_ptr()), std::ptr::null_mut(), ready.as_raw()) };
        if r.is_err() {
            log(&format!("jendela: WebView2 {r:?}"));
            self.post(FAILED);
        }
    }
    /// Settings for a cash register: no browser keys, menus, zoom, or saved passwords.
    unsafe fn dress(&self, c: ICoreWebView2Controller) -> Result<()> {
        unsafe {
            let web = c.CoreWebView2()?;
            let s = web.Settings()?;
            s.SetAreDefaultContextMenusEnabled(false)?;
            s.SetAreDevToolsEnabled(false)?;
            s.SetIsStatusBarEnabled(false)?;
            s.SetIsZoomControlEnabled(false)?;
            // Newer than the first WebView2; an old one works without them.
            if let Ok(s) = s.cast::<ICoreWebView2Settings3>() {
                let _ = s.SetAreBrowserAcceleratorKeysEnabled(false);
            }
            if let Ok(s) = s.cast::<ICoreWebView2Settings4>() {
                let _ = s.SetIsPasswordAutosaveEnabled(false);
                let _ = s.SetIsGeneralAutofillEnabled(false);
            }
            let mut t = 0i64;
            web.add_NavigationStarting(
                &NavigationStartingEventHandler::create(Box::new(|_, a| {
                    let (Some(a), Some(u)) = (a, ui()) else { return Ok(()) };
                    let mut to = PWSTR::null();
                    a.Uri(&mut to)?;
                    let to = take_pwstr(to);
                    let to = to.strip_prefix("blob:").unwrap_or(&to);
                    if to != u.url && !to.starts_with(&format!("{}/", u.url)) {
                        a.SetCancel(true)?; // this window is only for the shop
                    }
                    Ok(())
                })),
                &mut t,
            )?;
            web.add_NavigationCompleted(
                &NavigationCompletedEventHandler::create(Box::new(|_, a| {
                    let mut ok = BOOL(0);
                    if let Some(a) = a {
                        a.IsSuccess(&mut ok)?;
                    }
                    if let Some(u) = ui().filter(|_| ok.as_bool()) {
                        u.shown.set(true);
                    }
                    Ok(())
                })),
                &mut t,
            )?;
            web.add_NewWindowRequested(&NewWindowRequestedEventHandler::create(Box::new(|_, a| a.map_or(Ok(()), |a| a.SetHandled(true)))), &mut t)?;
            web.add_ProcessFailed(
                &ProcessFailedEventHandler::create(Box::new(|web, a| {
                    let (Some(web), Some(a), Some(u)) = (web, a, ui()) else { return Ok(()) };
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    a.ProcessFailedKind(&mut kind)?;
                    log(&format!("jendela: mesin layar berhenti ({})", kind.0));
                    match kind {
                        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => u.post(AGAIN),
                        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => web.Reload()?,
                        _ => {} // the engine repairs the rest by itself
                    }
                    Ok(())
                })),
                &mut t,
            )?;
            c.add_AcceleratorKeyPressed(
                &AcceleratorKeyPressedEventHandler::create(Box::new(|_, a| {
                    let (Some(a), Some(u)) = (a, ui()) else { return Ok(()) };
                    let (mut kind, mut key) = (COREWEBVIEW2_KEY_EVENT_KIND::default(), 0u32);
                    a.KeyEventKind(&mut kind)?;
                    a.VirtualKey(&mut key)?;
                    let act = match (kind, key) {
                        (COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, 0x7a) => FULL,         // F11
                        (COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN, 0x73) => WM_CLOSE, // Alt+F4
                        _ => return Ok(()),
                    };
                    a.SetHandled(true)?;
                    let mut state = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
                    a.PhysicalKeyStatus(&mut state)?;
                    if !state.WasKeyDown.as_bool() {
                        u.post(act);
                    }
                    Ok(())
                })),
                &mut t,
            )?;
            *self.view.borrow_mut() = Some((c.clone(), web.clone()));
            self.fit()?;
            c.SetIsVisible(true)?;
            web.Navigate(&HSTRING::from(self.url.as_str()))?;
            c.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC)
        }
    }
    /// A copy, because calls into the engine may come back here through the message loop.
    fn controller(&self) -> Option<ICoreWebView2Controller> {
        self.view.borrow().as_ref().map(|v| v.0.clone())
    }
    unsafe fn fit(&self) -> Result<()> {
        let Some(c) = self.controller() else { return Ok(()) };
        let mut r = RECT::default();
        unsafe {
            GetClientRect(self.hwnd, &mut r)?;
            c.SetBounds(r)
        }
    }
    unsafe fn full(&self, on: bool) {
        const EDGE: u32 = WS_OVERLAPPEDWINDOW.0;
        unsafe {
            let style = GetWindowLongPtrW(self.hwnd, GWL_STYLE) as u32;
            if on && self.before.get().is_none() {
                let mut p = WINDOWPLACEMENT { length: size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
                let mut m = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
                if GetWindowPlacement(self.hwnd, &mut p).is_err() || !GetMonitorInfoW(MonitorFromWindow(self.hwnd, MONITOR_DEFAULTTONEAREST), &mut m).as_bool() {
                    return;
                }
                self.before.set(Some(p));
                let r = m.rcMonitor;
                // Windows keeps the taskbar in front of a window that counts as maximized.
                let _ = ShowWindow(self.hwnd, SW_SHOWNORMAL);
                let style = GetWindowLongPtrW(self.hwnd, GWL_STYLE) as u32;
                SetWindowLongPtrW(self.hwnd, GWL_STYLE, (style & !EDGE) as isize);
                let _ = SetWindowPos(self.hwnd, Some(HWND_TOP), r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
                let _ = std::fs::write(&self.full_mark, "");
            } else if let Some(p) = self.before.take().filter(|_| !on) {
                SetWindowLongPtrW(self.hwnd, GWL_STYLE, (style | EDGE) as isize);
                let _ = SetWindowPlacement(self.hwnd, &p);
                let _ = SetWindowPos(self.hwnd, None, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
                let _ = std::fs::remove_file(&self.full_mark);
            }
        }
    }
    /// Lets the engine save what the page remembers, then ends the message loop. The hidden
    /// window stays until the program ends, so another start knows this one is still closing.
    unsafe fn stop(&self, failed: bool) {
        if self.closing.replace(true) {
            return;
        }
        self.failed.set(failed);
        if failed {
            WINDOW.store(0, Ordering::Release); // from here on the program ends without the window
        }
        let view = self.view.borrow_mut().take();
        unsafe {
            let _ = ShowWindow(self.hwnd, SW_HIDE);
            if let Some((c, _)) = view {
                let _ = c.Close();
            }
            PostQuitMessage(0);
        }
    }
}

extern "system" fn on_message(hwnd: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    // SAFETY: called by Windows on the window's own thread, with pointers that fit the message.
    unsafe {
        let Some(u) = ui() else { return DefWindowProcW(hwnd, m, w, l) };
        match m {
            WM_SIZE => {
                let _ = u.fit();
                if let Some(c) = u.controller() {
                    let _ = c.SetIsVisible(w.0 as u32 != SIZE_MINIMIZED);
                }
            }
            WM_MOVE => {
                if let Some(c) = u.controller() {
                    let _ = c.NotifyParentWindowPositionChanged();
                }
            }
            WM_SETFOCUS => {
                if let Some(c) = u.controller() {
                    let _ = c.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                }
            }
            WM_DPICHANGED => {
                let r = &*(l.0 as *const RECT);
                let _ = SetWindowPos(hwnd, None, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE);
            }
            WM_GETMINMAXINFO => (*(l.0 as *mut MINMAXINFO)).ptMinTrackSize = POINT { x: 480, y: 400 },
            WM_KEYDOWN if w.0 == 0x7a => u.full(u.before.get().is_none()),
            FULL => u.full(u.before.get().is_none()),
            SHOW => {
                if u.closing.get() {
                    return LRESULT(2);
                }
                if IsIconic(hwnd).as_bool() {
                    let _ = ShowWindow(hwnd, SW_RESTORE);
                }
                return LRESULT(1);
            }
            AGAIN => {
                let old = u.view.borrow_mut().take();
                drop(old);
                u.crashes.set(u.crashes.get() + 1);
                if u.crashes.get() > 5 { u.stop(true) } else { u.start() }
            }
            FAILED => u.stop(true),
            WM_TIMER => {
                let _ = KillTimer(Some(hwnd), 1);
                if !u.shown.get() {
                    u.stop(true);
                }
            }
            WM_CLOSE => u.stop(false),
            // Windows is shutting down and gives little time. Every paid sale is already on disk.
            WM_ENDSESSION if w.0 != 0 => std::process::exit(0),
            _ => return DefWindowProcW(hwnd, m, w, l),
        }
        LRESULT(0)
    }
}

/// Reads, or with Some changes, the icon on the desktop.
pub fn shortcut(set: Option<bool>) -> std::result::Result<bool, String> {
    // SAFETY: COM is started on this thread first, and the folder text is copied before it is freed.
    unsafe {
        let started = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let r = (|| -> Result<bool> {
            let p = SHGetKnownFolderPath(&FOLDERID_Desktop, KF_FLAG_CREATE, None)?;
            let dir = p.to_string();
            CoTaskMemFree(Some(p.0.cast()));
            let file = Path::new(&dir?).join("Kasir.lnk");
            match set {
                Some(true) => {
                    let exe = std::env::current_exe()?;
                    let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
                    link.SetPath(&HSTRING::from(exe.as_path()))?;
                    link.SetWorkingDirectory(&HSTRING::from(exe.parent().unwrap_or(&exe)))?;
                    link.SetDescription(w!("Buka kasir"))?;
                    link.cast::<IPersistFile>()?.Save(&HSTRING::from(file.as_path()), true)?;
                }
                Some(false) if file.exists() => std::fs::remove_file(&file)?,
                _ => {}
            }
            Ok(file.exists())
        })();
        if started {
            CoUninitialize();
        }
        r.map_err(|e| e.to_string())
    }
}
