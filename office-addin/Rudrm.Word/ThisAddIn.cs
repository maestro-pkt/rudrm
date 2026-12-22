// RUDRM Word add-in entry point (plan.md §7, milestone 7). Wires Word's
// application events to ClipManager, which does the actual protection.
// All crypto and every server call stay in rudrm-agent; this add-in talks to
// it over the named pipe (Rudrm.Office.AgentClient).
using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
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
    /// cancelled closed (fail shut).
    /// </remarks>
    public partial class ThisAddIn
    {
        /// <summary>The named-pipe client to rudrm-agent, shared by all documents.</summary>
        internal AgentClient Agent { get; private set; }
        /// <summary>Owns every protected region in every open document.</summary>
        internal ClipManager Clips { get; private set; }
        private DrmRibbon _ribbon;
        private readonly List<CustomTaskPane> _panes = new List<CustomTaskPane>();

        protected override Microsoft.Office.Core.IRibbonExtensibility CreateRibbonExtensibilityObject()
        {
            _ribbon = new DrmRibbon();
            return _ribbon;
        }

#if DEBUG
        protected override object RequestComAddInAutomationService()
        {
            // Test-only scripting surface; see TestAutomation.cs for the gating.
            return RudrmTestAutomation.Enabled() ? new RudrmTestAutomation() : null;
        }
#endif

        private void ThisAddIn_Startup(object sender, EventArgs e)
        {
            Agent = new AgentClient();
            Clips = new ClipManager(Application, Agent);
            Clips.StateChanged += () => { if (_ribbon != null) _ribbon.Invalidate(); };

            // Every handler is guarded: an exception escaping into Word becomes a
            // modal dialog that blocks the user (and any automation) - log it instead.
            Application.DocumentOpen += doc => AddInLog.Guard("DocumentOpen", () => Clips.Attach(doc));
            ((Word.ApplicationEvents4_Event)Application).NewDocument +=
                doc => AddInLog.Guard("NewDocument", () => Clips.Attach(doc));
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

        private void ThisAddIn_Shutdown(object sender, EventArgs e)
        {
            Clips.Dispose();
            Agent.Dispose();
        }

        /// <summary>Show (or create) this window's "RUDRM clips" task pane.</summary>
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
        private void InternalStartup()
        {
            this.Startup += new System.EventHandler(ThisAddIn_Startup);
            this.Shutdown += new System.EventHandler(ThisAddIn_Shutdown);
        }

        #endregion
    }
}
