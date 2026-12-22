// Test-only automation surface for tests/manual/ppt-phase7.ps1, gated exactly
// like the Word one (DEBUG builds only, and HKCU\Software\RUDRM\
// EnableTestAutomation = 1). Never returns plaintext.
#if DEBUG
using System;
using System.Linq;
using System.Runtime.InteropServices;
using Microsoft.Win32;
using Rudrm.Office;

namespace Rudrm.PowerPointAddIn
{
    /// <summary>
    /// Test-only COM surface for <c>tests/manual/ppt-phase7.ps1</c>, gated
    /// exactly like the Word one: DEBUG builds only, and inert unless
    /// <c>HKCU\Software\RUDRM\EnableTestAutomation = 1</c>. Never returns plaintext.
    /// </summary>
    [ComVisible(true)]
    [Guid("6E2A4C1B-9F3D-4E5A-8B7C-3D2E1F0A4B6C")]
    [InterfaceType(ComInterfaceType.InterfaceIsDual)]
    public interface IRudrmTestAutomation
    {
        /// <summary>Redeem a pending PowerPoint grant onto slide 1 of the active presentation.</summary>
        string InsertGrant(string grantId);

        /// <summary>One line per clip in the active presentation: "title: state".</summary>
        string Status();

        /// <summary>Re-run every clip's lease check in the active presentation.</summary>
        void Revalidate();

        /// <summary>Save the active presentation to <paramref name="path"/> the stripped way.</summary>
        string SaveAs(string path);

        /// <summary>"protected/visible" counts for this process's top-level windows.</summary>
        string CaptureState();

        /// <summary>Go to and select a clip's regions (what clicking it in the pane's list does).</summary>
        string RevealClip(string licenseId);
    }

    /// <inheritdoc />
    [ComVisible(true)]
    [Guid("9B3D5F2C-4E6A-4C8B-9D1E-2F3A4B5C6D7E")]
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
            var grant = AddIn.Agent.Pending("ppt").FirstOrDefault(g => g.GrantId == grantId);
            if (grant == null) return "error: grant not pending";
            AddIn.Application.ActiveWindow.View.GotoSlide(1);
            AddIn.Clips.InsertAsync(grant);
            return "inserting";
        }

        /// <inheritdoc />
        public string Status()
        {
            return string.Join("\n", AddIn.Clips.Describe(AddIn.Application.ActivePresentation));
        }

        /// <inheritdoc />
        public void Revalidate()
        {
            AddIn.Clips.Revalidate(AddIn.Application.ActivePresentation);
        }

        /// <inheritdoc />
        public string SaveAs(string path)
        {
            var pres = AddIn.Application.ActivePresentation;
            return AddIn.Clips.SaveStripped(pres, false, path) ? "saved " + pres.FullName : "not saved";
        }

        /// <inheritdoc />
        public string CaptureState()
        {
            return CaptureExclusion.DescribeProcessWindows();
        }

        /// <inheritdoc />
        public string RevealClip(string licenseId)
        {
            try
            {
                AddIn.Clips.Reveal(AddIn.Application.ActivePresentation, licenseId);
                return "revealed";
            }
            catch (Exception e) { return "error: " + e.Message; }
        }
    }
}
#endif
