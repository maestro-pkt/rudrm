// Ribbon XML callbacks (DrmRibbon.xml), PowerPoint. Repurposed built-in
// commands get (control, ref cancelDefault): false lets PowerPoint run its
// own command, true swallows it. Repurposing also catches the shortcuts
// bound to the command (Ctrl+C, Ctrl+X, Ctrl+P, F12).
//
// PowerPoint finds these methods by the names written in DrmRibbon.xml (onAction, getVisible),
// through COM; that is why the class is [ComVisible] and its methods are public. A renamed method
// breaks its button without a compiler error.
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
    /// Called by: ThisAddIn.CreateRibbonExtensibilityObject().
    /// </remarks>
    [ComVisible(true)]
    public class DrmRibbon : Mso.IRibbonExtensibility
    {
        /// <summary>PowerPoint's handle on our ribbon; null until OnLoad().</summary>
        private Mso.IRibbonUI _ui;

        /// <summary>Returns the ribbon customization XML.</summary>
        /// <param name="ribbonId">Which window's ribbon PowerPoint asks about; it has only
        /// one.</param>
        /// <returns>The text of DrmRibbon.xml, which is built into the DLL.</returns>
        /// <remarks>Called by: PowerPoint, once when it loads the add-in.</remarks>
        public string GetCustomUI(string ribbonId)
        {
            using (var s = typeof(DrmRibbon).Assembly.GetManifestResourceStream("Rudrm.PowerPointAddIn.DrmRibbon.xml"))
            using (var r = new StreamReader(s))
            {
                return r.ReadToEnd();
            }
        }

        /// <summary>Captures the ribbon UI so it can be invalidated later.</summary>
        /// <param name="ui">PowerPoint's handle on our ribbon.</param>
        /// <remarks>Called by: PowerPoint (onLoad in DrmRibbon.xml).</remarks>
        public void OnLoad(Mso.IRibbonUI ui)
        {
            _ui = ui;
        }

        /// <summary>Re-evaluate getVisible callbacks (backstage tabs).</summary>
        /// <remarks>
        /// Called when clip state changes (shown vs placeholder).
        /// Called by: ThisAddIn, on ClipManager.StateChanged and when another window is activated.
        /// </remarks>
        public void Invalidate()
        {
            if (_ui != null) _ui.Invalidate();
        }

        /// <summary>
        /// The add-in's clip manager. Globals.ThisAddIn is the running add-in, set by VSTO.
        /// </summary>
        /// <remarks>Called by: the callbacks in this class.</remarks>
        private static ClipManager Clips { get { return Globals.ThisAddIn.Clips; } }

        /// <summary>
        /// The presentation in front, or null when none is open (PowerPoint throws then).
        /// </summary>
        /// <remarks>Called by: the save, export and re-validate callbacks.</remarks>
        private static PowerPoint.Presentation ActiveOrNull()
        {
            try { return Globals.ThisAddIn.Application.ActivePresentation; }
            catch (COMException) { return null; }
        }

        /// <summary>The current selection, or null when no window is open.</summary>
        /// <remarks>Called by: OnCopyCut().</remarks>
        private static PowerPoint.Selection SelectionOrNull()
        {
            try { return Globals.ThisAddIn.Application.ActiveWindow.Selection; }
            catch (COMException) { return null; }
        }

        /// <summary>Copy/Cut: blocked when the selection is or contains a protected region.</summary>
        /// <param name="control">The invoked ribbon control (Copy or Cut).</param>
        /// <param name="cancelDefault">Set true to swallow the built-in command.</param>
        /// <remarks>Called by: PowerPoint, for Copy and Cut from the ribbon, a menu or the
        /// keyboard.</remarks>
        public void OnCopyCut(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            cancelDefault = Clips.SelectionTouchesProtected(SelectionOrNull());
            if (cancelDefault) ClipManager.Blocked(control.Id == "Cut" ? "Cut" : "Copy");
        }

        /// <summary>
        /// Save, on a presentation that holds clips and has no file yet: our dialog instead of
        /// PowerPoint's, which would otherwise be followed by ours.
        /// </summary>
        /// <param name="control">The invoked ribbon control (FileSave).</param>
        /// <param name="cancelDefault">Set true to swallow the built-in command.</param>
        /// <remarks>Called by: PowerPoint, for Save and Ctrl+S.</remarks>
        public void OnSave(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            var pres = ActiveOrNull();
            cancelDefault = pres != null && string.IsNullOrEmpty(pres.Path) && Clips.HasClips(pres);
            if (cancelDefault) Clips.SaveStripped(pres, true, null);
        }

        /// <summary>
        /// Save As: while the presentation holds clips, take over the save
        /// (strip-save-restore) with the dialog shown, instead of PowerPoint's.
        /// </summary>
        /// <param name="control">The invoked ribbon control (FileSaveAs).</param>
        /// <param name="cancelDefault">Set true to swallow the built-in command.</param>
        /// <remarks>Called by: PowerPoint, for Save As and F12.</remarks>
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
        /// <remarks>Called by: PowerPoint, for the print, send and screen clipping commands listed
        /// in DrmRibbon.xml.</remarks>
        public void OnExport(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            var pres = ActiveOrNull();
            cancelDefault = pres != null && Clips.HasVisiblePlaintext(pres);
            if (cancelDefault) ClipManager.Blocked(control.Id == "ScreenClipping" ? "Screen clipping" : "Printing, sending and exporting");
        }

        /// <summary>Backstage Print/Export tabs are visible only when no plaintext shows.</summary>
        /// <param name="control">The ribbon control being queried.</param>
        /// <returns>True when there is no presentation, or none shows plaintext.</returns>
        /// <remarks>Called by: PowerPoint, for the backstage (File menu) tabs, first and after each
        /// Invalidate().</remarks>
        public bool GetExportVisible(Mso.IRibbonControl control)
        {
            var pres = ActiveOrNull();
            return pres == null || !Clips.HasVisiblePlaintext(pres);
        }

        /// <summary>The backstage Save As tab is hidden while the presentation holds clips.</summary>
        /// <param name="control">The ribbon control being queried.</param>
        /// <returns>True when there is no presentation, or it holds no clips.</returns>
        /// <remarks>Called by: PowerPoint, for the backstage Save As tab, first and after each
        /// Invalidate().</remarks>
        public bool GetSaveAsVisible(Mso.IRibbonControl control)
        {
            var pres = ActiveOrNull();
            return pres == null || !Clips.HasClips(pres);
        }

        /// <summary>Open the "RUDRM clips" task pane for the active window.</summary>
        /// <param name="control">The pane button.</param>
        /// <remarks>Called by: PowerPoint, on click of Authorized clips.</remarks>
        public void OnShowPending(Mso.IRibbonControl control)
        {
            Globals.ThisAddIn.ShowPendingPane();
        }

        /// <summary>Re-run every clip's lease check in the active presentation now.</summary>
        /// <param name="control">The revalidate button.</param>
        /// <remarks>Called by: PowerPoint, on click of Re-validate.</remarks>
        public void OnRevalidate(Mso.IRibbonControl control)
        {
            var pres = ActiveOrNull();
            if (pres != null) Clips.Revalidate(pres);
        }
    }
}
