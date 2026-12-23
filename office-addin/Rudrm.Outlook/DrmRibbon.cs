// The RUDRM ribbon tab in Outlook: one button, on the main window (reading pane)
// and on an open message. Nothing built-in is repurposed.

using System.Runtime.InteropServices;
using Mso = Microsoft.Office.Core;

namespace Rudrm.OutlookAddIn
{
    [ComVisible(true)]
    public class DrmRibbon : Mso.IRibbonExtensibility
    {
        public string GetCustomUI(string ribbonId)
        {
            if (ribbonId != "Microsoft.Outlook.Explorer" && ribbonId != "Microsoft.Outlook.Mail.Read") return null;
            return @"<customUI xmlns=""http://schemas.microsoft.com/office/2009/07/customui"">
  <ribbon>
    <tabs>
      <tab id=""rudrmTab"" label=""RUDRM"">
        <group id=""rudrmGroup"" label=""Protected content"">
          <button id=""rudrmShow"" label=""Show protected content"" size=""large"" imageMso=""Lock"" onAction=""OnShow"" />
        </group>
      </tab>
    </tabs>
  </ribbon>
</customUI>";
        }

        public void OnShow(Mso.IRibbonControl control)
        {
            Globals.ThisAddIn.ShowProtected(control.Context);
        }
    }
}
