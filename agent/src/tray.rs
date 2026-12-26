//! The notification-area (tray) icon of `pipe-server --tray`: shows whose
//! RUDRM certificate the agent is acting with and lets the person switch.
//!
//! Menu (right- or left-click the icon):
//!   RUDRM agent - acting for alice@rudrm.test      (or the reason it isn't)
//!   Server https://...                               (grayed)
//!   Device: Enrolled                                 (grayed; enroll_client.rs)
//!   ---
//!   alice@rudrm.test  (checked)    one entry per usable certificate
//!   bob@rudrm.test
//!   ---
//!   Quit
//!
//! Choosing a person writes the registered user (user_setting.rs) and wakes
//! the pipe server, which switches to that certificate in-process within a
//! moment - no restart, the pipe stays up. With `--user`/`RUDRM_AGENT_USER`
//! the choice is pinned for the run, so the entries are grayed.
//!
//! Used by serve() in pipe.rs. Its own thread with a hidden window and message loop, like viewer.rs.

// Classic Win32: a hidden window, a GetMessage loop and a window procedure, on
// their own thread. Win32 callbacks can't carry a C++ `this`, so the state is in
// globals. `OnceLock` is a global that can be set once, safely across threads.
use std::sync::{Arc, Mutex, OnceLock};
use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::{
    Shell_NotifyIconW, NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NIM_MODIFY, NOTIFYICONDATAW,
};
use windows::Win32::UI::WindowsAndMessaging::*;

#[derive(Default, Clone)]
/// What the tray menu shows: usable certificates, the current one, and the
/// reason there is none.
pub struct TrayStatus {
    /// Usable certificate emails, for the menu.
    pub usable: Vec<String>,
    /// The registered/pinned user, if one is chosen.
    pub current: Option<String>,
    /// Why there is no usable current user, if so.
    pub error: Option<String>,
}

// `Box<dyn Fn(String)>` is std::function<void(std::string)>.
/// What the window procedure needs, set once by start().
struct Shared {
    /// The latest status; pipe.rs updates it.
    status: Arc<Mutex<TrayStatus>>,
    /// The server's address, for the menu.
    server: String,
    /// The person is fixed for this run, so the menu can't change it.
    pinned: bool,
    /// Called with the email the person picked.
    on_choose: Box<dyn Fn(String) + Send + Sync>,
    /// The message id Windows broadcasts when the taskbar is made anew.
    taskbar_created: u32,
}

/// The tray's state, once start() has run.
static SHARED: OnceLock<Shared> = OnceLock::new();
/// The tray's window, once it exists. Stored as an integer because raw handles can't go in a
/// global.
static HWND_VALUE: OnceLock<isize> = OnceLock::new();

/// Our own window message: the mouse did something on the icon. Numbers from WM_APP up are free
/// for a program's own use.
const WM_TRAY: u32 = WM_APP + 1;
/// Our own window message: the status changed, so update the icon's tooltip.
const WM_REFRESH: u32 = WM_APP + 2;
/// Menu item id of "Quit".
const ID_QUIT: usize = 1;
/// Menu item id of the first person; the next ones count up from here.
const ID_FIRST_USER: usize = 100;

/// Handle to the tray thread. It has no fields: it is only something to hang `refresh()` on.
#[derive(Clone)]
pub struct Tray;

/// Talking to the tray thread.
impl Tray {
    /// Asks the tray thread to update the icon from the latest status (the menu is built anew
    /// each time it opens). Cross-thread: posts a message instead of touching the tray window.
    ///
    /// Called by: follow_identity() in pipe.rs, after each look at the certificates.
    pub fn refresh(&self) {
        if let Some(h) = HWND_VALUE.get() {
            // SAFETY: PostMessageW may be called from any thread; if the window has gone, it only
            // fails.
            unsafe {
                let _ = PostMessageW(Some(HWND(*h as *mut _)), WM_REFRESH, WPARAM(0), LPARAM(0));
            }
        }
    }
}

/// Starts the tray icon on its own thread. `on_choose` runs on that thread
/// when the person picks a certificate.
///
/// Called by: serve() in pipe.rs, with `--tray`.
pub fn start(
    status: Arc<Mutex<TrayStatus>>,
    server: String,
    pinned: bool,
    on_choose: impl Fn(String) + Send + Sync + 'static,
) -> Tray {
    // A channel is a thread-safe queue. Here it only signals "the window is ready",
    // and `rx.recv()` waits for that.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        // SAFETY: the argument is a constant, NUL-terminated string.
        let taskbar_created = unsafe { RegisterWindowMessageW(w!("TaskbarCreated")) };
        let _ = SHARED.set(Shared { status, server, pinned, on_choose: Box::new(on_choose), taskbar_created });
        match create_window() {
            Ok(hwnd) => {
                let _ = HWND_VALUE.set(hwnd.0 as isize);
                add_icon(hwnd);
                let _ = tx.send(());
                let mut msg = MSG::default();
                // SAFETY: `msg` is a local. This loop runs on the thread that made the window, as
                // Windows requires.
                unsafe {
                    while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
            }
            Err(e) => {
                eprintln!("rudrm-agent: tray icon: {e}");
                let _ = tx.send(());
            }
        }
    });
    let _ = rx.recv();
    Tray
}

