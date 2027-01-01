// RUDRM Word add-in entry point (plan.md §7, milestone 7). Wires Word's
// application events to ClipManager, which does the actual protection.
// All crypto and every server call stay in rudrm-agent; this add-in talks to
// it over the named pipe (Rudrm.Office.AgentClient).
//
// VSTO (Visual Studio Tools for Office) is what loads this .NET add-in into Word. Word itself is
// driven through COM, Windows' way for programs to call each other's objects; the "Interop"
// classes are .NET stand-ins for Word's objects, and a call Word refuses throws COMException.
// "partial" because VSTO generates the rest of the class in ThisAddIn.Designer.cs.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Office.Tools;
using Rudrm.Office;
using Word = Microsoft.Office.Interop.Word;

namespace Rudrm.WordAddIn
{
    /// <summary>
    /// Word add-in entry point. Wires Word's application events to
    /// <see cref="ClipManager"/> and owns the shared agent client.
    /// </summary>
    /// <remarks>
    /// All crypto and every server call stay in rudrm-agent; this add-in only
    /// talks to it over the named pipe. Every event handler is guarded: an
    /// exception escaping into Word becomes a modal dialog, so failures are
    /// logged instead - and where Word would save plaintext, the save is
    /// canceled closed (fail shut).
    /// Called by: VSTO, which makes one when Word starts; reached elsewhere as Globals.ThisAddIn.
    /// </remarks>
    public partial class ThisAddIn
    {
        /// <summary>The named-pipe client to rudrm-agent, shared by all documents.</summary>
        /// <remarks>Called by: TestAutomation; set in ThisAddIn_Startup().</remarks>
        internal AgentClient Agent { get; private set; }
        /// <summary>Owns every protected region in every open document.</summary>
        /// <remarks>Called by: DrmRibbon and TestAutomation; set in ThisAddIn_Startup().</remarks>
        internal ClipManager Clips { get; private set; }
        /// <summary>Our ribbon tab; null until Word asks for it.</summary>
        private DrmRibbon _ribbon;
        internal Control SendUi { get { return _sendUi; } }
        private Control _sendUi; // made on Word's thread, to come back to it after sending
        private bool _sending;
        /// <summary>The task panes made so far, one per window.</summary>
        private readonly List<CustomTaskPane> _panes = new List<CustomTaskPane>();

        /// <summary>Gives Word the object that describes and serves our ribbon tab.</summary>
        /// <returns>A new DrmRibbon.</returns>
        /// <remarks>Called by: VSTO, while it loads the add-in, before
        /// ThisAddIn_Startup().</remarks>
        protected override Microsoft.Office.Core.IRibbonExtensibility CreateRibbonExtensibilityObject()
        {
            _ribbon = new DrmRibbon();
            return _ribbon;
        }

#if DEBUG
        /// <summary>
        /// Gives scripts the test automation object, in DEBUG builds with the registry switch on.
        /// </summary>
        /// <returns>The object, or null when it is off.</returns>
        /// <remarks>Called by: VSTO, while it loads the add-in.</remarks>
        protected override object RequestComAddInAutomationService()
        {
            // Test-only scripting surface; see TestAutomation.cs for the gating.
            return RudrmTestAutomation.Enabled() ? new RudrmTestAutomation() : null;
        }
#endif

