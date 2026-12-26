// plan.md §7 "Capture: ... sets WDA_EXCLUDEFROMCAPTURE on the Word/
// PowerPoint window while protected content is present."
//
// Done here, in-process, rather than by rudrm-agent as plan.md says:
// milestone 6 found that SetWindowDisplayAffinity fails with
// ERROR_ACCESS_DENIED on a window owned by another process (CLAUDE.md
// "Tier E device attestation", finding 2). The add-in runs inside
// WINWORD.EXE / POWERPNT.EXE, so it owns the window and the call succeeds -
// the agent never could.
//
// Limits, honestly: blocks the OS capture APIs (Print Screen, Snipping
// Tool, OBS/Teams window or display capture, which see black). Does not
// stop a phone camera or kernel-level capture.
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

namespace Rudrm.Office
{
    /// <summary>
    /// Screen-capture exclusion for this process's own windows
    /// (<c>SetWindowDisplayAffinity</c> with <c>WDA_EXCLUDEFROMCAPTURE</c>).
    /// </summary>
    /// <remarks>
    /// In-process by necessity: Windows applies display affinity only to the
    /// calling process's own windows, so rudrm-agent (another process) could
    /// never protect Word/PowerPoint windows. The add-in runs inside
    /// WINWORD.EXE / POWERPNT.EXE, so it can. Blocks OS capture APIs
    /// (Print Screen, Snipping Tool, OBS/Teams window or display capture,
    /// which see black); not a phone camera or kernel-level capture.
    /// Called by: both ClipManager classes, ProtectedClipForm, PowerPoint's TestAutomation, and
    /// EmailClipTests.
    /// </remarks>
    public static class CaptureExclusion
    {
        /// <summary>Windows' value for "captured like any window".</summary>
        private const uint WDA_NONE = 0x0;
        /// <summary>Windows' value for "left out of screen captures".</summary>
        private const uint WDA_EXCLUDEFROMCAPTURE = 0x11; // Windows 10 2004+

        /// <summary>
        /// Windows: sets whether a window appears in captures. A window handle (hWnd) is the number
        /// Windows knows a window by; .NET keeps it in an IntPtr.
        /// </summary>
        /// <remarks>Called by: Set() and SetProcessWindows().</remarks>
        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

        /// <summary>Windows: reads what SetWindowDisplayAffinity set.</summary>
        /// <remarks>Called by: IsProtected().</remarks>
        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool GetWindowDisplayAffinity(IntPtr hWnd, out uint pdwAffinity);

        /// <summary>Exclude one window owned by this process from screen capture.</summary>
        /// <param name="hwnd">The window to protect (must belong to this process).</param>
        /// <exception cref="Win32Exception">Windows refused, so the window can still be
        /// captured.</exception>
        /// <remarks>Called by: UpdateCapture() in Word's ClipManager, and
        /// ProtectedClipForm.OnHandleCreated().</remarks>
        public static void Protect(IntPtr hwnd)
        {
            Set(hwnd, WDA_EXCLUDEFROMCAPTURE);
        }

        /// <summary>Remove capture exclusion from one window.</summary>
        /// <param name="hwnd">The window to unprotect.</param>
        /// <exception cref="Win32Exception">Windows refused.</exception>
        /// <remarks>Called by: UpdateCapture() in Word's ClipManager.</remarks>
        public static void Unprotect(IntPtr hwnd)
        {
            Set(hwnd, WDA_NONE);
        }

        /// <summary>True when the window currently has capture exclusion set.</summary>
        /// <param name="hwnd">The window to check.</param>
        /// <returns>True if <c>WDA_EXCLUDEFROMCAPTURE</c> is set.</returns>
        /// <remarks>Called by: SetProcessWindows(), DescribeProcessWindows(), and
        /// EmailClipTests.</remarks>
        public static bool IsProtected(IntPtr hwnd)
        {
            uint affinity;
            return GetWindowDisplayAffinity(hwnd, out affinity) && affinity == WDA_EXCLUDEFROMCAPTURE;
        }

        /// <summary>
        /// The shape of the function EnumWindows calls for each window; returning true asks for the
        /// next one.
        /// </summary>
        private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

        /// <summary>
        /// Windows: calls <c>callback</c> once for every top-level window on the desktop.
        /// </summary>
        /// <remarks>Called by: SetProcessWindows() and DescribeProcessWindows().</remarks>
        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

        /// <summary>Windows: tells which process a window belongs to.</summary>
        /// <remarks>Called by: SetProcessWindows() and DescribeProcessWindows().</remarks>
        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);

        /// <summary>Windows: true unless the window is hidden.</summary>
        /// <remarks>Called by: SetProcessWindows() and DescribeProcessWindows().</remarks>
        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hwnd);

        /// <summary>
        /// Set or clear capture exclusion on every visible top-level window of
        /// this process. PowerPoint shows protected text in more than the
        /// document window: the slide show and presenter view are separate
        /// top-level windows (plan.md §7 "This includes the PowerPoint slideshow
        /// window and presenter view"), and they come and go, so callers re-run
        /// this whenever windows may have changed. Returns how many windows
        /// failed (each is still attempted).
        /// </summary>
        /// <param name="protect">True to exclude the windows from capture, false to allow it
        /// again.</param>
        /// <returns>The number of windows that could not be changed.</returns>
        /// <remarks>Called by: UpdateCapture() and Dispose() in PowerPoint's ClipManager.</remarks>
        public static int SetProcessWindows(bool protect)
        {
            uint self = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
            var failures = 0;
            EnumWindows((hwnd, _) =>
            {
                uint pid;
                GetWindowThreadProcessId(hwnd, out pid);
                // Skip other programs' windows, hidden ones, and those already as wanted.
                if (pid != self || !IsWindowVisible(hwnd)) return true;
                if (IsProtected(hwnd) == protect) return true;
                if (!SetWindowDisplayAffinity(hwnd, protect ? WDA_EXCLUDEFROMCAPTURE : WDA_NONE)) failures++;
                return true;
            }, IntPtr.Zero);
            return failures;
        }

        /// <summary>"protected/visible" for this process's visible top-level windows (tests).</summary>
        /// <remarks>Called by: CaptureState() in PowerPoint's TestAutomation, for
        /// tests/manual/ppt-phase7.ps1.</remarks>
        public static string DescribeProcessWindows()
        {
            uint self = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
            int visible = 0, protectedCount = 0;
            EnumWindows((hwnd, _) =>
            {
                uint pid;
                GetWindowThreadProcessId(hwnd, out pid);
                if (pid != self || !IsWindowVisible(hwnd)) return true;
                visible++;
                if (IsProtected(hwnd)) protectedCount++;
                return true;
            }, IntPtr.Zero);
            return protectedCount + "/" + visible;
        }

        /// <summary>Sets one window's display affinity, and throws if that fails.</summary>
        /// <param name="hwnd">The window; must belong to this process.</param>
        /// <param name="affinity">One of the WDA_ values.</param>
        /// <exception cref="Win32Exception">Windows refused.</exception>
        /// <remarks>Called by: Protect() and Unprotect().</remarks>
        private static void Set(IntPtr hwnd, uint affinity)
        {
            if (hwnd == IntPtr.Zero) throw new ArgumentException("no window handle");
            if (!SetWindowDisplayAffinity(hwnd, affinity))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }
        }
    }
}