// RegisterClassW + CreateWindowExW, as in any Win32 program.
// `..Default::default()` zero-fills the remaining struct fields.
/// Makes the hidden window that receives the icon's messages.
///
/// Called by: start(), on the tray thread.
///
/// # Errors
/// `Err` if Windows can't make the window.
fn create_window() -> Result<HWND, String> {
    // SAFETY: the class name is a constant and `wc` outlives the call; window_proc has the
    // signature Windows expects.
    unsafe {
        let instance = GetModuleHandleW(None).map_err(|e| e.to_string())?;
        let class = w!("RudrmAgentTray");
        let wc = WNDCLASSW {
            lpfnWndProc: Some(window_proc),
            hInstance: HINSTANCE(instance.0),
            lpszClassName: class,
            ..Default::default()
        };
        RegisterClassW(&wc);
        // A hidden top-level window (not message-only: TrackPopupMenu needs
        // a window that can be made foreground).
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            class,
            w!("RUDRM agent"),
            WS_OVERLAPPED,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(HINSTANCE(instance.0)),
            None,
        )
        .map_err(|e| format!("CreateWindowEx: {e}"))
    }
}

// The text shown when hovering over the icon.
/// Called by: icon_data().
fn tooltip() -> String {
    let Some(sh) = SHARED.get() else { return "RUDRM agent".into() };
    let st = sh.status.lock().unwrap().clone();
    match (&st.current, &st.error) {
        (Some(u), _) => format!("RUDRM agent: {u}"),
        (None, Some(_)) => "RUDRM agent: no user chosen - click to choose".into(),
        (None, None) => "RUDRM agent: starting".into(),
    }
}

/// The RUDRM logo (yellow square, black symbol - `docs/brand/logo/
/// favicon-small.png`, packed as multi-size PNG entries in
/// `agent/assets/rudrm.ico`) as an `HICON`, made once and reused. Falls back
/// to the generic shield if the embedded icon can't be made. The `usize`
/// store is the tray window's own pattern for handles in statics.
///
/// Called by: icon_data(), and run() in viewer.rs for its window.
pub fn rudrm_icon() -> HICON {
    /// The icon's handle; 0 if it couldn't be made.
    static ICON: OnceLock<usize> = OnceLock::new();
    let made = *ICON.get_or_init(|| icon_from_resource().map(|h| h.0 as usize).unwrap_or(0));
    if made == 0 {
        // SAFETY: IDI_SHIELD is one of Windows' built-in icons.
        unsafe { LoadIconW(None, IDI_SHIELD).unwrap_or_default() }
    } else {
        HICON(made as *mut _)
    }
}

/// Picks an entry out of the embedded `.ico` file (ICONDIR header, then
/// 16-byte entries) and makes an icon from its PNG data.
///
/// Called by: rudrm_icon(), once.
fn icon_from_resource() -> Option<HICON> {
    let ico: &[u8] = include_bytes!("../assets/rudrm.ico");
    // The header is 6 bytes, its last two the number of entries. `?` ends with None if the file
    // is too short.
    let count = u16::from_le_bytes([*ico.get(4)?, *ico.get(5)?]) as usize;
    let mut best: Option<(u32, usize, usize)> = None; // (width, offset, size)
    for i in 0..count {
        let e = 6 + i * 16;
        let width = match *ico.get(e)? {
            // The width is one byte, so 256 is written as 0.
            0 => 256,
            w => w as u32,
        };
        // Bytes 8-11 of an entry are the image's size, 12-15 where it starts in the file.
        let size = u32::from_le_bytes(ico.get(e + 8..e + 12)?.try_into().ok()?) as usize;
        let offset = u32::from_le_bytes(ico.get(e + 12..e + 16)?.try_into().ok()?) as usize;
        let better = match best {
            None => true,
            // Prefer the 32px entry (shell scales it for tray and taskbar);
            // otherwise the largest available.
            Some((bw, _, _)) => (width == 32 && bw != 32) || (bw != 32 && width > bw),
        };
        if better {
            best = Some((width, offset, size));
        }
    }
    let (width, offset, size) = best?;
    let entry = ico.get(offset..offset + size)?;
    // 0x00030000 is ICONVERSION in the winuser.h sense the API expects.
    // SAFETY: `entry` is a checked slice of the embedded file, passed with its length.
    unsafe { CreateIconFromResourceEx(entry, true, 0x0003_0000, width as i32, width as i32, IMAGE_FLAGS(0)).ok() }
}

