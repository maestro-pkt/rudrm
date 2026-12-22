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
    /// </remarks>
    public static class CaptureExclusion
    {
        private const uint WDA_NONE = 0x0;
        private const uint WDA_EXCLUDEFROMCAPTURE = 0x11; // Windows 10 2004+

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool GetWindowDisplayAffinity(IntPtr hWnd, out uint pdwAffinity);

        /// <summary>Exclude one window owned by this process from screen capture.</summary>
        /// <param name="hwnd">The window to protect (must belong to this process).</param>
        public static void Protect(IntPtr hwnd)
        {
            Set(hwnd, WDA_EXCLUDEFROMCAPTURE);
        }

        /// <summary>Remove capture exclusion from one window.</summary>
        /// <param name="hwnd">The window to unprotect.</param>
        public static void Unprotect(IntPtr hwnd)
        {
            Set(hwnd, WDA_NONE);
        }

        /// <summary>True when the window currently has capture exclusion set.</summary>
        /// <param name="hwnd">The window to check.</param>
        /// <returns>True if <c>WDA_EXCLUDEFROMCAPTURE</c> is set.</returns>
        public static bool IsProtected(IntPtr hwnd)
        {
            uint affinity;
            return GetWindowDisplayAffinity(hwnd, out affinity) && affinity == WDA_EXCLUDEFROMCAPTURE;
        }

        private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);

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
        public static int SetProcessWindows(bool protect)
        {
            uint self = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
            var failures = 0;
            EnumWindows((hwnd, _) =>
            {
                uint pid;
                GetWindowThreadProcessId(hwnd, out pid);
                if (pid != self || !IsWindowVisible(hwnd)) return true;
                if (IsProtected(hwnd) == protect) return true;
                if (!SetWindowDisplayAffinity(hwnd, protect ? WDA_EXCLUDEFROMCAPTURE : WDA_NONE)) failures++;
                return true;
            }, IntPtr.Zero);
            return failures;
        }

        /// <summary>"protected/visible" for this process's visible top-level windows (tests).</summary>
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
