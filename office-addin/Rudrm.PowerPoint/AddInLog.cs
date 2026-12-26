// Append-only diagnostic log at %TEMP%\rudrm-powerpoint.log. An exception escaping
// an Office event handler otherwise becomes a modal VSTO dialog (or vanishes),
// which is how the first real Word run's reopen failure hid itself. Never logs
// plaintext or package contents - only where and what failed.
using System;
using System.IO;

namespace Rudrm.PowerPointAddIn
{
    /// <summary>
    /// Append-only diagnostic log at <c>%TEMP%\rudrm-powerpoint.log</c>, so a
    /// failure inside a PowerPoint event handler is visible instead of a modal
    /// VSTO dialog.
    /// </summary>
    /// <remarks>
    /// Never logs plaintext or package contents - only where and what failed.
    /// Called by: ThisAddIn and ClipManager.
    /// </remarks>
    internal static class AddInLog
    {
        /// <summary>The log file's path.</summary>
        /// <remarks>Called by: Write().</remarks>
        public static readonly string FilePath = Path.Combine(Path.GetTempPath(), "rudrm-powerpoint.log");

        /// <summary>Append one timestamped line; I/O failures are swallowed.</summary>
        /// <param name="message">The line to write (no plaintext).</param>
        /// <remarks>Called by: Error(), ThisAddIn_Startup(), and ClipManager's guard and
        /// UpdateCapture().</remarks>
        public static void Write(string message)
        {
            try
            {
                File.AppendAllText(FilePath, DateTime.Now.ToString("o") + " " + message + Environment.NewLine);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        /// <summary>Log an exception with its stack trace.</summary>
        /// <param name="where">Which handler/step failed.</param>
        /// <param name="e">The exception (type and message only, never content).</param>
        /// <remarks>Called by: Guard(), the event handlers in ThisAddIn_Startup(), and
        /// ClipManager's OnUi() and SaveStripped().</remarks>
        public static void Error(string where, Exception e)
        {
            Write("ERROR in " + where + ": " + e.GetType().Name + ": " + e.Message + Environment.NewLine + e.StackTrace);
        }

        /// <summary>Run an event handler body; log instead of letting it escape to PowerPoint.</summary>
        /// <param name="where">Label for the log entry.</param>
        /// <param name="action">The handler body to guard.</param>
        /// <remarks>Called by: the event handlers in ThisAddIn_Startup(), and ClipManager's guard
        /// timer, HideAll() and OnBeforeSave().</remarks>
        public static void Guard(string where, Action action)
        {
            try { action(); }
            catch (Exception e) { Error(where, e); }
        }
    }
}
