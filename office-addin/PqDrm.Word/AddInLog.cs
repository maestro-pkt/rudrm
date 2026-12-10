// Append-only diagnostic log at %TEMP%\pqdrm-word.log. An exception escaping
// a Word event handler otherwise becomes a modal VSTO dialog (or vanishes),
// which is how the first real run's reopen failure hid itself. Never logs
// plaintext or package contents - only where and what failed.
using System;
using System.IO;

namespace PqDrm.WordAddIn
{
    internal static class AddInLog
    {
        public static readonly string FilePath = Path.Combine(Path.GetTempPath(), "pqdrm-word.log");

        public static void Write(string message)
        {
            try
            {
                File.AppendAllText(FilePath, DateTime.Now.ToString("o") + " " + message + Environment.NewLine);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        public static void Error(string where, Exception e)
        {
            Write("ERROR in " + where + ": " + e.GetType().Name + ": " + e.Message + Environment.NewLine + e.StackTrace);
        }

        /// <summary>Run an event handler body; log instead of letting it escape to Word.</summary>
        public static void Guard(string where, Action action)
        {
            try { action(); }
            catch (Exception e) { Error(where, e); }
        }
    }
}
