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
    [ComVisible(true)]
    public class DrmRibbon : Mso.IRibbonExtensibility
    {
        private Mso.IRibbonUI _ui;

        public string GetCustomUI(string ribbonId)
        {
            using (var s = typeof(DrmRibbon).Assembly.GetManifestResourceStream("Rudrm.PowerPointAddIn.DrmRibbon.xml"))
            using (var r = new StreamReader(s))
            {
                return r.ReadToEnd();
            }
        }

        public void OnLoad(Mso.IRibbonUI ui)
        {
            _ui = ui;
        }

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

        public void OnCopyCut(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            cancelDefault = Clips.SelectionTouchesProtected(SelectionOrNull());
            if (cancelDefault) ClipManager.Blocked(control.Id == "Cut" ? "Cut" : "Copy");
        }

        public void OnSaveAs(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            var pres = ActiveOrNull();
            cancelDefault = pres != null && Clips.HasClips(pres);
            if (cancelDefault) Clips.SaveStripped(pres, true, null);
        }

        public void OnExport(Mso.IRibbonControl control, ref bool cancelDefault)
        {
            var pres = ActiveOrNull();
            cancelDefault = pres != null && Clips.HasVisiblePlaintext(pres);
            if (cancelDefault) ClipManager.Blocked(control.Id == "ScreenClipping" ? "Screen clipping" : "Printing, sending and exporting");
        }

        public bool GetExportVisible(Mso.IRibbonControl control)
        {
            var pres = ActiveOrNull();
            return pres == null || !Clips.HasVisiblePlaintext(pres);
        }

        public bool GetSaveAsVisible(Mso.IRibbonControl control)
        {
            var pres = ActiveOrNull();
            return pres == null || !Clips.HasClips(pres);
        }

        public void OnShowPending(Mso.IRibbonControl control)
        {
            Globals.ThisAddIn.ShowPendingPane();
        }

        public void OnRevalidate(Mso.IRibbonControl control)
        {
            var pres = ActiveOrNull();
            if (pres != null) Clips.Revalidate(pres);
        }
    }
}
