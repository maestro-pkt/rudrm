// The RUDRM ribbon tab in Outlook: one button, on the main window (reading pane)
// and on an open message. Nothing built-in is repurposed.
//
// Outlook finds OnShow by the name written in the XML below, through COM; that is why the class is
// [ComVisible] and its methods are public.

using System.Runtime.InteropServices;
using Mso = Microsoft.Office.Core;

namespace Rudrm.OutlookAddIn
{
    /// <summary>Describes the RUDRM tab to Outlook and answers its button.</summary>
    /// <remarks>Called by: ThisAddIn.CreateRibbonExtensibilityObject().</remarks>
    [ComVisible(true)]
    public class DrmRibbon : Mso.IRibbonExtensibility
    {
        /// <summary>Returns the tab's XML for the two windows that show a message.</summary>
        /// <param name="ribbonId">Which kind of window Outlook asks about: Explorer is the main
        /// window, Mail.Read an open message.</param>
        /// <returns>The XML, or null for any other window, which then gets no tab.</returns>
        /// <remarks>Called by: Outlook, once for each kind of window.</remarks>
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

        /// <summary>Shows the protected content of the message in front.</summary>
        /// <param name="control">The button; its Context is the window it was clicked in.</param>
        /// <remarks>Called by: Outlook, on click of Show protected content.</remarks>
        public void OnShow(Mso.IRibbonControl control)
        {
            Globals.ThisAddIn.ShowProtected(control.Context);
        }
    }
}
