// Protected clips in email (site/history/outlook-clip-design.md): finding the
// marker in a message body, and the window that shows the content. The window
// tests need no Outlook and no agent. Test plan: P14.
//
// MSTest runs every [TestMethod]; run them with `dotnet test office-addin/Rudrm.Office.Tests`,
// as CI does.

using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace Rudrm.Office.Tests
{
    /// <summary>ClipReference, ProtectedTextBox and ProtectedClipForm.</summary>
    [TestClass]
    public class EmailClipTests
    {
        /// <summary>A content id for the markers.</summary>
        private const string Id = "0b8f2c1e-1111-4222-8333-444455556666";

        /// <summary>
        /// Repeats count once; a bad id, a bad range and a marker broken over two lines don't
        /// count.
        /// </summary>
        [TestMethod]
        public void FindsEachMarkerOnceAndIgnoresLookalikes()
        {
            var body = "Hi\r\n[RUDRM:" + Id + ":whole]\r\n> quoted [RUDRM:" + Id + ":0+5-1+9] and [RUDRM:" + Id + ":whole]\r\n" +
                       "[RUDRM:not-a-uuid:whole] [RUDRM:" + Id + ":all] [RUDRM:" + Id + ":0-1\nx]";
            CollectionAssert.AreEqual(new[] { Id + ":whole", Id + ":0+5-1+9" }, ClipReference.Find(body));
            Assert.AreEqual(0, ClipReference.Find(null).Count);
        }

        /// <summary>An item that was replaced names its version in the marker.</summary>
        [TestMethod]
        public void FindsAMarkerThatNamesAVersion()
        {
            var body = "[RUDRM:" + Id + ":v2:whole] [RUDRM:" + Id + ":v12:0+5-1+9] [RUDRM:" + Id + ":v:whole]";
            CollectionAssert.AreEqual(new[] { Id + ":v2:whole", Id + ":v12:0+5-1+9" }, ClipReference.Find(body));
        }

        /// <summary>Forty markers give only MaxPerMessage references.</summary>
        [TestMethod]
        public void CapsHowManyOneMessageCanOpen()
        {
            var body = "";
            for (var i = 0; i < 40; i++) body += "[RUDRM:" + Id + ":" + i + "-" + i + "]";
            Assert.AreEqual(ClipReference.MaxPerMessage, ClipReference.Find(body).Count);
        }

        /// <summary>
        /// One clip with content and one refused clip: text, bold, picture and reason all show, and
        /// the box stays read-only.
        /// </summary>
        [TestMethod]
        public void ShowsTextFormattingAndPicturesInMemory()
        {
            byte[] png;
            using (var bmp = new Bitmap(4, 2))
            using (var ms = new MemoryStream())
            {
                bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
                png = ms.ToArray();
            }
            var blocks = new List<ClipBlock>
            {
                new ClipBlock { Type = "p", Text = "first bold word", Marks = new List<ClipMark> { new ClipMark { Start = 6, End = 10, Flag = 'b' } } },
                new ClipBlock { Type = "picture", Picture = new StitchedPicture { Png = png, Width = 4, Height = 2 } },
                new ClipBlock { Type = "p", Text = "after picture" },
            };
            using (var box = new ProtectedTextBox())
            {
                ProtectedClipForm.Render(box, new[]
                {
                    new ClipView { Title = "Memo", Blocks = blocks },
                    new ClipView { Title = "Other", Error = "content is outside its access window" },
                });
                StringAssert.Contains(box.Text, "Memo");
                StringAssert.Contains(box.Text, "first bold word");
                StringAssert.Contains(box.Text, "after picture");
                StringAssert.Contains(box.Text, "Other - content is outside its access window");
                // "\pict" is how RTF starts a picture.
                StringAssert.Contains(box.Rtf, "\\pict");
                box.Select(box.Text.IndexOf("bold"), 4);
                Assert.IsTrue(box.SelectionFont.Bold);
                box.Select(box.Text.IndexOf("word"), 4);
                Assert.IsFalse(box.SelectionFont.Bold);
                Assert.IsTrue(box.ReadOnly);
                Assert.IsFalse(box.ShortcutsEnabled);
            }
        }

        /// <summary>
        /// Keys that move get through; those that copy, cut, select or delete don't.
        /// </summary>
        [TestMethod]
        public void OnlyNavigationKeysReachTheText()
        {
            Assert.IsTrue(ProtectedTextBox.KeyAllowed(Keys.PageDown));
            Assert.IsTrue(ProtectedTextBox.KeyAllowed(Keys.Up));
            foreach (var k in new[] { Keys.C, Keys.X, Keys.Insert, Keys.Delete, Keys.A, Keys.ControlKey })
                Assert.IsFalse(ProtectedTextBox.KeyAllowed(k), k.ToString());
        }

        /// <summary>
        /// Reading Handle makes the window without showing it, and it is protected already.
        /// </summary>
        [TestMethod]
        public void TheWindowIsExcludedFromCaptureBeforeItShowsAnything()
        {
            using (var form = new ProtectedClipForm(null, new string[0]))
            {
                var handle = form.Handle;
                Assert.IsTrue(CaptureExclusion.IsProtected(handle));
            }
        }
    }
}
