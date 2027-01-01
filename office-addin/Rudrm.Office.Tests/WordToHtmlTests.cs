// The Word-to-HTML converter behind "Send to RUDRM" (WordToHtml.cs), given Flat OPC strings shaped
// like Document.Content.WordOpenXML. What the output must look like is decided by
// server/server/utils/document.ts.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Text;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace Rudrm.Office.Tests
{
    [TestClass]
    public class WordToHtmlTests
    {
        private const string Ns =
            "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" " +
            "xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" " +
            "xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" " +
            "xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\" " +
            "xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" " +
            "xmlns:wps=\"http://schemas.microsoft.com/office/word/2010/wordprocessingShape\" " +
            "xmlns:m=\"http://schemas.openxmlformats.org/officeDocument/2006/math\" " +
            "xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\" " +
            "xmlns:v=\"urn:schemas-microsoft-com:vml\"";

        private static string Xml(string name, string root, string inner)
        {
            return "<pkg:part pkg:name=\"" + name + "\"><pkg:xmlData><w:" + root + " " + Ns + ">" + inner + "</w:" + root + "></pkg:xmlData></pkg:part>";
        }

        private static string Binary(string name, byte[] data)
        {
            return "<pkg:part pkg:name=\"" + name + "\"><pkg:binaryData>" + Convert.ToBase64String(data) + "</pkg:binaryData></pkg:part>";
        }

        private static string Rels(params string[] relationships)
        {
            return "<pkg:part pkg:name=\"/word/_rels/document.xml.rels\"><pkg:xmlData>" +
                "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">" +
                string.Concat(relationships) + "</Relationships></pkg:xmlData></pkg:part>";
        }

        private static string Rel(string id, string target, bool external = false)
        {
            return "<Relationship Id=\"" + id + "\" Type=\"t\" Target=\"" + target + "\"" + (external ? " TargetMode=\"External\"" : "") + "/>";
        }

        private static string Package(string body, params string[] parts)
        {
            return "<pkg:package xmlns:pkg=\"http://schemas.microsoft.com/office/2006/xmlPackage\">" +
                Xml("/word/document.xml", "document", "<w:body>" + body + "</w:body>") + string.Concat(parts) + "</pkg:package>";
        }

        private static Converted Convert_(string body, params string[] parts)
        {
            return WordToHtml.Convert(Package(body, parts));
        }

        private static string Html(string body, params string[] parts)
        {
            return Convert_(body, parts).Html;
        }

        private static string Refusal(string body, params string[] parts)
        {
            return Assert.ThrowsException<WordToHtmlException>(() => Convert_(body, parts)).Message;
        }

        private static string R(string text, string rPr = "")
        {
            return "<w:r>" + (rPr == "" ? "" : "<w:rPr>" + rPr + "</w:rPr>") + "<w:t xml:space=\"preserve\">" + text + "</w:t></w:r>";
        }

        private static string P(string content, string pPr = "")
        {
            return "<w:p>" + (pPr == "" ? "" : "<w:pPr>" + pPr + "</w:pPr>") + content + "</w:p>";
        }

        private static string Style(string id, string name, string inner = "", string type = "paragraph")
        {
            return "<w:style w:type=\"" + type + "\" w:styleId=\"" + id + "\"><w:name w:val=\"" + name + "\"/>" + inner + "</w:style>";
        }

        private static string Styles(params string[] styles)
        {
            return Xml("/word/styles.xml", "styles", string.Concat(styles));
        }

        private static byte[] Png(int width, int height, ImageFormat format = null)
        {
            using (var bitmap = new Bitmap(width, height))
            using (var stream = new MemoryStream())
            {
                bitmap.Save(stream, format ?? ImageFormat.Png);
                return stream.ToArray();
            }
        }

        private static string Drawing(string blipAttributes = "r:embed=\"img\"", string crop = "", string docPr = "")
        {
            return "<w:r><w:drawing><wp:inline><wp:docPr id=\"1\" name=\"p\"" + docPr + "/><a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">" +
                "<pic:pic><pic:blipFill><a:blip " + blipAttributes + "/>" + crop + "</pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>";
        }

        private static byte[] SentPicture(string html)
        {
            var at = html.IndexOf("base64,", StringComparison.Ordinal) + 7;
            return System.Convert.FromBase64String(html.Substring(at, html.IndexOf('"', at) - at));
        }

        [TestMethod]
        public void Paragraphs()
        {
            Assert.AreEqual("<p>One</p><p>Two</p>", Html(P(R("One")) + P(R("Two"))));
        }

        [TestMethod]
        public void HeadingsGoByOutlineLevelNotName()
        {
            var styles = Styles(Style("berschrift2", "überschrift 2", "<w:pPr><w:outlineLvl w:val=\"1\"/></w:pPr>"));
            Assert.AreEqual("<h2>Head</h2>", Html(P(R("Head"), "<w:pStyle w:val=\"berschrift2\"/>"), styles));
            Assert.AreEqual("<h6>Deep</h6>", Html(P(R("Deep"), "<w:outlineLvl w:val=\"5\"/>")));
            Assert.AreEqual("<p>Body</p>", Html(P(R("Body"), "<w:outlineLvl w:val=\"9\"/>")));
        }

        [TestMethod]
        public void TitleSubtitleAndQuotes()
        {
            var styles = Styles(Style("T", "Title"), Style("S", "Subtitle"), Style("Q", "Quote"), Style("I", "Intense Quote"));
            var body = P(R("a"), "<w:pStyle w:val=\"T\"/>") + P(R("b"), "<w:pStyle w:val=\"S\"/>") +
                P(R("c"), "<w:pStyle w:val=\"Q\"/>") + P(R("d"), "<w:pStyle w:val=\"I\"/>");
            Assert.AreEqual("<p data-style=\"title\">a</p><p data-style=\"subtitle\">b</p><blockquote>c</blockquote><blockquote data-style=\"intense\">d</blockquote>", Html(body, styles));
        }

        private static readonly string Numbering = Xml("/word/numbering.xml", "numbering",
            "<w:abstractNum w:abstractNumId=\"0\"><w:lvl w:ilvl=\"0\"><w:numFmt w:val=\"bullet\"/></w:lvl><w:lvl w:ilvl=\"1\"><w:numFmt w:val=\"decimal\"/></w:lvl></w:abstractNum>" +
            "<w:abstractNum w:abstractNumId=\"1\"><w:lvl w:ilvl=\"0\"><w:numFmt w:val=\"decimal\"/></w:lvl></w:abstractNum>" +
            "<w:num w:numId=\"1\"><w:abstractNumId w:val=\"0\"/></w:num><w:num w:numId=\"2\"><w:abstractNumId w:val=\"1\"/></w:num>");

        private static string Li(string text, int num, int level = 0)
        {
            return P(R(text), "<w:numPr><w:ilvl w:val=\"" + level + "\"/><w:numId w:val=\"" + num + "\"/></w:numPr>");
        }

        [TestMethod]
        public void ListsNestByLevelAndTakeTheirKindFromNumbering()
        {
            var body = Li("a", 1) + Li("b", 1, 1) + Li("c", 1) + P(R("text")) + Li("d", 2);
            Assert.AreEqual("<ul><li>a<ol><li>b</li></ol></li><li>c</li></ul><p>text</p><ol><li>d</li></ol>", Html(body, Numbering));
        }

        [TestMethod]
        public void ANumberedListThatGoesOnAfterABreakIsReported()
        {
            var result = Convert_(Li("a", 2) + P(R("text")) + Li("b", 2), Numbering);
            Assert.IsTrue(result.Dropped.Any(d => d.Contains("numbering")), string.Join(";", result.Dropped));
        }

        [TestMethod]
        public void PageBreaks()
        {
            Assert.AreEqual("<p>a</p><div data-page-break></div><p>b</p>", Html(P(R("a")) + P(R("b"), "<w:pageBreakBefore/>")));
            Assert.AreEqual("<p>a</p><div data-page-break></div><p>b</p>", Html(P(R("a") + "<w:r><w:br w:type=\"page\"/></w:r>" + R("b"))));
        }

        [TestMethod]
        public void AlignmentSpacingAndIndent()
        {
            Assert.AreEqual("<p style=\"text-align:center\">a</p>", Html(P(R("a"), "<w:jc w:val=\"center\"/>")));
            Assert.AreEqual("<p style=\"text-align:justify\">a</p>", Html(P(R("a"), "<w:jc w:val=\"both\"/>")));
            Assert.AreEqual("<p style=\"line-height:1.5\">a</p>", Html(P(R("a"), "<w:spacing w:line=\"360\" w:lineRule=\"auto\"/>")));
            Assert.AreEqual("<p>a</p>", Html(P(R("a"), "<w:spacing w:line=\"240\"/>")));
            Assert.AreEqual("<p>a</p>", Html(P(R("a"), "<w:spacing w:line=\"600\" w:lineRule=\"exact\"/>")));
            Assert.AreEqual("<p data-indent=\"2\">a</p>", Html(P(R("a"), "<w:ind w:left=\"1440\"/>")));
            Assert.AreEqual("<p data-indent=\"8\">a</p>", Html(P(R("a"), "<w:ind w:left=\"20000\"/>")));
        }

        [TestMethod]
        public void CharacterFormats()
        {
            Assert.AreEqual("<p><strong><em><u><s>x</s></u></em></strong></p>", Html(P(R("x", "<w:b/><w:i/><w:u w:val=\"single\"/><w:strike/>"))));
            Assert.AreEqual("<p>x<sup>2</sup><sub>i</sub></p>", Html(P(R("x") + R("2", "<w:vertAlign w:val=\"superscript\"/>") + R("i", "<w:vertAlign w:val=\"subscript\"/>"))));
            Assert.AreEqual("<p>x</p>", Html(P(R("x", "<w:b w:val=\"0\"/><w:u w:val=\"none\"/>"))));
            Assert.AreEqual("<p><a>link</a></p>", Html(P("<w:hyperlink r:id=\"h\">" + R("link") + "</w:hyperlink>"), Rels(Rel("h", "https://example.com/", true))));
        }

        [TestMethod]
        public void ColorSizeHighlightAndFont()
        {
            Assert.AreEqual("<p><span style=\"color:#ff0000;font-size:14pt\">x</span></p>", Html(P(R("x", "<w:color w:val=\"FF0000\"/><w:sz w:val=\"28\"/>"))));
            Assert.AreEqual("<p><mark style=\"background-color:#ffff00\">x</mark></p>", Html(P(R("x", "<w:highlight w:val=\"yellow\"/>"))));
            Assert.AreEqual("<p><mark style=\"background-color:#abcdef\">x</mark></p>", Html(P(R("x", "<w:shd w:val=\"clear\" w:fill=\"ABCDEF\"/>"))));
            Assert.AreEqual("<p><span style=\"font-family:monospace\">x</span></p>", Html(P(R("x", "<w:rFonts w:ascii=\"Consolas\"/>"))));
            Assert.AreEqual("<p><span style=\"font-family:serif\">x</span></p>", Html(P(R("x", "<w:rFonts w:ascii=\"Times New Roman\"/>"))));
        }

        [TestMethod]
        public void RunsThatLookTheSameAreOneSpan()
        {
            Assert.AreEqual("<p><strong>ab</strong></p>", Html(P(R("a", "<w:b/>") + R("b", "<w:b/>"))));
        }

        [TestMethod]
        public void LineBreaksAndTabs()
        {
            Assert.AreEqual("<p>a<br>b\tc</p>", Html(P("<w:r><w:t>a</w:t><w:br/><w:t>b</w:t><w:tab/><w:t>c</w:t></w:r>")));
        }

        [TestMethod]
        public void FormatsFromStylesCount()
        {
            var styles = Styles(
                Style("Base", "Base", "<w:rPr><w:b/></w:rPr>"),
                Style("Child", "Child", "<w:basedOn w:val=\"Base\"/><w:rPr><w:i/></w:rPr>"),
                Style("Em", "Emphasis", "<w:rPr><w:u w:val=\"single\"/></w:rPr>", "character"));
            Assert.AreEqual("<p><strong><em><u>x</u></em></strong></p>",
                Html(P(R("x", "<w:rStyle w:val=\"Em\"/>"), "<w:pStyle w:val=\"Child\"/>"), styles));
            Assert.AreEqual("<p><em>x</em></p>", Html(P(R("x", "<w:b w:val=\"false\"/>"), "<w:pStyle w:val=\"Child\"/>"), styles));
        }

        [TestMethod]
        public void Footnotes()
        {
            var notes = Xml("/word/footnotes.xml", "footnotes", "<w:footnote w:id=\"1\">" + P("<w:r><w:footnoteRef/></w:r>" + R(" See \"A\" &amp; B")) + "</w:footnote>");
            Assert.AreEqual("<p>x<span data-footnote=\"See &quot;A&quot; &amp; B\"></span></p>",
                Html(P(R("x") + "<w:r><w:footnoteReference w:id=\"1\"/></w:r>"), notes));
        }

        private static string Cell(string content, string tcPr = "")
        {
            return "<w:tc><w:tcPr>" + tcPr + "</w:tcPr>" + content + "</w:tc>";
        }

        private static string Table(string grid, params string[] rows)
        {
            return "<w:tbl><w:tblGrid>" + grid + "</w:tblGrid>" + string.Concat(rows) + "</w:tbl>";
        }

        private const string Grid = "<w:gridCol w:w=\"1500\"/><w:gridCol w:w=\"3000\"/>";

        [TestMethod]
        public void TablesWithSpansAndHeaderRows()
        {
            var table = Table(Grid,
                "<w:tr><w:trPr><w:tblHeader/></w:trPr>" + Cell(P(R("h")), "<w:gridSpan w:val=\"2\"/>") + "</w:tr>",
                "<w:tr>" + Cell(P(R("a")), "<w:vMerge w:val=\"restart\"/>") + Cell(P(R("b"))) + "</w:tr>",
                "<w:tr>" + Cell(P(""), "<w:vMerge/>") + Cell(P(R("c"))) + "</w:tr>");
            Assert.AreEqual(
                "<table><tr><th colspan=\"2\" colwidth=\"300\"><p>h</p></th></tr>" +
                "<tr><td rowspan=\"2\" colwidth=\"100\"><p>a</p></td><td colwidth=\"200\"><p>b</p></td></tr>" +
                "<tr><td colwidth=\"200\"><p>c</p></td></tr></table>", Html(table));
        }

        [TestMethod]
        public void ANestedTableAndAPictureInATableAreLeftOutAndListed()
        {
            var inner = Table(Grid, "<w:tr>" + Cell(P(R("deep"))) + "</w:tr>");
            var result = Convert_(Table(Grid, "<w:tr>" + Cell(inner + P(Drawing() + R("kept"))) + "</w:tr>"),
                Rels(Rel("img", "media/a.png")), Binary("/word/media/a.png", Png(2, 2)));
            StringAssert.Contains(result.Html, "<p>deep</p>");
            StringAssert.Contains(result.Html, "<p>kept</p>");
            Assert.IsFalse(result.Html.Contains("<img"));
            Assert.AreEqual(1, result.Html.Split(new[] { "<table>" }, StringSplitOptions.None).Length - 1);
            Assert.AreEqual(2, result.Dropped.Count, string.Join(";", result.Dropped));
        }

        private const string TwoColumns = "<w:sectPr><w:type w:val=\"continuous\"/><w:cols w:num=\"2\"/></w:sectPr>";
        private const string ColumnBreak = "<w:r><w:br w:type=\"column\"/></w:r>";

        [TestMethod]
        public void ColumnsWithExplicitBreaks()
        {
            var body = P(R("left")) + P(ColumnBreak + R("right"), TwoColumns) + P(R("after")) +
                "<w:sectPr><w:type w:val=\"continuous\"/></w:sectPr>";
            Assert.AreEqual("<div data-columns><div data-column><p>left</p></div><div data-column><p>right</p></div></div><p>after</p>", Html(body));
        }

        [TestMethod]
        public void FlowedColumnsBecomeOneAndAreListed()
        {
            var result = Convert_(P(R("flowing"), TwoColumns));
            Assert.AreEqual("<p>flowing</p>", result.Html);
            Assert.IsTrue(result.Dropped.Any(d => d.Contains("column")), string.Join(";", result.Dropped));
        }

        [TestMethod]
        public void PicturesAreEmbeddedAndOtherFormatsBecomePng()
        {
            var rels = Rels(Rel("img", "media/a.bmp"));
            var html = Html(P(Drawing()), rels, Binary("/word/media/a.bmp", Png(3, 2, ImageFormat.Bmp)));
            StringAssert.StartsWith(html, "<p><img src=\"data:image/png;base64,");
            using (var image = Image.FromStream(new MemoryStream(SentPicture(html)))) Assert.AreEqual(3, image.Width);
        }

        [TestMethod]
        public void ACroppedPictureIsSentCropped()
        {
            var html = Html(P(Drawing(crop: "<a:srcRect l=\"25000\" r=\"25000\" b=\"50000\"/>")),
                Rels(Rel("img", "media/a.png")), Binary("/word/media/a.png", Png(40, 20)));
            using (var image = Image.FromStream(new MemoryStream(SentPicture(html))))
            {
                Assert.AreEqual(20, image.Width);
                Assert.AreEqual(10, image.Height);
            }
        }

        [TestMethod]
        public void LinkedAndUnreadablePicturesAreListedAndNoAddressIsSent()
        {
            var result = Convert_(P(Drawing("r:link=\"web\"") + R("x")), Rels(Rel("web", "https://example.com/a.png", true)));
            Assert.AreEqual("<p>x</p>", result.Html);
            Assert.AreEqual(1, result.Dropped.Count);
            var bad = Convert_(P(Drawing() + R("x")), Rels(Rel("img", "media/a.tif")), Binary("/word/media/a.tif", new byte[] { 1, 2, 3 }));
            Assert.AreEqual("<p>x</p>", bad.Html);
            Assert.AreEqual(1, bad.Dropped.Count);
        }

        private static string Section(int width, int height, int margin, string extra = "")
        {
            return "<w:sectPr>" + extra + "<w:pgSz w:w=\"" + width + "\" w:h=\"" + height + "\"/><w:pgMar w:left=\"" + margin + "\"/></w:sectPr>";
        }

        [TestMethod]
        public void PageSetupIsSentWhenItDiffers()
        {
            Assert.IsNull(Convert_(P(R("x")) + Section(11906, 16838, 1440)).Page);
            var page = Convert_(P(R("x")) + Section(15840, 12240, 700)).Page;
            Assert.AreEqual("letter", page["size"]);
            Assert.AreEqual(true, page["landscape"]);
            Assert.AreEqual("narrow", page["margin"]);
        }

        [TestMethod]
        public void HeaderAndFooterArePlainTextWithoutPageNumbers()
        {
            var footer = Xml("/word/footer1.xml", "ftr", P(R("Confidential  ") + "<w:fldSimple w:instr=\" PAGE \">" + R("1") + "</w:fldSimple>"));
            var result = Convert_(P(R("x")) + Section(11906, 16838, 1440, "<w:footerReference w:type=\"default\" r:id=\"f\"/>"),
                Rels(Rel("f", "footer1.xml")), footer);
            Assert.AreEqual("Confidential", result.Page["footer"]);
            Assert.AreEqual("", result.Page["header"]);
            Assert.IsTrue(result.Dropped.Any(d => d.Contains("page number")), string.Join(";", result.Dropped));
        }

        [TestMethod]
        public void HiddenTextIsNeverSent()
        {
            var styles = Styles(Style("H", "Secret", "<w:rPr><w:vanish/></w:rPr>"), Style("HC", "SecretRun", "<w:rPr><w:vanish/></w:rPr>", "character"));
            var table = Table(Grid, "<w:tr><w:trPr><w:hidden/></w:trPr>" + Cell(P(R("SECRET4"))) + "</w:tr>", "<w:tr>" + Cell(P(R("shown"))) + "</w:tr>");
            var html = Html(P(R("a") + R("SECRET1", "<w:vanish/>") + R("SECRET2", "<w:rStyle w:val=\"HC\"/>")) +
                P(R("SECRET3"), "<w:pStyle w:val=\"H\"/>") + table +
                P(Drawing(docPr: " hidden=\"1\"")), styles, Rels(Rel("img", "media/a.png")), Binary("/word/media/a.png", Png(2, 2)));
            Assert.IsFalse(html.Contains("SECRET"), html);
            Assert.IsFalse(html.Contains("<img"), html);
            StringAssert.Contains(html, "shown");
        }

        [TestMethod]
        public void FieldCodesAreNeverSentOnlyWhatTheFieldShows()
        {
            const string begin = "<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r>";
            const string separate = "<w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>";
            const string end = "<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>";
            Func<string, string> code = c => "<w:r><w:instrText>" + c + "</w:instrText></w:r>";
            // A field inside another's instruction: its result belongs to the instruction.
            var body = P(begin + code("IF ") + begin + code("DOCVARIABLE s") + separate + R("SECRET") + end + code(" = 1") + separate + R("shown") + end);
            Assert.AreEqual("<p>shown</p>", Html(body));
        }

        [TestMethod]
        public void TextAndAttributesAreEscaped()
        {
            Assert.AreEqual("<p>&lt;script&gt; &amp; &quot;q&quot;</p>", Html(P(R("&lt;script&gt; &amp; \"q\""))));
        }

        [TestMethod]
        public void WhatCantBeSentIsListed()
        {
            var shape = "<w:r><w:drawing><wp:anchor><a:graphic><a:graphicData uri=\"{0}\">{1}</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>";
            Func<string, string, string> drawing = (uri, inner) => string.Format(shape, uri, inner);
            var textBox = "<w:r><mc:AlternateContent><mc:Choice Requires=\"wps\"><w:drawing><wp:anchor><a:graphic><a:graphicData uri=\"http://schemas.microsoft.com/office/word/2010/wordprocessingShape\"><wps:wsp><wps:txbx><w:txbxContent>" +
                P(R("BOXED")) + "</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:textbox/></w:pict></mc:Fallback></mc:AlternateContent></w:r>";
            var result = Convert_(P(R("x") + textBox +
                drawing("http://schemas.openxmlformats.org/drawingml/2006/chart", "") +
                drawing("http://schemas.openxmlformats.org/drawingml/2006/diagram", "") +
                "<m:oMath><m:r><m:t>E</m:t></m:r></m:oMath><w:r><w:object/></w:r><w:r><w:sym w:char=\"F0FC\"/></w:r>" +
                "<w:r><w:endnoteReference w:id=\"1\"/></w:r><w:r><w:commentReference w:id=\"0\"/></w:r>"));
            Assert.AreEqual("<p>x</p>", result.Html);
            var all = string.Join(";", result.Dropped);
            foreach (var kind in new[] { "text box", "chart", "SmartArt", "equation", "embedded object", "symbol", "endnote", "comment" })
                StringAssert.Contains(all, kind);
        }

        [TestMethod]
        public void ARudrmClipRegionIsRefused()
        {
            var sdt = "<w:sdt><w:sdtPr><w:tag w:val=\"rudrm:abc\"/></w:sdtPr><w:sdtContent>" + P(R("x")) + "</w:sdtContent></w:sdt>";
            StringAssert.Contains(Refusal(sdt), "RUDRM");
        }

        [TestMethod]
        public void TrackedChangesAreRefused()
        {
            foreach (var body in new[]
            {
                P("<w:ins w:id=\"1\">" + R("x") + "</w:ins>"),
                P(R("a") + "<w:del w:id=\"1\"><w:r><w:delText>x</w:delText></w:r></w:del>"),
                P("<w:moveTo w:id=\"1\">" + R("x") + "</w:moveTo>"),
                P(R("x", "<w:rPrChange w:id=\"1\"/>")),
            })
                StringAssert.Contains(Refusal(body), "tracked changes");
        }

        [TestMethod]
        public void TheServersLimitsAreChecked()
        {
            StringAssert.Contains(Refusal(P(R(new string('a', 20001)))), "20,000");
            var many = new StringBuilder();
            for (var i = 0; i < 8001; i++) many.Append(P(R("a")));
            StringAssert.Contains(Refusal(many.ToString()), "8000");
            var drawings = string.Concat(Enumerable.Repeat(Drawing(), 501));
            StringAssert.Contains(Refusal(P(drawings), Rels(Rel("img", "media/a.png")), Binary("/word/media/a.png", Png(1, 1))), "500");
            var notes = Xml("/word/footnotes.xml", "footnotes", "<w:footnote w:id=\"1\">" + P(R(new string('n', 1001))) + "</w:footnote>");
            StringAssert.Contains(Refusal(P(R("x") + "<w:r><w:footnoteReference w:id=\"1\"/></w:r>"), notes), "1000");
        }

        [TestMethod]
        public void AnEmptyDocumentIsRefused()
        {
            StringAssert.Contains(Refusal(P("")), "empty");
        }
    }
}
