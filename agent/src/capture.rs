//! plan.md §5 Tier E capture exclusion. A browser extension has no API
//! that exposes its own native window handle - only on-screen bounds
//! (plan.md: "The extension content script reports the browser window
//! bounds"). So this enumerates top-level windows and matches one by
//! rect instead of being handed an HWND directly.
//!
//! Session-boundary note (a real Windows constraint, discovered while
//! building this, not assumed): `SetWindowDisplayAffinity` only succeeds
//! on a window the calling process can access. A window owned by another
//! process in the *same* interactive session works; a window in a
//! *different* session (e.g. a Windows service in Session 0 reaching
//! into a logged-on user's Session 1, where their browser actually runs)
//! does not - confirmed directly: calling it against another process's
//! console window here returned ERROR_ACCESS_DENIED. This is exactly why
//! plan.md's repo layout describes `rudrm-agent` as "Windows service + user
//! helper" rather than one process - the service alone cannot touch the
//! user's browser window; a companion process running *in the user's
//! session* (the "helper") has to be the one calling this.
//!
//! Later finding (T-20): the same session is not enough either. Windows applies
//! display affinity only to the CALLING PROCESS'S OWN windows, so this can't
//! protect a browser window at all. viewer.rs uses `protect` on its own window.
//! `find_window_by_bounds` is left from the earlier design.

// "Display affinity" is a per-window Windows flag; WDA_EXCLUDEFROMCAPTURE makes
// screenshots and recorders see nothing where the window is.
#[cfg(windows)]
mod windows_impl {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowDisplayAffinity, GetWindowRect, IsWindowVisible,
        SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
    };

/// A window's on-screen rectangle (pixels): left, top, width, height.
    pub struct Bounds {
        /// Left edge, screen pixels.
        pub x: i32,
        /// Top edge, screen pixels.
        pub y: i32,
        /// Width, pixels.
        pub width: i32,
        /// Height, pixels.
        pub height: i32,
    }

    // What the enumeration callback needs, and where it puts the answer.
    struct SearchState {
        target: RECT,
        tolerance: i32,
        found: Option<HWND>,
    }

    // A C callback (`extern "system"` = WINAPI calling convention), called once per
    // window. LPARAM is the usual "void* user data": cast back to our struct.
    // Returning false stops the enumeration.
    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = unsafe { &mut *(lparam.0 as *mut SearchState) };
        if unsafe { !IsWindowVisible(hwnd).as_bool() } {
            return true.into();
        }
        let mut rect = RECT::default();
        if unsafe { GetWindowRect(hwnd, &mut rect) }.is_err() {
            return true.into();
        }
        let close = |a: i32, b: i32| (a - b).abs() <= state.tolerance;
        if close(rect.left, state.target.left)
            && close(rect.top, state.target.top)
            && close(rect.right, state.target.right)
            && close(rect.bottom, state.target.bottom)
        {
            state.found = Some(hwnd);
            return false.into(); // stop enumerating
        }
        true.into()
    }

    /// Finds a visible top-level window whose screen rect matches the
    /// given bounds within `tolerance` pixels (browser chrome/DPI
    /// rounding means an exact match is unreliable).
    // `Option<HWND>` instead of a NULL handle.
/// Finds a visible top-level window whose screen rectangle matches
/// `bounds` within `tolerance` pixels.
///
/// Matching by bounds is what a browser extension client can offer (it has
/// no native window handle); DPI scaling and browser chrome mean an exact
/// match is unreliable, hence the tolerance. Returns `None` if no visible
/// top-level window matches.
    pub fn find_window_by_bounds(bounds: &Bounds, tolerance: i32) -> Option<HWND> {
        let target = RECT {
            left: bounds.x,
            top: bounds.y,
            right: bounds.x + bounds.width,
            bottom: bounds.y + bounds.height,
        };
        let mut state = SearchState { target, tolerance, found: None };
        unsafe {
            // `&mut state as *mut _ as isize`: reference -> raw pointer -> integer, to
            // squeeze it through LPARAM.
            let _ = EnumWindows(Some(enum_proc), LPARAM(&mut state as *mut _ as isize));
        }
        state.found
    }

