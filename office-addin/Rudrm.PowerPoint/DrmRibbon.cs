// Ribbon XML callbacks (DrmRibbon.xml), PowerPoint. Repurposed built-in
// commands get (control, ref cancelDefault): false lets PowerPoint run its
// own command, true swallows it. Repurposing also catches the shortcuts
// bound to the command (Ctrl+C, Ctrl+X, Ctrl+P, F12).
using System.IO;
using System.Runtime.InteropServices;
using Mso = Microsoft.Office.Core;
using PowerPoint = Microsoft.Office.Interop.PowerPoint;

namespace Rudrm.PowerPointAddIn
{
    /// <summary>
    /// Ribbon XML callbacks (DrmRibbon.xml), PowerPoint: repurposed
    /// Copy/Cut, Save As, and Print/Export commands, plus the pane button.
    /// </summary>
    /// <remarks>
    /// Setting cancelDefault = false lets PowerPoint run its own command;
    /// true swallows it. Repurposing also catches the shortcuts bound to the
    /// command (Ctrl+C, Ctrl+X, Ctrl+P, F12). PresentationBeforeSave does not
    /// say whether the user chose Save As, so Save As is repurposed here (and
    /// its backstage tab hidden while clips exist) to route through
    /// ClipManager.SaveStripped with the dialog choice intact.
    /// </remarks>
    [ComVisible(true)]
    public class DrmRibbon : Mso.IRibbonExtensibility
    {
        private Mso.IRibbonUI _ui;

        /// <summary>Returns the ribbon customization XML.</summary>
        public string GetCustomUI(string ribbonId)
        {
            using (var s = typeof(DrmRibbon).Assembly.GetManifestResourceStream("Rudrm.PowerPointAddIn.DrmRibbon.xml"))
            using (var r = new StreamReader(s))
            {
                return r.ReadToEnd();
            }
        }

        /// <summary>Captures the ribbon UI so it can be invalidated later.</summary>
        public void OnLoad(Mso.IRibbonUI ui)
        {
            _ui = ui;
        }

        /// <summary>Re-evaluate getVisible callbacks (backstage tabs).</summary>
        /// <remarks>Called when clip state changes (shown vs placeholder).</remarks>
        public void Invalidate()
        {
            if (_ui != null) _ui.Invalidate();
        }

        private static ClipManager Clips { get { return Globals.ThisAddIn.Clips; } }

        private static PowerPoint.Presentation ActiveOrNull()
        {
            try { return Globals.ThisAddIn.Application.ActivePresentation; }
            catch (COMException) { return null; }
        }

        private static PowerPoint.Selection SelectionOrNull()
        {
            try { return Globals.ThisAddIn.Application.ActiveWindow.Selection; }
            catch (COMException) { return null; }
        }

        /// <summary>Copy/Cut: blocked when the selection is or contains a protected region.</summary>
        /// <param name="control">The invoked ribbon control (Copy or Cut).</param>
        /// <param name="cancelDefault">Set true to swallow the built-in command.</param>
        public void OnCopyCut(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            cancelDefault = Clips.SelectionTouchesProtected(SelectionOrNull());
            if (cancelDefault) ClipManager.Blocked(control.Id == "Cut" ? "Cut" : "Copy");
        }

        /// <summary>
        /// Save As: while the presentation holds clips, take over the save
        /// (strip-save-restore) with the dialog shown, instead of PowerPoint's.
        /// </summary>
        /// <param name="control">The invoked ribbon control (FileSaveAs).</param>
        /// <param name="cancelDefault">Set true to swallow the built-in command.</param>
        public void OnSaveAs(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            var pres = ActiveOrNull();
            cancelDefault = pres != null && Clips.HasClips(pres);
            if (cancelDefault) Clips.SaveStripped(pres, true, null);
        }

        /// <summary>
        /// Print / export / screen clipping: blocked entirely while the
        /// presentation shows plaintext (backstage commands can't be
        /// repurposed selectively, so the tabs are hidden via getVisible).
        /// </summary>
        /// <param name="control">The invoked ribbon control.</param>
        /// <param name="cancelDefault">Set true to swallow the built-in command.</param>
        public void OnExport(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            var pres = ActiveOrNull();
            cancelDefault = pres != null && Clips.HasVisiblePlaintext(pres);
            if (cancelDefault) ClipManager.Blocked(control.Id == "ScreenClipping" ? "Screen clipping" : "Printing, sending and exporting");
        }

        /// <summary>Backstage Print/Export tabs are visible only when no plaintext shows.</summary>
        /// <param name="control">The ribbon control being queried.</param>
        /// <returns>True when there is no presentation, or none shows plaintext.</returns>
        public bool GetExportVisible(Mso.IRibbonControl control)
        {
            var pres = ActiveOrNull();
            return pres == null || !Clips.HasVisiblePlaintext(pres);
        }

        /// <summary>The backstage Save As tab is hidden while the presentation holds clips.</summary>
        /// <param name="control">The ribbon control being queried.</param>
        /// <returns>True when there is no presentation, or it holds no clips.</returns>
        public bool GetSaveAsVisible(Mso.IRibbonControl control)
        {
            var pres = ActiveOrNull();
            return pres == null || !Clips.HasClips(pres);
        }

        /// <summary>Open the "RUDRM clips" task pane for the active window.</summary>
        /// <param name="control">The pane button.</param>
        public void OnShowPending(Mso.IRibbonControl control)
        {
            Globals.ThisAddIn.ShowPendingPane();
        }

        /// <summary>Re-run every clip's lease check in the active presentation now.</summary>
        /// <param name="control">The revalidate button.</param>
        public void OnRevalidate(Mso.IRibbonControl control)
        {
            var pres = ActiveOrNull();
            if (pres != null) Clips.Revalidate(pres);
        }
    }
}
