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
    [ComVisible(true)]
    public class DrmRibbon : Mso.IRibbonExtensibility
    {
        private Mso.IRibbonUI _ui;

        public string GetCustomUI(string ribbonId)
        {
            using (var s = typeof(DrmRibbon).Assembly.GetManifestResourceStream("Rudrm.WordAddIn.DrmRibbon.xml"))
            using (var r = new StreamReader(s))
            {
                return r.ReadToEnd();
            }
        }

        public void OnLoad(Mso.IRibbonUI ui)
        {
            _ui = ui;
        }

        /// <summary>Re-evaluate getVisible callbacks (backstage tabs).</summary>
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

        public void OnCopyCut(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            // plan.md §7: "blocked when the selection intersects protected
            // content and allowed otherwise".
            cancelDefault = Clips.SelectionTouchesProtected(Globals.ThisAddIn.Application.Selection);
            if (cancelDefault) ClipManager.Blocked(control.Id == "Cut" ? "Cut" : "Copy");
        }

        public void OnExport(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            var doc = ActiveDocumentOrNull();
            cancelDefault = doc != null && Clips.HasVisiblePlaintext(doc);
            if (cancelDefault) ClipManager.Blocked(control.Id == "ScreenClipping" ? "Screen clipping" : "Printing, sending and exporting");
        }

        public bool GetExportVisible(Mso.IRibbonControl control)
        {
            var doc = ActiveDocumentOrNull();
            return doc == null || !Clips.HasVisiblePlaintext(doc);
        }

        public void OnShowPending(Mso.IRibbonControl control)
        {
            Globals.ThisAddIn.ShowPendingPane();
        }

        public void OnRevalidate(Mso.IRibbonControl control)
        {
            var doc = ActiveDocumentOrNull();
            if (doc != null) Clips.Revalidate(doc);
        }
    }
}
