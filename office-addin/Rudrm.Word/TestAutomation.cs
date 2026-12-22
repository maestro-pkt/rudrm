// Test-only automation surface, for scripting site/verify/test-plan.md phase 7 from
// PowerShell (Word.Application -> COMAddIns("Rudrm.WordAddIn").Object).
//
// Doubly gated, because it lets any same-user process insert (redeem) the
// user's pending grants without a click:
//   1. compiled into DEBUG builds only, and
//   2. inert unless HKCU\Software\RUDRM\EnableTestAutomation = 1 (DWORD).
//
// It never returns plaintext - only per-clip status lines. (Word's own
// object model can read a rendered region's text anyway, which is a real,
// documented limit of rendering plaintext into a document at all - see
// office-addin/README.md - but this API doesn't add to it.)
#if DEBUG
using System;
using System.Linq;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace Rudrm.WordAddIn
{
    /// <summary>
    /// Test-only COM surface for scripting <c>site/verify/test-plan.md</c> phase 7
    /// from PowerShell. Doubly gated: DEBUG builds only, and inert unless
    /// <c>HKCU\Software\RUDRM\EnableTestAutomation = 1</c>.
    /// </summary>
    /// <remarks>
    /// Never returns plaintext - only per-clip status lines. (Word's own object
    /// model can read a rendered region's text anyway; a documented limit of
    /// rendering plaintext into a document - but this API adds nothing to it.)
    /// </remarks>
    [ComVisible(true)]
    [Guid("5D3B2C1A-8E4F-4A6B-9C7D-2E1F0A3B4C5D")]
    [InterfaceType(ComInterfaceType.InterfaceIsDual)]
    public interface IRudrmTestAutomation
    {
        /// <summary>Redeem a pending Word grant and insert it at the end of the active document.</summary>
        string InsertGrant(string grantId);

        /// <summary>One line per clip in the active document: "title: state".</summary>
        string Status();

        /// <summary>Re-run every clip's lease check in the active document.</summary>
        void Revalidate();

        /// <summary>Save the active document to <paramref name="path"/> the stripped way.</summary>
        string SaveAs(string path);

        /// <summary>Select a clip's region (what clicking it in the pane's list does).</summary>
        string RevealClip(string licenseId);
    }

    /// <inheritdoc />
    [ComVisible(true)]
    [Guid("8A1C4E2B-3D5F-4B7A-8E9C-1F2D3A4B5C6E")]
    [ClassInterface(ClassInterfaceType.None)]
    public class RudrmTestAutomation : IRudrmTestAutomation
    {
        internal static bool Enabled()
        {
            using (var k = Registry.CurrentUser.OpenSubKey(@"Software\RUDRM"))
            {
                return k != null && Convert.ToInt32(k.GetValue("EnableTestAutomation", 0)) == 1;
            }
        }

        private static ThisAddIn AddIn { get { return Globals.ThisAddIn; } }

        /// <inheritdoc />
        public string InsertGrant(string grantId)
        {
            var grant = AddIn.Agent.Pending("word").FirstOrDefault(g => g.GrantId == grantId);
            if (grant == null) return "error: grant not pending";
            var doc = AddIn.Application.ActiveDocument;
            var end = doc.Content;
            end.Collapse(Microsoft.Office.Interop.Word.WdCollapseDirection.wdCollapseEnd);
            end.Select();
            AddIn.Clips.InsertAsync(grant);
            return "inserting";
        }

        /// <inheritdoc />
        public string Status()
        {
            return string.Join("\n", AddIn.Clips.Describe(AddIn.Application.ActiveDocument));
        }

        /// <inheritdoc />
        public void Revalidate()
        {
            AddIn.Clips.Revalidate(AddIn.Application.ActiveDocument);
        }

        /// <inheritdoc />
        public string SaveAs(string path)
        {
            var doc = AddIn.Application.ActiveDocument;
            AddIn.Clips.SaveStripped(doc, false, path);
            return doc.Saved ? "saved " + doc.FullName : "not saved";
        }

        /// <inheritdoc />
        public string RevealClip(string licenseId)
        {
            try
            {
                AddIn.Clips.Reveal(AddIn.Application.ActiveDocument, licenseId);
                return "revealed";
            }
            catch (Exception e) { return "error: " + e.Message; }
        }
    }
}
#endif
