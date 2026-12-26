// A Word "Flat OPC" package holding one inline picture, for Range.InsertXML. The PNG travels
// as base64 binary data inside the package, so the picture is embedded in the document: no
// file, no clipboard, no link (the blip uses r:embed, never r:link, and there is no external
// relationship). No Office types here, so the Smoke project can check the text.
//
// A .docx file is a zip of XML and image "parts" (the Open Packaging Conventions, OPC), tied
// together by "relationships": small XML files that give each link an id such as rId1. "Flat"
// OPC is the same parts written into one XML text instead of a zip. A "blip" is the element
// that points at the image data.

using System;
using System.Globalization;
using System.Text;

namespace Rudrm.Office
{
    /// <summary>
    /// Builds a Word "Flat OPC" package holding one inline picture, for
    /// <c>Range.InsertXML</c>.
    /// </summary>
    /// <remarks>
    /// The PNG travels as base64 binary data inside the package, so the picture
    /// is embedded in the document: no file, no clipboard, no link. The blip
    /// uses <c>r:embed</c>, never <c>r:link</c>, and there is no external
    /// relationship. No Office types here, so the Smoke project can check it.
    /// Called by: WriteRegion() in Word's ClipManager, Rudrm.Office.Smoke, and CoreTests.
    /// </remarks>
    public static class FlatOpc
    {
        /// <summary>Office measures in EMUs (English Metric Units): 914400 to the inch.</summary>
        private const long EmuPerPixel = 9525;          // 96 dpi
        /// <summary>The widest a picture is drawn.</summary>
        private const long MaxWidthEmu = 6L * 914400;   // 6 inches, fits a normal page

        /// <summary>
        /// The Flat OPC package for one picture, sized to fit a normal page
        /// (capped at 6 inches wide, aspect preserved).
        /// </summary>
        /// <param name="pic">The stitched picture bytes and pixel size.</param>
        /// <param name="name">Display name for the picture object (XML-escaped).</param>
        /// <returns>The package XML, ready for <c>Range.InsertXML</c>.</returns>
        /// <remarks>Called by: WriteRegion() in Word's ClipManager, Rudrm.Office.Smoke, and
        /// CoreTests.</remarks>
        public static string InlinePicture(StitchedPicture pic, string name)
        {
            var cx = pic.Width * EmuPerPixel;
            var cy = pic.Height * EmuPerPixel;
            if (cx > MaxWidthEmu)
            {
                cy = cy * MaxWidthEmu / cx;
                cx = MaxWidthEmu;
            }
            var w = cx.ToString(CultureInfo.InvariantCulture);
            var h = cy.ToString(CultureInfo.InvariantCulture);
            var n = Escape(name);
            var sb = new StringBuilder();
            sb.Append("<?xml version=\"1.0\" standalone=\"yes\"?>");
            sb.Append("<?mso-application progid=\"Word.Document\"?>");
            sb.Append("<pkg:package xmlns:pkg=\"http://schemas.microsoft.com/office/2006/xmlPackage\">");
            // Part 1: says that word/document.xml is the main document.
            sb.Append("<pkg:part pkg:name=\"/_rels/.rels\" pkg:contentType=\"application/vnd.openxmlformats-package.relationships+xml\">");
            sb.Append("<pkg:xmlData><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">");
            sb.Append("<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>");
            sb.Append("</Relationships></pkg:xmlData></pkg:part>");
            // Part 2: the document's own relationships; rId1 is the image.
            sb.Append("<pkg:part pkg:name=\"/word/_rels/document.xml.rels\" pkg:contentType=\"application/vnd.openxmlformats-package.relationships+xml\">");
            sb.Append("<pkg:xmlData><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">");
            sb.Append("<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"media/image1.png\"/>");
            sb.Append("</Relationships></pkg:xmlData></pkg:part>");
            // Part 3: the document: one paragraph holding one inline drawing.
            sb.Append("<pkg:part pkg:name=\"/word/document.xml\" pkg:contentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\">");
            sb.Append("<pkg:xmlData><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" ");
            sb.Append("xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" ");
            sb.Append("xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" ");
            sb.Append("xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" ");
            sb.Append("xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">");
            sb.Append("<w:body><w:p><w:r><w:drawing>");
            sb.Append("<wp:inline distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\">");
            sb.Append("<wp:extent cx=\"").Append(w).Append("\" cy=\"").Append(h).Append("\"/>");
            sb.Append("<wp:docPr id=\"1\" name=\"").Append(n).Append("\" descr=\"\"/>");
            sb.Append("<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect=\"1\"/></wp:cNvGraphicFramePr>");
            sb.Append("<a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">");
            sb.Append("<pic:pic><pic:nvPicPr><pic:cNvPr id=\"0\" name=\"").Append(n).Append("\"/><pic:cNvPicPr/></pic:nvPicPr>");
            sb.Append("<pic:blipFill><a:blip r:embed=\"rId1\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>");
            sb.Append("<pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"").Append(w).Append("\" cy=\"").Append(h).Append("\"/></a:xfrm>");
            sb.Append("<a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>");
            sb.Append("</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document></pkg:xmlData></pkg:part>");
            // Part 4: the PNG itself as base64, which is how binary data fits in XML.
            sb.Append("<pkg:part pkg:name=\"/word/media/image1.png\" pkg:contentType=\"image/png\" pkg:compression=\"store\">");
            sb.Append("<pkg:binaryData>").Append(Convert.ToBase64String(pic.Png, Base64FormattingOptions.InsertLineBreaks)).Append("</pkg:binaryData></pkg:part>");
            sb.Append("</pkg:package>");
            return sb.ToString();
        }

        /// <summary>
        /// Replaces the characters that have a meaning in XML, so a name can't break the package.
        /// </summary>
        /// <param name="s">Any text; null counts as empty.</param>
        /// <returns>Text that is safe inside an attribute in double quotes.</returns>
        /// <remarks>Called by: InlinePicture().</remarks>
        private static string Escape(string s)
        {
            return (s ?? "").Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;").Replace("\"", "&quot;");
        }
    }
}
