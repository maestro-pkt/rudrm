// Append-only diagnostic log at %TEMP%\rudrm-word.log. An exception escaping
// a Word event handler otherwise becomes a modal VSTO dialog (or vanishes),
// which is how the first real run's reopen failure hid itself. Never logs
// plaintext or package contents - only where and what failed.
using System;
using System.IO;

namespace Rudrm.WordAddIn
{
    /// <summary>
    /// Append-only diagnostic log at <c>%TEMP%\rudrm-word.log</c>, so a failure
    /// inside a Word event handler is visible instead of a modal VSTO dialog.
    /// </summary>
    /// <remarks>
    /// Never logs plaintext or package contents - only where and what failed.
    /// Called by: ThisAddIn and ClipManager.
    /// </remarks>
    internal static class AddInLog
    {
        /// <summary>The log file's path.</summary>
        /// <remarks>Called by: Write().</remarks>
        public static readonly string FilePath = Path.Combine(Path.GetTempPath(), "rudrm-word.log");

        /// <summary>Append one timestamped line; I/O failures are swallowed.</summary>
        /// <param name="message">The line to write (no plaintext).</param>
        /// <remarks>Called by: Error(), and ThisAddIn_Startup().</remarks>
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
        /// ClipManager.OnUi().</remarks>
        public static void Error(string where, Exception e)
        {
            Write("ERROR in " + where + ": " + e.GetType().Name + ": " + e.Message + Environment.NewLine + e.StackTrace);
        }

        /// <summary>Run an event handler body; log instead of letting it escape to Word.</summary>
        /// <param name="where">Label for the log entry.</param>
        /// <param name="action">The handler body to guard.</param>
        /// <remarks>Called by: the event handlers in ThisAddIn_Startup(), and ClipManager's
        /// settings timer and TryRevert().</remarks>
        public static void Guard(string where, Action action)
        {
            try { action(); }
            catch (Exception e) { Error(where, e); }
        }
    }
}
