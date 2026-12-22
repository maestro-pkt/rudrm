// RUDRM PowerPoint add-in entry point (plan.md §7, milestone 7). Wires
// PowerPoint's application events to ClipManager. All crypto and every
// server call stay in rudrm-agent, reached over the named pipe.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using Microsoft.Office.Tools;
using Rudrm.Office;
using PowerPoint = Microsoft.Office.Interop.PowerPoint;

namespace Rudrm.PowerPointAddIn
{
    /// <summary>
    /// PowerPoint add-in entry point. Wires PowerPoint's application events to
    /// <see cref="ClipManager"/> and owns the shared agent client.
    /// </summary>
    /// <remarks>
    /// All crypto and every server call stay in rudrm-agent, reached over the
    /// named pipe. Picture temp leftovers from a crash are swept at startup
    /// (PictureTempFile); every handler is guarded so failures log instead of
    /// becoming a modal dialog, and a failed save takeover cancels closed.
    /// </remarks>
    public partial class ThisAddIn
    {
        /// <summary>The named-pipe client to rudrm-agent, shared by all presentations.</summary>
        internal AgentClient Agent { get; private set; }
        /// <summary>Owns every protected region in every open presentation.</summary>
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
            return RudrmTestAutomation.Enabled() ? new RudrmTestAutomation() : null;
        }
#endif

        private void ThisAddIn_Startup(object sender, EventArgs e)
        {
            PictureTempFile.Sweep(); // a crash can leave a picture file behind
            Agent = new AgentClient();
            Clips = new ClipManager(Application, Agent);
            Clips.StateChanged += () => { if (_ribbon != null) _ribbon.Invalidate(); };

            // Guarded: an exception escaping into PowerPoint becomes a modal dialog.
            Application.AfterPresentationOpen += p => AddInLog.Guard("AfterPresentationOpen", () => Clips.Attach(p));
            Application.AfterNewPresentation += p => AddInLog.Guard("AfterNewPresentation", () => Clips.Attach(p));
            Application.PresentationBeforeSave += (PowerPoint.Presentation p, ref bool cancel) =>
            {
                try { Clips.OnBeforeSave(p, ref cancel); }
                catch (Exception ex)
                {
                    cancel = Clips.HasClips(p); // fail closed
                    AddInLog.Error("PresentationBeforeSave", ex);
                }
            };
            Application.PresentationBeforeClose += (PowerPoint.Presentation p, ref bool cancel) =>
            {
                try { Clips.OnBeforeClose(p, ref cancel); }
                catch (Exception ex) { AddInLog.Error("PresentationBeforeClose", ex); }
            };
            Application.WindowSelectionChange += sel => AddInLog.Guard("WindowSelectionChange", () => Clips.OnSelectionChange(sel));
            Application.WindowActivate += (p, w) => { if (_ribbon != null) _ribbon.Invalidate(); };

            foreach (PowerPoint.Presentation p in Application.Presentations)
            {
                AddInLog.Guard("startup attach", () => Clips.Attach(p));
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
            PowerPoint.DocumentWindow window;
            try { window = Application.ActiveWindow; }
            catch (COMException) { return; }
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

        private void InternalStartup()
        {
            this.Startup += new System.EventHandler(ThisAddIn_Startup);
            this.Shutdown += new System.EventHandler(ThisAddIn_Shutdown);
        }

        #endregion
    }
}