        /// <summary>
        /// Makes the agent client and the clip manager, and connects Word's events to them.
        /// </summary>
        /// <param name="sender">Not used.</param>
        /// <param name="e">Not used.</param>
        /// <remarks>Called by: VSTO, when the add-in has loaded (hooked up in
        /// InternalStartup()).</remarks>
        private void ThisAddIn_Startup(object sender, EventArgs e)
        {
            _sendUi = new Control();
            _sendUi.CreateControl();
            Agent = new AgentClient();
            Clips = new ClipManager(Application, Agent);
            Clips.StateChanged += () => { if (_ribbon != null) _ribbon.Invalidate(); };

            // Every handler is guarded: an exception escaping into Word becomes a
            // modal dialog that blocks the user (and any automation) - log it instead.
            Application.DocumentOpen += doc => AddInLog.Guard("DocumentOpen", () => Clips.Attach(doc));
            // The cast is needed because Word also has a property called NewDocument.
            ((Word.ApplicationEvents4_Event)Application).NewDocument +=
                doc => AddInLog.Guard("NewDocument", () => Clips.Attach(doc));
            // In Word's "Before" events, setting the "ref" parameter cancel to true stops the
            // operation.
            Application.DocumentBeforeSave += (Word.Document doc, ref bool saveAsUi, ref bool cancel) =>
            {
                try { Clips.OnBeforeSave(doc, ref saveAsUi, ref cancel); }
                catch (Exception ex)
                {
                    // Fail closed: if we couldn't take over the save, don't let
                    // Word save what's on screen.
                    cancel = Clips.HasClips(doc);
                    AddInLog.Error("DocumentBeforeSave", ex);
                }
            };
            Application.DocumentBeforeClose += (Word.Document doc, ref bool cancel) =>
            {
                try { Clips.OnBeforeClose(doc, ref cancel); }
                catch (Exception ex) { AddInLog.Error("DocumentBeforeClose", ex); }
            };
            Application.DocumentBeforePrint += (Word.Document doc, ref bool cancel) =>
            {
                try { Clips.OnBeforePrint(doc, ref cancel); }
                catch (Exception ex)
                {
                    cancel = Clips.HasVisiblePlaintext(doc);
                    AddInLog.Error("DocumentBeforePrint", ex);
                }
            };
            // A picture's right-click menu has Save as Picture, Copy, Cut and Edit Alt Text; on
            // protected content there is no menu at all (selecting a picture selects it first).
            Application.WindowBeforeRightClick += (Word.Selection sel, ref bool cancel) =>
            {
                try { if (Clips.SelectionTouchesProtected(sel)) cancel = true; }
                catch (Exception ex)
                {
                    AddInLog.Error("WindowBeforeRightClick", ex);
                }
            };
            Application.WindowActivate += (doc, wn) => { if (_ribbon != null) _ribbon.Invalidate(); };

            // Documents opened before the add-in finished loading (e.g. Word
            // started by double-clicking a .docx) never raise DocumentOpen.
            foreach (Word.Document doc in Application.Documents)
            {
                AddInLog.Guard("startup attach", () => Clips.Attach(doc));
            }
            AddInLog.Write("add-in started");
        }

        /// <summary>Forgets all clips, gives their leases back and closes the pipe.</summary>
        /// <param name="sender">Not used.</param>
        /// <param name="e">Not used.</param>
        /// <remarks>Called by: VSTO, when Word closes or unloads the add-in.</remarks>
        private void ThisAddIn_Shutdown(object sender, EventArgs e)
        {
            Clips.Dispose();
            Agent.Dispose();
        }

        /// <summary>The "Send to RUDRM" button: the active document, with Word's dialogs.</summary>
        /// <remarks>Called by: DrmRibbon.OnSendToRudrm().</remarks>
        internal async void SendToRudrm()
        {
            if (_sending) return;
            _sending = true;
            try
            {
                Word.Document doc = null;
                try { doc = Application.ActiveDocument; }
                catch (COMException) { } // no document open
                await new SendDocument(Agent, _sendUi,
                    q => MessageBox.Show(q, "Send to RUDRM", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) == DialogResult.OK,
                    m => MessageBox.Show(m, "Send to RUDRM"),
                    url => System.Diagnostics.Process.Start(url)).Run(doc);
            }
            // async void: nothing above would see it.
            catch (Exception e) { AddInLog.Error("SendToRudrm", e); }
            finally { _sending = false; }
        }

        /// <summary>Show (or create) this window's "RUDRM clips" task pane.</summary>
        /// <remarks>Called by: DrmRibbon.OnShowPending().</remarks>
        internal void ShowPendingPane()
        {
            Word.Window window;
            try { window = Application.ActiveWindow; }
            catch (COMException) { return; } // no document window
            // Word task panes are per document window.
            var pane = _panes.FirstOrDefault(p => ClipManager.SameComObject(p.Window, window));
            if (pane == null)
            {
                pane = CustomTaskPanes.Add(new PendingClipsPane(Clips), "RUDRM clips", window);
                pane.Width = 360;
                _panes.Add(pane);
            }
            pane.Visible = true;
            ((PendingClipsPane)pane.Control).RefreshPending();
        }

        #region VSTO generated code

        /// <summary>
        /// Required method for Designer support - do not modify
        /// the contents of this method with the code editor.
        /// </summary>
        /// <remarks>Called by: VSTO's generated code in ThisAddIn.Designer.cs.</remarks>
        private void InternalStartup()
        {
            this.Startup += new System.EventHandler(ThisAddIn_Startup);
            this.Shutdown += new System.EventHandler(ThisAddIn_Shutdown);
        }

        #endregion
    }
}
