// RUDRM Outlook add-in (site/history/outlook-clip-design.md). Read-only: it
// finds the clip markers in the message the person is looking at and shows them
// in ProtectedClipForm (Rudrm.Office.Core), a window of its own. It never writes
// to a message, so Outlook has no plaintext to save or sync.

using System;
using System.Collections.Generic;
using System.IO;
using System.Windows.Forms;
using Rudrm.Office;
using Mso = Microsoft.Office.Core;
using Outlook = Microsoft.Office.Interop.Outlook;

namespace Rudrm.OutlookAddIn
{
    public partial class ThisAddIn
    {
        private AgentClient _agent;
        private ProtectedClipForm _window;
        private string _shown; // the references in _window

        private void ThisAddIn_Startup(object sender, EventArgs e)
        {
            _agent = new AgentClient();
            Log("add-in started");
        }

        /// <summary>Show the protected content of the message in an Explorer or Inspector.</summary>
        internal void ShowProtected(object context)
        {
            try
            {
                var references = ClipReference.Find(BodyOf(context));
                if (references.Count == 0)
                {
                    MessageBox.Show("This message has no RUDRM protected content.", "RUDRM");
                    return;
                }
                var key = string.Join(" ", references);
                if (_window != null && !_window.IsDisposed)
                {
                    if (key == _shown) { _window.Activate(); return; }
                    _window.Close();
                }
                _shown = key;
                _window = new ProtectedClipForm(_agent, references);
                _window.Show();
                _window.Activate();
            }
            catch (Exception ex)
            {
                // Includes a window that can't be excluded from capture: nothing is shown.
                Log("ShowProtected: " + ex.GetType().Name + ": " + ex.Message);
                MessageBox.Show("RUDRM couldn't show the protected content: " + ex.Message, "RUDRM");
            }
        }

        private static string BodyOf(object context)
        {
            var inspector = context as Outlook.Inspector;
            var explorer = context as Outlook.Explorer;
            object item = null;
            if (inspector != null) item = inspector.CurrentItem;
            else if (explorer != null && explorer.Selection.Count > 0) item = explorer.Selection[1];
            var mail = item as Outlook.MailItem;
            return mail == null ? null : mail.Body;
        }

        // Never plaintext or references' content: type and message only.
        private static void Log(string message)
        {
            try
            {
                File.AppendAllText(Path.Combine(Path.GetTempPath(), "rudrm-outlook.log"),
                    DateTime.Now.ToString("o") + " " + message + Environment.NewLine);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        protected override Mso.IRibbonExtensibility CreateRibbonExtensibilityObject()
        {
            return new DrmRibbon();
        }

        #region VSTO generated code

        private void InternalStartup()
        {
            Startup += ThisAddIn_Startup;
        }

        #endregion
    }
}
