using Microsoft.VisualStudio.TestTools.UnitTesting;
using Moq;
using Rudrm.OutlookAddIn;
using Mso = Microsoft.Office.Core;

namespace Rudrm.Office.AddIns.Tests
{
    [TestClass]
    public class OutlookRibbonTests
    {
        [TestMethod]
        public void TheTabIsOnTheMainAndReadingWindowsOnly()
        {
            var ribbon = new DrmRibbon();
            foreach (var id in new[] { "Microsoft.Outlook.Explorer", "Microsoft.Outlook.Mail.Read" })
            {
                RibbonXml.Check(ribbon.GetCustomUI(id), typeof(DrmRibbon));
            }
            Assert.IsNull(ribbon.GetCustomUI("Microsoft.Outlook.Mail.Compose"));
        }

        [TestMethod]
        public void NothingBuiltInIsRepurposed()
        {
            StringAssert.DoesNotMatch(new DrmRibbon().GetCustomUI("Microsoft.Outlook.Explorer"), new System.Text.RegularExpressions.Regex("<command"));
        }

        [TestMethod]
        public void TheButtonShowsTheContentOfItsOwnWindow()
        {
            Globals.ThisAddIn = new ThisAddIn();
            var window = new object();
            var control = new Mock<Mso.IRibbonControl>();
            control.Setup(c => c.Context).Returns(window);
            new DrmRibbon().OnShow(control.Object);
            Assert.AreSame(window, Globals.ThisAddIn.Shown);
        }
    }
}
