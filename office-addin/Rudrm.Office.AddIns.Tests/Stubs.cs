// Stand-ins for what Visual Studio generates for an add-in (ThisAddIn.Designer.cs) and for the
// parts of ThisAddIn the other files use. Each test sets Globals.ThisAddIn.
using Mso = Microsoft.Office.Core;

namespace Rudrm.WordAddIn
{
    internal sealed class ThisAddIn
    {
        public ClipManager Clips;
        public Microsoft.Office.Interop.Word.Application Application;
        public int PaneShown;
        public void ShowPendingPane() { PaneShown++; }
        public void SendToRudrm() { }
    }

    internal static class Globals { public static ThisAddIn ThisAddIn; }
}

namespace Rudrm.PowerPointAddIn
{
    internal sealed class ThisAddIn
    {
        public ClipManager Clips;
        public Microsoft.Office.Interop.PowerPoint.Application Application;
        public int PaneShown;
        public void ShowPendingPane() { PaneShown++; }
    }

    internal static class Globals { public static ThisAddIn ThisAddIn; }
}

namespace Rudrm.OutlookAddIn
{
    internal sealed class ThisAddIn
    {
        public object Shown;
        public void ShowProtected(object context) { Shown = context; }
    }

    internal static class Globals { public static ThisAddIn ThisAddIn; }
}
