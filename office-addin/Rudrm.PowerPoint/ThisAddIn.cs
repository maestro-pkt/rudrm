// RUDRM PowerPoint add-in entry point (plan.md §7, milestone 7). Wires
// PowerPoint's application events to ClipManager. All crypto and every
// server call stay in rudrm-agent, reached over the named pipe.
//
// VSTO (Visual Studio Tools for Office) is what loads this .NET add-in into PowerPoint.
// PowerPoint itself is driven through COM, Windows' way for programs to call each other's
// objects; the "Interop" classes are .NET stand-ins for its objects, and a call PowerPoint
// refuses throws COMException. "partial" because VSTO generates the rest of the class in
// ThisAddIn.Designer.cs.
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
    /// Called by: VSTO, which makes one when PowerPoint starts; reached elsewhere as
    /// Globals.ThisAddIn.
    /// </remarks>
    public partial class ThisAddIn
    {
        /// <summary>The named-pipe client to rudrm-agent, shared by all presentations.</summary>
        /// <remarks>Called by: TestAutomation; set in ThisAddIn_Startup().</remarks>
        internal AgentClient Agent { get; private set; }
        /// <summary>Owns every protected region in every open presentation.</summary>
        /// <remarks>Called by: DrmRibbon and TestAutomation; set in ThisAddIn_Startup().</remarks>
        internal ClipManager Clips { get; private set; }
        /// <summary>Our ribbon tab; null until PowerPoint asks for it.</summary>
        private DrmRibbon _ribbon;
        /// <summary>The task panes made so far, one per window.</summary>
        private readonly List<CustomTaskPane> _panes = new List<CustomTaskPane>();

        /// <summary>Gives PowerPoint the object that describes and serves our ribbon tab.</summary>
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
            return RudrmTestAutomation.Enabled() ? new RudrmTestAutomation() : null;
        }
#endif

        /// <summary>
        /// Makes the agent client and the clip manager, and connects PowerPoint's events to them.
        /// </summary>
        /// <param name="sender">Not used.</param>
        /// <param name="e">Not used.</param>
        /// <remarks>Called by: VSTO, when the add-in has loaded (hooked up in
        /// InternalStartup()).</remarks>
        private void ThisAddIn_Startup(object sender, EventArgs e)
        {
            PictureTempFile.Sweep(); // a crash can leave a picture file behind
            Agent = new AgentClient();
            Clips = new ClipManager(Application, Agent);
            Clips.StateChanged += () => { if (_ribbon != null) _ribbon.Invalidate(); };

            // Guarded: an exception escaping into PowerPoint becomes a modal dialog.
            Application.AfterPresentationOpen += p => AddInLog.Guard("AfterPresentationOpen", () => Clips.Attach(p));
            Application.AfterNewPresentation += p => AddInLog.Guard("AfterNewPresentation", () => Clips.Attach(p));
            // In PowerPoint's "Before" events, setting the "ref" parameter cancel to true stops the
            // operation.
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

            // Presentations opened before the add-in finished loading never raise
            // AfterPresentationOpen.
            foreach (PowerPoint.Presentation p in Application.Presentations)
            {
                AddInLog.Guard("startup attach", () => Clips.Attach(p));
            }
            AddInLog.Write("add-in started");
        }

        /// <summary>Forgets all clips, gives their leases back and closes the pipe.</summary>
        /// <param name="sender">Not used.</param>
        /// <param name="e">Not used.</param>
        /// <remarks>Called by: VSTO, when PowerPoint closes or unloads the add-in.</remarks>
        private void ThisAddIn_Shutdown(object sender, EventArgs e)
        {
            Clips.Dispose();
            Agent.Dispose();
        }

        /// <summary>Show (or create) this window's "RUDRM clips" task pane.</summary>
        /// <remarks>Called by: DrmRibbon.OnShowPending().</remarks>
        internal void ShowPendingPane()
        {
            PowerPoint.DocumentWindow window;
            try { window = Application.ActiveWindow; }
            // No window is open.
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

        /// <summary>
        /// Connects the two handlers above. The name and shape are what VSTO expects.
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
