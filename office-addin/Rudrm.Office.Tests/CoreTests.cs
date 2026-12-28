// Unit tests for Rudrm.Office.Core - the Office-independent half.
// Ported from Rudrm.Office.Smoke --layout-test (same checks, now under
// `dotnet test`) plus Models wire parsing. Live-agent and in-Office checks
// stay in Smoke and tests/manual/*.ps1. Test plan: P7 (layout/pictures),
// P9-90 (pipe squat - stays in Smoke, needs a real pipe).
//
// MSTest runs every [TestMethod]; run them with `dotnet test office-addin/Rudrm.Office.Tests`,
// as CI does.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Xml;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Rudrm.Office;

namespace Rudrm.Office.Tests
{
    /// <summary>RichLayout: blocks to text plus runs, signatures, picture markers.</summary>
    [TestClass]
    public class RichLayoutTests
    {
        /// <summary>
        /// One block of most types, with a bold word and two separate numbered lists.
        /// </summary>
        /// <returns>A new list each time, so a test may change it.</returns>
        /// <remarks>Called by: the layout tests below.</remarks>
        private static List<ClipBlock> SampleBlocks()
        {
            return new List<ClipBlock>
            {
                new ClipBlock { Type = "h1", Text = "Title" },
                new ClipBlock { Type = "p", Text = "plain bold end", Marks = { new ClipMark { Start = 6, End = 10, Flag = 'b' } } },
                new ClipBlock { Type = "bullet", Text = "one" },
                new ClipBlock { Type = "ordered", Text = "first" },
                new ClipBlock { Type = "ordered", Text = "second" },
                new ClipBlock { Type = "p", Text = "after" },
                new ClipBlock { Type = "ordered", Text = "restart" },
            };
        }

        /// <summary>Blocks join with separators; bullets/ordered get text prefixes; numbering restarts.</summary>
        [TestMethod]
        public void BlocksJoinWithSeparatorAndListPrefixes()
        {
            var l = RichLayout.Build(SampleBlocks(), "\v", "\v");
            Assert.AreEqual("Title\vplain bold end\v• one\v1. first\v2. second\vafter\v1. restart", l.Text);
        }

        /// <summary>A character mark lands on after its block's prefix, at body offsets.</summary>
        [TestMethod]
        public void MarkLandsOnItsCharactersAfterBlockStart()
        {
            var l = RichLayout.Build(SampleBlocks(), "\v", "\v");
            var bold = l.Runs.Find(r => r.Bold && r.SizeFactor == 0);
            Assert.IsNotNull(bold);
            Assert.AreEqual("bold", l.Text.Substring(bold.Start, bold.Length));
        }

        /// <summary>A heading block is bold and enlarged over the whole block incl. prefix.</summary>
        [TestMethod]
        public void HeadingIsBoldAndLargerOverWholeBlock()
        {
            var l = RichLayout.Build(SampleBlocks(), "\v", "\v");
            var head = l.Runs.Find(r => r.SizeFactor > 1.5f);
            Assert.IsNotNull(head);
            Assert.IsTrue(head.Bold);
            Assert.AreEqual("Title", l.Text.Substring(head.Start, head.Length));
        }

        /// <summary>The title, subtitle, lower headings and intense quote are formatted, and 72 pt is kept.</summary>
        [TestMethod]
        public void TitleAndLowerHeadingBlocksAreFormatted()
        {
            foreach (var type in new[] { "title", "subtitle", "h4", "h5", "h6", "intense", "character", "direction", "scene", "song" })
            {
                var l = RichLayout.Build(new[] { new ClipBlock { Type = type, Text = "x" } }, "\v", "\v");
                Assert.AreEqual(1, l.Runs.Count, type);
                Assert.IsTrue(l.Runs[0].Bold || l.Runs[0].Italic || l.Runs[0].SizeFactor > 0, type);
            }
            var big = RichLayout.Build(new[] { new ClipBlock { Text = "x", Marks = { new ClipMark { Start = 0, End = 1, Flag = 'z', Value = "96" } } } }, "\v", "\v");
            Assert.AreEqual(96 / 15f, big.Runs[0].SizeFactor);
        }

