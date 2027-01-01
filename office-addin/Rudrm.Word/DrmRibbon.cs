// Ribbon XML callbacks (DrmRibbon.xml). Repurposed built-in commands get
// (control, ref cancelDefault): setting cancelDefault = false lets Word run
// its own command; true swallows it. Repurposing also catches the keyboard
// shortcuts bound to the command (Ctrl+C, Ctrl+X, Ctrl+P).
//
// Word finds these methods by the names written in DrmRibbon.xml (onAction, getVisible), through
// COM; that is why the class is [ComVisible] and its methods are public. A renamed method breaks
// its button without a compiler error.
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
    /// Called by: ThisAddIn.CreateRibbonExtensibilityObject().
    /// </remarks>
    [ComVisible(true)]
    public class DrmRibbon : Mso.IRibbonExtensibility
    {
        /// <summary>Word's handle on our ribbon; null until OnLoad().</summary>
        private Mso.IRibbonUI _ui;

        /// <summary>Returns the ribbon customization XML.</summary>
        /// <param name="ribbonId">Which window's ribbon Word asks about; Word has only one.</param>
        /// <returns>The text of DrmRibbon.xml, which is built into the DLL.</returns>
        /// <remarks>Called by: Word, once when it loads the add-in.</remarks>
        public string GetCustomUI(string ribbonId)
        {
            using (var s = typeof(DrmRibbon).Assembly.GetManifestResourceStream("Rudrm.WordAddIn.DrmRibbon.xml"))
            using (var r = new StreamReader(s))
            {
                return r.ReadToEnd();
            }
        }

        /// <summary>Captures the ribbon UI so it can be invalidated later.</summary>
        /// <param name="ui">Word's handle on our ribbon.</param>
        /// <remarks>Called by: Word (onLoad in DrmRibbon.xml).</remarks>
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

        /// <summary>The document in front, or null when none is open (Word throws then).</summary>
        /// <remarks>Called by: OnExport(), GetExportVisible() and OnRevalidate().</remarks>
        private static Word.Document ActiveDocumentOrNull()
        {
            try { return Globals.ThisAddIn.Application.ActiveDocument; }
            catch (COMException) { return null; } // no document open
        }

        /// <summary>Copy/Cut: blocked only when the selection intersects protected content.</summary>
        /// <param name="control">The invoked ribbon control (Copy or Cut).</param>
        /// <param name="cancelDefault">Set true to swallow the built-in command.</param>
        /// <remarks>Called by: Word, for Copy and Cut from the ribbon, a menu or the
        /// keyboard.</remarks>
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
        /// <remarks>Called by: Word, for the print, send and screen clipping commands listed in
        /// DrmRibbon.xml.</remarks>
        public void OnExport(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            var doc = ActiveDocumentOrNull();
            cancelDefault = doc != null && Clips.HasVisiblePlaintext(doc);
            if (cancelDefault) ClipManager.Blocked(control.Id == "ScreenClipping" ? "Screen clipping" : "Printing, sending and exporting");
        }

        /// <summary>Backstage Print/Send/Export tabs are visible only when no plaintext shows.</summary>
        /// <param name="control">The ribbon control being queried.</param>
        /// <returns>True when there is no document, or none shows plaintext.</returns>
        /// <remarks>Called by: Word, for the backstage (File menu) tabs, first and after each
        /// Invalidate().</remarks>
        public bool GetExportVisible(Mso.IRibbonControl control)
        {
            var doc = ActiveDocumentOrNull();
            return doc == null || !Clips.HasVisiblePlaintext(doc);
        }

        /// <summary>
        /// Save, on a document that holds clips and has no file yet: our dialog instead of Word's,
        /// which would otherwise be followed by ours.
        /// </summary>
        /// <param name="control">The invoked ribbon control (FileSave).</param>
        /// <param name="cancelDefault">Set true to swallow the built-in command.</param>
        /// <remarks>Called by: Word, for Save and Ctrl+S.</remarks>
        public void OnSave(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            var doc = ActiveDocumentOrNull();
            cancelDefault = doc != null && string.IsNullOrEmpty(doc.Path) && Clips.HasClips(doc);
            if (cancelDefault) Clips.SaveStripped(doc, true);
        }

        /// <summary>Save As, while the document holds clips: straight to our save.</summary>
        /// <param name="control">The invoked ribbon control (FileSaveAs).</param>
        /// <param name="cancelDefault">Set true to swallow the built-in command.</param>
        /// <remarks>Called by: Word, for Save As and F12.</remarks>
        public void OnSaveAs(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            var doc = ActiveDocumentOrNull();
            cancelDefault = doc != null && Clips.HasClips(doc);
            if (cancelDefault) Clips.SaveStripped(doc, true);
        }

        /// <summary>The backstage Save As tab is hidden while the document holds clips.</summary>
        /// <param name="control">The ribbon control being queried.</param>
        /// <returns>True when there is no document, or it holds no clips.</returns>
        /// <remarks>Called by: Word, for the backstage Save As tab.</remarks>
        public bool GetSaveAsVisible(Mso.IRibbonControl control)
        {
            var doc = ActiveDocumentOrNull();
            return doc == null || !Clips.HasClips(doc);
        }

        /// <summary>Open the "RUDRM clips" task pane for the active window.</summary>
        /// <param name="control">The pane button.</param>
        /// <remarks>Called by: Word, on click of Authorized clips.</remarks>
        public void OnSendToRudrm(Mso.IRibbonControl control)
        {
            Globals.ThisAddIn.SendToRudrm();
        }

        public void OnShowPending(Mso.IRibbonControl control)
        {
            Globals.ThisAddIn.ShowPendingPane();
        }

        /// <summary>Re-run every clip's lease check in the active document now.</summary>
        /// <param name="control">The revalidate button.</param>
        /// <remarks>Called by: Word, on click of Re-validate.</remarks>
        public void OnRevalidate(Mso.IRibbonControl control)
        {
            var doc = ActiveDocumentOrNull();
            if (doc != null) Clips.Revalidate(doc);
        }
    }
}