/// Excludes `hwnd` from screen capture and recording (`WDA_EXCLUDEFROMCAPTURE`).
///
/// Windows only applies this to the calling process's own windows (same
/// session is not enough), so it works for the agent's own protected-viewer
/// window, not for a browser launched by someone else.
///
/// # Errors
/// `Err` if the window cannot be accessed or the affinity cannot be set.
    pub fn protect(hwnd: HWND) -> windows::core::Result<()> {
        unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) }
    }

/// Restores `hwnd` to normal capture (`WDA_NONE`).
///
/// # Errors
/// `Err` if the window cannot be accessed or the affinity cannot be set.
    pub fn unprotect(hwnd: HWND) -> windows::core::Result<()> {
        unsafe { SetWindowDisplayAffinity(hwnd, WDA_NONE) }
    }

/// Reads back the window's current display affinity, so a caller can verify
/// that `protect` actually took effect before showing anything.
///
/// # Errors
/// `Err` if the window cannot be accessed.
    pub fn current_affinity(hwnd: HWND) -> windows::core::Result<u32> {
        let mut affinity = 0u32;
        unsafe { GetWindowDisplayAffinity(hwnd, &mut affinity)? };
        Ok(affinity)
    }

/// Returns the window's on-screen rectangle.
///
/// # Errors
/// `Err` if the window cannot be accessed.
    pub fn window_rect(hwnd: HWND) -> windows::core::Result<RECT> {
        let mut rect = RECT::default();
        unsafe { GetWindowRect(hwnd, &mut rect)? };
        Ok(rect)
    }
}

// Re-export the module's items, so callers write capture::protect.
#[cfg(windows)]
pub use windows_impl::*;

#[cfg(test)]
#[cfg(windows)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, RegisterClassW, WNDCLASSW,
        WDA_EXCLUDEFROMCAPTURE, WDA_NONE, WS_OVERLAPPEDWINDOW, WS_VISIBLE,
    };
    use windows::core::PCWSTR;

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    // The smallest possible window procedure, for the test's own window.
    unsafe extern "system" fn wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: windows::Win32::Foundation::WPARAM,
        lparam: windows::Win32::Foundation::LPARAM,
    ) -> windows::Win32::Foundation::LRESULT {
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    // End-to-end against a window this test process actually owns: create
    // it, find it again purely by its on-screen bounds (the same
    // mechanism the real agent uses for a browser window, since an
    // extension can only report bounds, never an HWND), then exercise
    // protect/unprotect through that *found* handle - not the original -
    // to prove the matching, not just the API call, actually works.
    #[test]
    fn find_by_bounds_then_protect_roundtrip() {
        unsafe {
            let class_name = to_wide("RudrmAgentCaptureTestWindow");
            let hinstance = GetModuleHandleW(PCWSTR::null()).unwrap();
            let wc = WNDCLASSW {
                lpfnWndProc: Some(wndproc),
                hInstance: hinstance.into(),
                lpszClassName: PCWSTR(class_name.as_ptr()),
                ..Default::default()
            };
            RegisterClassW(&wc);

            let title = to_wide("rudrm-agent capture test");
            let hwnd = CreateWindowExW(
                Default::default(),
                PCWSTR(class_name.as_ptr()),
                PCWSTR(title.as_ptr()),
                WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                100,
                100,
                400,
                300,
                None,
                None,
                Some(hinstance.into()),
                None,
            )
            .unwrap();

            let rect = window_rect(hwnd).unwrap();
            let bounds = Bounds {
                x: rect.left,
                y: rect.top,
                width: rect.right - rect.left,
                height: rect.bottom - rect.top,
            };

            let found = find_window_by_bounds(&bounds, 2).expect("window not found by bounds");
            assert_eq!(found.0, hwnd.0, "found the wrong window");

            assert_eq!(current_affinity(found).unwrap(), WDA_NONE.0);
            protect(found).unwrap();
            assert_eq!(current_affinity(found).unwrap(), WDA_EXCLUDEFROMCAPTURE.0);
            unprotect(found).unwrap();
            assert_eq!(current_affinity(found).unwrap(), WDA_NONE.0);

            DestroyWindow(hwnd).unwrap();
        }
    }
}