        /// <summary>Out-of-range marks clamp, unknown flags drop; nothing throws.</summary>
        [TestMethod]
        public void OutOfRangeAndUnknownMarksClampedOrDroppedNeverThrown()
        {
            var odd = RichLayout.Build(new[]
            {
                new ClipBlock { Text = "ab", Marks = {
                    new ClipMark { Start = 1, End = 99, Flag = 'i' },
                    new ClipMark { Start = 5, End = 9, Flag = 'b' },
                    new ClipMark { Start = 0, End = 1, Flag = '?' } } }
            }, "\r", "\v");
            Assert.AreEqual(1, odd.Runs.Count);
            Assert.AreEqual(1, odd.Runs[0].Start);
            Assert.AreEqual(1, odd.Runs[0].Length);
            Assert.IsTrue(odd.Runs[0].Italic);
        }

        /// <summary>A newline inside a block becomes a line break of the same length.</summary>
        [TestMethod]
        public void NewlineInsideBlockBecomesLineBreakAndKeepsOffsets()
        {
            var nl = RichLayout.Build(new[]
            {
                new ClipBlock { Text = "a\nb", Marks = { new ClipMark { Start = 2, End = 3, Flag = 'b' } } }
            }, "\r", "\v");
            Assert.AreEqual("a\vb", nl.Text);
            Assert.AreEqual("b", nl.Text.Substring(nl.Runs[0].Start, nl.Runs[0].Length));
        }

        /// <summary>Colors, sizes, fonts and table rows from a document reach the runs.</summary>
        [TestMethod]
        public void ValuedMarksAndTableCellsAreLaidOut()
        {
            var l = RichLayout.Build(new[]
            {
                new ClipBlock { Type = "row", Text = "north", Marks = {
                    new ClipMark { Start = 0, End = 5, Flag = 'k', Value = "#c0392b" },
                    new ClipMark { Start = 0, End = 5, Flag = 'z', Value = "30" },
                    new ClipMark { Start = 0, End = 5, Flag = 'f', Value = "serif" } } },
                new ClipBlock { Type = "cell", Text = "south", Marks = {
                    new ClipMark { Start = 0, End = 5, Flag = '^' },
                    new ClipMark { Start = 0, End = 5, Flag = 'h', Value = "nonsense" } } },
                new ClipBlock { Type = "done", Text = "shipped" },
            }, "\v", "\v");
            Assert.AreEqual("north\tsouth\v\u2611 shipped", l.Text);
            Assert.AreEqual("#c0392b", l.Runs[0].Color);
            Assert.AreEqual(2f, l.Runs[1].SizeFactor);
            Assert.AreEqual("Cambria", l.Runs[2].Font);
            Assert.IsTrue(l.Runs[3].Superscript);
            Assert.IsNull(l.Runs[4].Highlight);
            Assert.AreEqual(0x2B39C0, RichLayout.OfficeColor("#c0392b"));
        }

        /// <summary>Changing only a mark changes the layout signature (renewal must re-render).</summary>
        [TestMethod]
        public void SignatureChangesWhenOnlyAMarkChanges()
        {
            var blocks = SampleBlocks();
            var a = RichLayout.Signature(blocks);
            blocks[1].Marks.Clear();
            Assert.AreNotEqual(a, RichLayout.Signature(blocks));
        }

        /// <summary>A picture block occupies exactly one U+FFFC marker at its offset.</summary>
        [TestMethod]
        public void PictureTakesOneMarkerCharacterAndIsPlacedThere()
        {
            var pic = PictureStitcher.Stitch(new[]
            {
                new PictureTile { Left = 0, Top = 0, Width = 10, Height = 10, Png = TilePng(Color.Red, 10, 10) }
            });
            var mixed = new List<ClipBlock>
            {
                new ClipBlock { Type = "p", Text = "before" },
                new ClipBlock { Type = "picture", Picture = pic },
                new ClipBlock { Type = "p", Text = "after" },
            };
            var ml = RichLayout.Build(mixed, "\v", "\v");
            Assert.AreEqual("before\v\uFFFC\vafter", ml.Text);
            Assert.AreEqual(1, ml.Pictures.Count);
            Assert.AreEqual(7, ml.Pictures[0].Offset);
            Assert.AreEqual(PictureMarker.Char, ml.Text[ml.Pictures[0].Offset]);
        }

