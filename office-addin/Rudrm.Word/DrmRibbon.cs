// Ribbon XML callbacks (DrmRibbon.xml). Repurposed built-in commands get
// (control, ref cancelDefault): setting cancelDefault = false lets Word run
// its own command; true swallows it. Repurposing also catches the keyboard
// shortcuts bound to the command (Ctrl+C, Ctrl+X, Ctrl+P).
using System;
using System.IO;
using System.Runtime.InteropServices;
using Mso = Microsoft.Office.Core;
using Word = Microsoft.Office.Interop.Word;

namespace Rudrm.WordAddIn
{
    /// <summary>
    /// Ribbon XML callbacks (DrmRibbon.xml): repurposed Copy/Cut and
    /// Print/Export/Send commands, plus the "RUDRM clips" pane button.
    /// </summary>
    /// <remarks>
    /// Repurposed built-in commands get (control, ref cancelDefault): setting
    /// cancelDefault = false lets Word run its own command; true swallows it.
    /// Repurposing also catches the keyboard shortcuts bound to the command
    /// (Ctrl+C, Ctrl+X, Ctrl+P).
    /// </remarks>
    [ComVisible(true)]
    public class DrmRibbon : Mso.IRibbonExtensibility
    {
        private Mso.IRibbonUI _ui;

        /// <summary>Returns the ribbon customization XML.</summary>
        public string GetCustomUI(string ribbonId)
        {
            using (var s = typeof(DrmRibbon).Assembly.GetManifestResourceStream("Rudrm.WordAddIn.DrmRibbon.xml"))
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

        private static Word.Document ActiveDocumentOrNull()
        {
            try { return Globals.ThisAddIn.Application.ActiveDocument; }
            catch (COMException) { return null; } // no document open
        }

        /// <summary>Copy/Cut: blocked only when the selection intersects protected content.</summary>
        /// <param name="control">The invoked ribbon control (Copy or Cut).</param>
        /// <param name="cancelDefault">Set true to swallow the built-in command.</param>
        public void OnCopyCut(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            // plan.md §7: "blocked when the selection intersects protected
            // content and allowed otherwise".
            cancelDefault = Clips.SelectionTouchesProtected(Globals.ThisAddIn.Application.Selection);
            if (cancelDefault) ClipManager.Blocked(control.Id == "Cut" ? "Cut" : "Copy");
        }

        /// <summary>
        /// Print / Send / Export / Screen Clipping: blocked entirely while the
        /// document shows plaintext (backstage commands can't be repurposed
        /// selectively, so the tabs themselves are hidden via getVisible).
        /// </summary>
        /// <param name="control">The invoked ribbon control.</param>
        /// <param name="cancelDefault">Set true to swallow the built-in command.</param>
        public void OnExport(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            var doc = ActiveDocumentOrNull();
            cancelDefault = doc != null && Clips.HasVisiblePlaintext(doc);
            if (cancelDefault) ClipManager.Blocked(control.Id == "ScreenClipping" ? "Screen clipping" : "Printing, sending and exporting");
        }

        /// <summary>Backstage Print/Send/Export tabs are visible only when no plaintext shows.</summary>
        /// <param name="control">The ribbon control being queried.</param>
        /// <returns>True when there is no document, or none shows plaintext.</returns>
        public bool GetExportVisible(Mso.IRibbonControl control)
        {
            var doc = ActiveDocumentOrNull();
            return doc == null || !Clips.HasVisiblePlaintext(doc);
        }

        /// <summary>Open the "RUDRM clips" task pane for the active window.</summary>
        /// <param name="control">The pane button.</param>
        public void OnShowPending(Mso.IRibbonControl control)
        {
            Globals.ThisAddIn.ShowPendingPane();
        }

        /// <summary>Re-run every clip's lease check in the active document now.</summary>
        /// <param name="control">The revalidate button.</param>
        public void OnRevalidate(Mso.IRibbonControl control)
        {
            var doc = ActiveDocumentOrNull();
            if (doc != null) Clips.Revalidate(doc);
        }
    }
}
