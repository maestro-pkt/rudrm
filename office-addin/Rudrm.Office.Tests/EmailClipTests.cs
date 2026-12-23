// Protected clips in email (site/history/outlook-clip-design.md): finding the
// marker in a message body, and the window that shows the content. The window
// tests need no Outlook and no agent. Test plan: P14.

using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace Rudrm.Office.Tests
{
    [TestClass]
    public class EmailClipTests
    {
        private const string Id = "0b8f2c1e-1111-4222-8333-444455556666";

        [TestMethod]
        public void FindsEachMarkerOnceAndIgnoresLookalikes()
        {
            var body = "Hi\r\n[RUDRM:" + Id + ":whole]\r\n> quoted [RUDRM:" + Id + ":0+5-1+9] and [RUDRM:" + Id + ":whole]\r\n" +
                       "[RUDRM:not-a-uuid:whole] [RUDRM:" + Id + ":all] [RUDRM:" + Id + ":0-1\nx]";
            CollectionAssert.AreEqual(new[] { Id + ":whole", Id + ":0+5-1+9" }, ClipReference.Find(body));
            Assert.AreEqual(0, ClipReference.Find(null).Count);
        }

        [TestMethod]
        public void CapsHowManyOneMessageCanOpen()
        {
            var body = "";
            for (var i = 0; i < 40; i++) body += "[RUDRM:" + Id + ":" + i + "-" + i + "]";
            Assert.AreEqual(ClipReference.MaxPerMessage, ClipReference.Find(body).Count);
        }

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
                StringAssert.Contains(box.Rtf, "\\pict");
                box.Select(box.Text.IndexOf("bold"), 4);
                Assert.IsTrue(box.SelectionFont.Bold);
                box.Select(box.Text.IndexOf("word"), 4);
                Assert.IsFalse(box.SelectionFont.Bold);
                Assert.IsTrue(box.ReadOnly);
                Assert.IsFalse(box.ShortcutsEnabled);
            }
        }

        [TestMethod]
        public void OnlyNavigationKeysReachTheText()
        {
            Assert.IsTrue(ProtectedTextBox.KeyAllowed(Keys.PageDown));
            Assert.IsTrue(ProtectedTextBox.KeyAllowed(Keys.Up));
            foreach (var k in new[] { Keys.C, Keys.X, Keys.Insert, Keys.Delete, Keys.A, Keys.ControlKey })
                Assert.IsFalse(ProtectedTextBox.KeyAllowed(k), k.ToString());
        }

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