        /// <summary>A solid-color PNG tile, for stitching/layout fixtures.</summary>
        /// <param name="c">Tile fill color.</param>
        /// <param name="w">Tile width in pixels.</param>
        /// <param name="h">Tile height in pixels.</param>
        /// <returns>PNG bytes.</returns>
        /// <remarks>Called by: PictureTakesOneMarkerCharacterAndIsPlacedThere() and
        /// PictureAndFlatOpcTests.</remarks>
        internal static byte[] TilePng(Color c, int w, int h)
        {
            using (var bmp = new Bitmap(w, h))
            using (var g = Graphics.FromImage(bmp))
            using (var ms = new MemoryStream())
            {
                g.Clear(c);
                bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
                return ms.ToArray();
            }
        }
    }

    /// <summary>PictureStitcher tiling, FlatOpc embedding, and PictureTempFile lifecycle.</summary>
    [TestClass]
    public class PictureAndFlatOpcTests
    {
        /// <summary>Tiles land at their pixel offsets; the full size and hash are stable.</summary>
        [TestMethod]
        public void TilesStitchIntoOnePictureAtOffsets()
        {
            var tiles = new[]
            {
                new PictureTile { Left = 0, Top = 0, Width = 512, Height = 100, Png = RichLayoutTests.TilePng(Color.Red, 512, 100) },
                new PictureTile { Left = 512, Top = 0, Width = 88, Height = 100, Png = RichLayoutTests.TilePng(Color.Blue, 88, 100) },
            };
            var pic = PictureStitcher.Stitch(tiles);
            Assert.AreEqual(600, pic.Width);
            Assert.AreEqual(100, pic.Height);
            using (var ms = new MemoryStream(pic.Png))
            using (var img = new Bitmap(ms))
            {
                Assert.AreEqual(Color.Red.ToArgb(), img.GetPixel(10, 10).ToArgb());
                Assert.AreEqual(Color.Blue.ToArgb(), img.GetPixel(550, 10).ToArgb());
            }
            Assert.AreEqual(pic.Hash, PictureStitcher.Stitch(tiles).Hash);
        }

        /// <summary>A negative tile offset is refused.</summary>
        [TestMethod]
        public void BadTilePositionIsRefused()
        {
            var png = RichLayoutTests.TilePng(Color.Red, 10, 10);
            Assert.ThrowsException<ArgumentException>(() =>
                PictureStitcher.Stitch(new[] { new PictureTile { Left = -1, Top = 0, Width = 1, Height = 1, Png = png } }));
        }

        /// <summary>Flat OPC is well-formed XML, embeds the PNG (r:embed), never links it.</summary>
        [TestMethod]
        public void FlatOpcEmbedsNeverLinksAndIsWellFormed()
        {
            var pic = PictureStitcher.Stitch(new[]
            {
                new PictureTile { Left = 0, Top = 0, Width = 10, Height = 10, Png = RichLayoutTests.TilePng(Color.Red, 10, 10) }
            });
            var xml = FlatOpc.InlinePicture(pic, "x\"<y>");
            var doc = new XmlDocument();
            doc.LoadXml(xml);
            StringAssert.Contains(xml, "r:embed=\"rId1\"");
            Assert.IsFalse(xml.Contains("r:link"), "picture must be embedded, never linked");
            Assert.IsFalse(xml.Contains("TargetMode"), "no external relationship");
            StringAssert.Contains(xml, Convert.ToBase64String(pic.Png, 0, 15));
        }