// The struct that Shell_NotifyIconW takes. The tooltip is copied, truncated,
// into its fixed-size wchar array (leaving room for the NUL).
/// Called by: add_icon(), show_menu() and window_proc().
fn icon_data(hwnd: HWND) -> NOTIFYICONDATAW {
    let mut nid = NOTIFYICONDATAW {
        cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: hwnd,
        uID: 1,
        uFlags: NIF_ICON | NIF_MESSAGE | NIF_TIP,
        uCallbackMessage: WM_TRAY,
        hIcon: rudrm_icon(),
        ..Default::default()
    };
    let tip: Vec<u16> = tooltip().encode_utf16().take(nid.szTip.len() - 1).collect();
    nid.szTip[..tip.len()].copy_from_slice(&tip);
    nid
}

/// Puts the icon in the notification area.
///
/// Called by: start(), and window_proc() after Explorer has restarted.
fn add_icon(hwnd: HWND) {
    // SAFETY: the struct is complete, has its size set and outlives the call.
    unsafe {
        let _ = Shell_NotifyIconW(NIM_ADD, &icon_data(hwnd));
    }
}

// Build the menu from the current status, show it, act on the choice.
// TPM_RETURNCMD makes TrackPopupMenu return the chosen id (here TPM means
// "track popup menu", not the security chip).
/// Called by: window_proc(), on a click on the icon.
fn show_menu(hwnd: HWND) {
    let Some(sh) = SHARED.get() else { return };
    let st = sh.status.lock().unwrap().clone();
    // SAFETY: runs on the window's own thread; the menu is made and destroyed here, and its
    // strings are copied by AppendMenuW.
    unsafe {
        let Ok(menu) = CreatePopupMenu() else { return };
        let header = match (&st.current, &st.error) {
            (Some(u), _) => format!("RUDRM agent - acting for {u}"),
            (None, Some(e)) => format!("RUDRM agent - {e}"),
            (None, None) => "RUDRM agent - starting".into(),
        };
        let add = |flags: MENU_ITEM_FLAGS, id: usize, text: &str| {
            let _ = AppendMenuW(menu, flags, id, &HSTRING::from(text));
        };
        add(MF_STRING | MF_GRAYED, 0, &header);
        add(MF_STRING | MF_GRAYED, 0, &format!("Server {}", sh.server));
        add(MF_STRING | MF_GRAYED, 0, &format!("Device: {}", crate::enroll_client::read_state_text()));
        let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
        if st.usable.is_empty() {
            add(MF_STRING | MF_GRAYED, 0, "No RUDRM certificate in your Windows store");
        }
        for (i, email) in st.usable.iter().enumerate() {
            let mut flags = MF_STRING;
            if st.current.as_deref() == Some(email.as_str()) {
                flags |= MF_CHECKED;
            }
            if sh.pinned {
                flags |= MF_GRAYED;
            }
            add(flags, ID_FIRST_USER + i, email);
        }
        if sh.pinned {
            add(MF_STRING | MF_GRAYED, 0, "(chosen by --user / RUDRM_AGENT_USER for this run)");
        }
        let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
        add(MF_STRING, ID_QUIT, "Quit");

        let mut pt = POINT::default();
        let _ = GetCursorPos(&mut pt);
        // Without this, and the empty message after TrackPopupMenu, the menu wouldn't close when
        // the person clicks elsewhere (a documented Windows quirk).
        let _ = SetForegroundWindow(hwnd);
        let cmd = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_BOTTOMALIGN, pt.x, pt.y, Some(0), hwnd, None);
        let _ = PostMessageW(Some(hwnd), WM_NULL, WPARAM(0), LPARAM(0));
        let _ = DestroyMenu(menu);

        let cmd = cmd.0 as usize;
        if cmd == ID_QUIT {
            let _ = Shell_NotifyIconW(NIM_DELETE, &icon_data(hwnd));
            eprintln!("rudrm-agent: quit from the tray menu");
            std::process::exit(0);
        }
        if cmd >= ID_FIRST_USER {
            if let Some(email) = st.usable.get(cmd - ID_FIRST_USER) {
                // Parentheses call a function stored in a field.
                (sh.on_choose)(email.clone());
            }
        }
    }
}

// The window procedure.
/// Called by: Windows, on the tray thread, for each message to the hidden window.
///
/// # Safety
/// Only Windows may call it, with the arguments of a real window message.
unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        WM_TRAY => {
            // For the icon's message, lParam's low 16 bits hold the mouse event.
            let event = (lparam.0 as u32) & 0xffff;
            if event == WM_RBUTTONUP || event == WM_LBUTTONUP {
                show_menu(hwnd);
            }
            LRESULT(0)
        }
        WM_REFRESH => {
            let _ = Shell_NotifyIconW(NIM_MODIFY, &icon_data(hwnd));
            LRESULT(0)
        }
        _ if SHARED.get().is_some_and(|s| s.taskbar_created != 0 && msg == s.taskbar_created) => {
            // Explorer restarted: the icon is gone, add it again.
            add_icon(hwnd);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}
