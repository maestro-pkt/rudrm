// RUDRM Outlook add-in (site/history/outlook-clip-design.md). Read-only: it
// finds the clip markers in the message the person is looking at and shows them
// in ProtectedClipForm (Rudrm.Office.Core), a window of its own. It never writes
// to a message, so Outlook has no plaintext to save or sync.
//
// VSTO (Visual Studio Tools for Office) is what loads this .NET add-in into Outlook. "partial"
// because VSTO generates the rest of the class in ThisAddIn.Designer.cs. In Outlook an Explorer
// is the main window with the message list, and an Inspector is a window with one open message.

using System;
using System.Collections.Generic;
using System.IO;
using System.Windows.Forms;
using Rudrm.Office;
using Mso = Microsoft.Office.Core;
using Outlook = Microsoft.Office.Interop.Outlook;

namespace Rudrm.OutlookAddIn
{
    /// <summary>
    /// Outlook add-in entry point: owns the agent client and the one window that shows clips.
    /// </summary>
    /// <remarks>Called by: VSTO, which makes one when Outlook starts; reached elsewhere as
    /// Globals.ThisAddIn.</remarks>
    public partial class ThisAddIn
    {
        /// <summary>The named-pipe client to rudrm-agent.</summary>
        private AgentClient _agent;
        /// <summary>The window last opened; it may have been closed since.</summary>
        private ProtectedClipForm _window;
        private string _shown; // the references in _window

        /// <summary>
        /// Makes the agent client. It connects only when a clip is first asked for.
        /// </summary>
        /// <param name="sender">Not used.</param>
        /// <param name="e">Not used.</param>
        /// <remarks>Called by: VSTO, when the add-in has loaded (hooked up in
        /// InternalStartup()).</remarks>
        private void ThisAddIn_Startup(object sender, EventArgs e)
        {
            _agent = new AgentClient();
            Log("add-in started");
        }

        /// <summary>Show the protected content of the message in an Explorer or Inspector.</summary>
        /// <param name="context">The Explorer or Inspector the button was clicked in.</param>
        /// <remarks>Called by: DrmRibbon.OnShow().</remarks>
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
                // One window at a time: the same message again brings it to the front, another
                // replaces it.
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

        /// <summary>The plain text of the message in front.</summary>
        /// <param name="context">The Explorer or Inspector the button was clicked in.</param>
        /// <returns>The text, or null when nothing is selected or it isn't an email.</returns>
        /// <remarks>Called by: ShowProtected().</remarks>
        private static string BodyOf(object context)
        {
            var inspector = context as Outlook.Inspector;
            var explorer = context as Outlook.Explorer;
            object item = null;
            if (inspector != null) item = inspector.CurrentItem;
            // Office collections count from 1.
            else if (explorer != null && explorer.Selection.Count > 0) item = explorer.Selection[1];
            var mail = item as Outlook.MailItem;
            return mail == null ? null : mail.Body;
        }

        /// <summary>Adds one line to %TEMP%\rudrm-outlook.log; a failure to write is ignored.</summary>
        /// <param name="message">Never plaintext or references' content: type and message only.</param>
        /// <remarks>Called by: ThisAddIn_Startup() and ShowProtected().</remarks>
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

        /// <summary>Gives Outlook the object that describes and serves our ribbon tab.</summary>
        /// <returns>A new DrmRibbon.</returns>
        /// <remarks>Called by: VSTO, while it loads the add-in.</remarks>
        protected override Mso.IRibbonExtensibility CreateRibbonExtensibilityObject()
        {
            return new DrmRibbon();
        }

        #region VSTO generated code

        /// <summary>
        /// Connects the startup handler. The name and shape are what VSTO expects.
        /// </summary>
        /// <remarks>Called by: VSTO's generated code in ThisAddIn.Designer.cs.</remarks>
        private void InternalStartup()
        {
            Startup += ThisAddIn_Startup;
        }

        #endregion
    }
}