        /// <summary>The temp file exists only during use, and Sweep removes crash leftovers.</summary>
        [TestMethod]
        public void TempFileHoldsPictureWhileUsedAndIsGoneAfterwards()
        {
            var data = new byte[] { 1, 2, 3, 4, 5 };
            string seen = null;
            byte[] read = null;
            PictureTempFile.Use(data, p => { seen = p; read = File.ReadAllBytes(p); return 0; });
            Assert.IsNotNull(read);
            Assert.AreEqual(5, read.Length);
            Assert.AreEqual(5, read[4]);
            Assert.IsFalse(File.Exists(seen), "temp file gone afterwards");
            try { PictureTempFile.Use<int>(data, p => { seen = p; throw new InvalidOperationException("x"); }); }
            catch (InvalidOperationException) { }
            Assert.IsFalse(File.Exists(seen), "temp file gone after failure too");
            var left = Path.Combine(PictureTempFile.Folder, "left-over-test.png");
            File.WriteAllBytes(left, data);
            PictureTempFile.Sweep();
            Assert.IsFalse(File.Exists(left), "sweep removes a leftover");
        }
    }

    /// <summary>Agent wire parsing: PendingGrant labels and the key-free ClipPackage.</summary>
    [TestClass]
    public class ModelParsingTests
    {
        /// <summary>
        /// Builds a dictionary such as the agent's JSON gives, from name, value, name, value...
        /// </summary>
        /// <param name="kv">The names and values in turn.</param>
        /// <remarks>Called by: PendingGrantFrom() and the ClipPackage test.</remarks>
        private static Dictionary<string, object> Raw(params object[] kv)
        {
            var d = new Dictionary<string, object>();
            for (var i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
            return d;
        }

        /// <summary>Range labels: whole item, 1-based paragraph range, selected text.</summary>
        [TestMethod]
        public void PendingGrantRangeLabels()
        {
            Assert.AreEqual("whole item", PendingGrantFrom("whole").RangeLabel);
            Assert.AreEqual("paragraphs 2-4", PendingGrantFrom("range", false, 1, 3).RangeLabel);
            Assert.AreEqual("selected text", PendingGrantFrom("range", true, 0, 0).RangeLabel);
        }

        /// <summary>A grant with everything fixed but its range.</summary>
        /// <param name="kind">"whole" or "range".</param>
        /// <param name="snippet">True for selected text inside a paragraph.</param>
        /// <param name="start">First paragraph, from 0.</param>
        /// <param name="end">Last paragraph, from 0.</param>
        /// <remarks>Called by: the two PendingGrant tests.</remarks>
        private static PendingGrant PendingGrantFrom(string kind, bool snippet = false, long start = 0, long end = 0)
        {
            var d = Raw("grantId", "g1", "contentId", "c1", "title", "T", "tier", "D",
                "rangeKind", kind, "rangeStart", start, "rangeEnd", end, "snippet", snippet, "expiresAt", "soon");
            return PendingGrant.From(d);
        }

        /// <summary>ToString carries title, range label and tier for the pane list.</summary>
        [TestMethod]
        public void PendingGrantToStringCarriesTitleRangeAndTier()
        {
            var g = PendingGrantFrom("whole");
            StringAssert.Contains(g.ToString(), "T (whole item, tier D)");
        }

        /// <summary>A package needs a license id, carries no key material, round-trips JSON.</summary>
        [TestMethod]
        public void ClipPackageRequiresLicenseIdAndRoundTripsJson()
        {
            Assert.ThrowsException<ArgumentException>(() => ClipPackage.FromRaw(null));
            Assert.ThrowsException<ArgumentException>(() => ClipPackage.FromRaw(Raw("title", "no id")));
            var pkg = ClipPackage.FromRaw(Raw("licenseId", "lic-1", "grantId", "g1", "title", "Doc", "targetApp", "word"));
            Assert.AreEqual("lic-1", pkg.LicenseId);
            var json = pkg.ToJson();
            Assert.IsFalse(json.Contains("wrappedKey"), "stored package must carry no key material");
            Assert.IsFalse(json.Contains("\"dek\""), "stored package must carry no DEK");
            var again = ClipPackage.FromJson(json);
            Assert.AreEqual("lic-1", again.LicenseId);
            Assert.AreEqual("Doc", again.Title);
        }
    }
}
