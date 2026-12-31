// A whole clip as a Word "Flat OPC" package: real paragraphs, side by side columns, tables and
// pictures, for Range.InsertXML into a region that holds whole paragraphs. The pictures travel as
// base64 inside it, so nothing is linked, pasted or written to disk. No Office types.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;

namespace Rudrm.Office
{
    /// <summary>The look of the place a clip is written to.</summary>
    /// <remarks>Called by: WriteBlocks() in Word's ClipManager, and CoreTests.</remarks>
    public sealed class RegionStyle
    {
        /// <summary>The font of the text around the clip.</summary>
        public string Font = "Calibri";
        /// <summary>Its size in points.</summary>
        public float Size = 11;
        /// <summary>The width between the page margins, in points.</summary>
        public float Width = 468;
        /// <summary>The viewer's number, to frame the clip with; null for no frame.</summary>
        public string Number;
    }

    /// <summary>Lays a clip's blocks out as Word paragraphs and tables.</summary>
    /// <remarks>Called by: WriteBlocks() in Word's ClipManager, and CoreTests.</remarks>
    public static class RegionXml
    {
        private const string W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        private const string Rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        private const string PkgRel = "http://schemas.openxmlformats.org/package/2006/relationships";
        private const string Draw = "http://schemas.openxmlformats.org/drawingml/2006/";
        private const int IndentTwips = 720;
        // Word puts a paragraph after a table anyway; this one is as low as it can be.
        private const string AfterTable = "<w:p><w:pPr><w:spacing w:before=\"0\" w:after=\"0\" w:line=\"20\" w:lineRule=\"exact\"/><w:rPr><w:sz w:val=\"2\"/></w:rPr></w:pPr></w:p>";

        // The frame's side cells, and the content rows' least height: room for the number on end.
        private const int SideTwips = 360;
        private const int FrameRowTwips = 600;
        // The sides repeat this often, so that a clip over several pages has them on each.
        private const int BlocksPerFrameRow = 3;
        // A row this long, or one with a picture, ends early: each side names the viewer once a row.
        private const int TextPerFrameRow = 400;

        /// <summary>One short plain paragraph: it goes into a sentence, where nothing can frame it.
        /// The limit is the agent's (INLINE_VIEWER_MARK_MAX).</summary>
        /// <remarks>Called by: Word's ClipManager, and CoreTests.</remarks>
        public static bool IsShort(IList<ClipBlock> blocks)
        {
            if (blocks.Count != 1) return false;
            var b = blocks[0];
            var text = b.Text ?? "";
            return b.Type == "p" && b.Place == null && b.Cell == null && text.Length <= 200 && text.IndexOf('\n') < 0;
        }

        /// <summary>The package for <c>Range.InsertXML</c>.</summary>
        /// <param name="blocks">The clip's blocks and pictures in reading order.</param>
        /// <param name="style">The surrounding text's look, and the room there is.</param>
        /// <returns>The package XML.</returns>
        /// <remarks>Called by: WriteBlocks() in Word's ClipManager, and CoreTests.</remarks>
        public static string Build(IList<ClipBlock> blocks, RegionStyle style)
        {
            var pictures = new List<StitchedPicture>();
            var width = style.Width;
            // Inside a frame there is less room: the sides, and Word's own cell margins.
            if (style.Number != null) width = Math.Max(width - 2 * SideTwips / 20f - 11, 36);
            var inner = new RegionStyle { Font = style.Font, Size = style.Size, Width = width };
            var groups = new List<string>();
            var ordered = 0;
            for (var i = 0; i < blocks.Count;)
            {
                var body = new StringBuilder();
                var first = blocks[i];
                var from = i;
                if (first.Place != null)
                {
                    while (i < blocks.Count && blocks[i].Place != null && blocks[i].Place[0] == first.Place[0]) i++;
                    Columns(body, blocks.Skip(from).Take(i - from).ToList(), first.Place[2], inner, pictures);
                    ordered = 0;
                }
                else if (first.Cell != null)
                {
                    while (i < blocks.Count && blocks[i].Cell != null && blocks[i].Cell[0] == first.Cell[0]) i++;
                    Table(body, blocks.Skip(from).Take(i - from).ToList(), inner, pictures);
                    ordered = 0;
                }
                else
                {
                    var limit = style.Number == null ? int.MaxValue : BlocksPerFrameRow;
                    var length = 0;
                    while (i < blocks.Count && i - from < limit && blocks[i].Place == null && blocks[i].Cell == null)
                    {
                        length += (blocks[i].Text ?? "").Length;
                        var tall = style.Number != null && (length >= TextPerFrameRow || blocks[i].Type == "picture");
                        i++;
                        if (tall) break;
                    }
                    Flow(body, blocks.Skip(from).Take(i - from), inner, inner.Width, pictures, ref ordered);
                }
                groups.Add(body.ToString());
            }
            return Package(style.Number == null ? string.Concat(groups) : Frame(groups, style), pictures);
        }

        /// <summary>
        /// The clip in a table with no lines, the viewer's number around it: along the top (repeated
        /// on every page), along the bottom, and on end down both sides. Called by: Build().
        /// </summary>
        private static string Frame(List<string> groups, RegionStyle style)
        {
            var middle = Math.Max(style.Width - 2 * SideTwips / 20f, 36);
            var number = Escape(style.Number);
            var mark = "<w:r><w:rPr><w:color w:val=\"808080\"/><w:spacing w:val=\"0\"/><w:sz w:val=\"14\"/></w:rPr><w:t xml:space=\"preserve\">";
            var p = "<w:p><w:pPr><w:spacing w:before=\"0\" w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/><w:jc w:val=\"center\"/></w:pPr>" + mark;
            var across = p + string.Join("   ", Enumerable.Repeat(number, Math.Max(1, (int)(style.Width / 60)))) + "</w:t></w:r></w:p>";
            var upright = p + number + "</w:t></w:r></w:p>";

            var sb = new StringBuilder("<w:tbl><w:tblPr><w:tblW w:w=\"");
            sb.Append(Twips(middle + 2 * SideTwips / 20f)).Append("\" w:type=\"dxa\"/><w:tblBorders>");
            foreach (var edge in new[] { "top", "left", "bottom", "right", "insideH", "insideV" })
                sb.Append("<w:").Append(edge).Append(" w:val=\"nil\"/>");
            sb.Append("</w:tblBorders><w:tblLayout w:type=\"fixed\"/><w:tblCellMar><w:left w:w=\"0\" w:type=\"dxa\"/><w:right w:w=\"0\" w:type=\"dxa\"/></w:tblCellMar></w:tblPr>");
            sb.Append("<w:tblGrid><w:gridCol w:w=\"").Append(N(SideTwips)).Append("\"/><w:gridCol w:w=\"").Append(Twips(middle))
              .Append("\"/><w:gridCol w:w=\"").Append(N(SideTwips)).Append("\"/></w:tblGrid>");

            var whole = "<w:tc><w:tcPr>" + CellWidth(middle + 2 * SideTwips / 20f) + "<w:gridSpan w:val=\"3\"/></w:tcPr>" + across + "</w:tc></w:tr>";
            sb.Append("<w:tr><w:trPr><w:tblHeader/></w:trPr>").Append(whole);
            foreach (var group in groups)
            {
                sb.Append("<w:tr><w:trPr><w:trHeight w:val=\"").Append(N(FrameRowTwips)).Append("\" w:hRule=\"atLeast\"/></w:trPr>");
                Side(sb, "btLr", upright);
                sb.Append("<w:tc><w:tcPr>").Append(CellWidth(middle)).Append("</w:tcPr>").Append(group)
                  .Append(group.EndsWith("</w:p>", StringComparison.Ordinal) || group.EndsWith("<w:p/>", StringComparison.Ordinal) ? "" : "<w:p/>")
                  .Append("</w:tc>");
                Side(sb, "tbRl", upright);
                sb.Append("</w:tr>");
            }
            sb.Append("<w:tr>").Append(whole);
            return sb.Append("</w:tbl>").Append(AfterTable).ToString();
        }

        /// <summary>One side of the frame on one row. Called by: Frame().</summary>
        private static void Side(StringBuilder sb, string direction, string paragraph)
        {
            sb.Append("<w:tc><w:tcPr>").Append(CellWidth(SideTwips / 20f)).Append("<w:textDirection w:val=\"").Append(direction)
              .Append("\"/><w:vAlign w:val=\"center\"/></w:tcPr>").Append(paragraph).Append("</w:tc>");
        }

        /// <summary>Two or three columns: a table with no lines. Called by: Build().</summary>
        private static void Columns(StringBuilder sb, List<ClipBlock> blocks, int count, RegionStyle style, List<StitchedPicture> pictures)
        {
            var width = style.Width / count;
            OpenTable(sb, Enumerable.Repeat(width, count), false);
            sb.Append("<w:tr>");
            for (var c = 0; c < count; c++)
            {
                sb.Append("<w:tc><w:tcPr>").Append(CellWidth(width)).Append("</w:tcPr>");
                Cell(sb, blocks.Where(b => b.Place[1] == c), style, width, pictures);
                sb.Append("</w:tc>");
            }
            sb.Append("</w:tr></w:tbl>").Append(AfterTable);
        }

        /// <summary>
        /// A table. A clip can hold part of one, so rows and columns are the ones it has.
        /// Called by: Build().
        /// </summary>
        private static void Table(StringBuilder sb, List<ClipBlock> blocks, RegionStyle style, List<StitchedPicture> pictures)
        {
            // Every place a cell covers, by row and column. A place two cells claim goes to the first.
            var grid = new Dictionary<long, int[]>();
            foreach (var cell in blocks.Select(b => b.Cell))
            {
                if (grid.ContainsKey(Key(cell[1], cell[2]))) continue;
                for (var r = 0; r < Math.Min(cell[4], 1000); r++)
                    for (var c = 0; c < cell[3]; c++)
                        if (!grid.ContainsKey(Key(cell[1] + r, cell[2] + c))) grid[Key(cell[1] + r, cell[2] + c)] = cell;
            }
            var rows = blocks.Select(b => b.Cell[1]).Distinct().OrderBy(r => r).ToList();
            var columns = grid.Keys.Select(k => (int)(k % KeyStep)).Distinct().OrderBy(c => c).ToList();
            // The widths the creator dragged; a column without one gets an even share.
            var widths = columns.Select(c =>
            {
                var set = blocks.Select(b => b.Cell).FirstOrDefault(x => x[2] == c && x[3] == 1 && x[6] > 0);
                return set == null ? 0f : set[6] * 0.75f;
            }).ToList();
            var even = widths.All(w => w > 0) ? 0 : Math.Max(style.Width / columns.Count, 1);
            widths = widths.Select(w => w > 0 ? w : even).ToList();
            var scale = Math.Min(1, style.Width / widths.Sum());
            widths = widths.Select(w => w * scale).ToList();

            OpenTable(sb, widths, true);
            foreach (var r in rows)
            {
                sb.Append("<w:tr>");
                for (var i = 0; i < columns.Count;)
                {
                    int[] cell;
                    if (!grid.TryGetValue(Key(r, columns[i]), out cell))
                    {
                        sb.Append("<w:tc><w:tcPr>").Append(CellWidth(widths[i])).Append("</w:tcPr><w:p/></w:tc>");
                        i++;
                        continue;
                    }
                    var span = 1;
                    int[] next;
                    while (i + span < columns.Count && grid.TryGetValue(Key(r, columns[i + span]), out next) && ReferenceEquals(next, cell)) span++;
                    var width = widths.Skip(i).Take(span).Sum();
                    sb.Append("<w:tc><w:tcPr>").Append(CellWidth(width));
                    if (span > 1) sb.Append("<w:gridSpan w:val=\"").Append(N(span)).Append("\"/>");
                    if (cell[4] > 1) sb.Append(cell[1] == r ? "<w:vMerge w:val=\"restart\"/>" : "<w:vMerge/>");
                    if (cell[5] == 1) sb.Append("<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"F2F2F2\"/>");
                    sb.Append("</w:tcPr>");
                    var mine = cell[1] == r ? blocks.Where(b => b.Cell[1] == cell[1] && b.Cell[2] == cell[2]) : Enumerable.Empty<ClipBlock>();
                    Cell(sb, mine, style, width, pictures);
                    sb.Append("</w:tc>");
                    i += span;
                }
                sb.Append("</w:tr>");
            }
            sb.Append("</w:tbl>").Append(AfterTable);
        }

        private const long KeyStep = 100000;
        /// <summary>A row and column as one number. Called by: Table().</summary>
        private static long Key(int row, int column) { return row * KeyStep + column; }

        /// <summary>A cell's paragraphs; Word refuses a cell without one. Called by: Columns(), Table().</summary>
        private static void Cell(StringBuilder sb, IEnumerable<ClipBlock> blocks, RegionStyle style, float width, List<StitchedPicture> pictures)
        {
            var before = sb.Length;
            var ordered = 0;
            Flow(sb, blocks, style, Math.Max(width - 11, 10), pictures, ref ordered); // Word's own cell margins
            if (sb.Length == before) sb.Append("<w:p/>");
        }

        /// <summary>Blocks one below the other. Called by: Build(), Cell().</summary>
        private static void Flow(StringBuilder sb, IEnumerable<ClipBlock> blocks, RegionStyle style, float width, List<StitchedPicture> pictures, ref int ordered)
        {
            foreach (var b in blocks)
            {
                var a = b.Align == "center" ? "center" : b.Align == "right" ? "right" : b.Align == "justify" ? "both" : "left";
                sb.Append("<w:p><w:pPr><w:spacing w:before=\"0\" w:after=\"120\" w:line=\"")
                  .Append(N(b.Spacing > 0 ? 240 * b.Spacing / 100 : 259)).Append("\" w:lineRule=\"auto\"/><w:ind w:left=\"")
                  .Append(N(b.Indent * IndentTwips)).Append("\"/><w:jc w:val=\"").Append(a).Append("\"/></w:pPr>");
                if (b.Type == "picture")
                {
                    pictures.Add(b.Picture);
                    Picture(sb, b.Picture, pictures.Count, width);
                    ordered = 0;
                }
                else
                {
                    var laid = RichLayout.Build(new[] { b }, "\v", "\v", ordered);
                    ordered = b.Type == "ordered" ? ordered + 1 : 0;
                    Runs(sb, laid, style);
                }
                sb.Append("</w:p>");
            }
        }

        /// <summary>A block's text, cut where its formatting changes. Called by: Flow().</summary>
        private static void Runs(StringBuilder sb, LaidOut laid, RegionStyle style)
        {
            var cuts = new SortedSet<int> { 0, laid.Text.Length };
            foreach (var r in laid.Runs) { cuts.Add(r.Start); cuts.Add(r.Start + r.Length); }
            var at = cuts.ToList();
            for (var i = 0; i + 1 < at.Count; i++)
            {
                var from = at[i];
                bool bold = false, italic = false, underline = false, strike = false, sub = false, sup = false;
                string font = style.Font, color = null, highlight = null;
                var size = style.Size;
                // Later runs win, as when they are applied one after the other.
                foreach (var r in laid.Runs.Where(r => r.Start <= from && from < r.Start + r.Length))
                {
                    bold |= r.Bold;
                    italic |= r.Italic;
                    underline |= r.Underline;
                    strike |= r.Strike;
                    if (r.Mono) font = "Consolas";
                    if (r.Font != null) font = r.Font;
                    if (r.SizeFactor > 0) size = style.Size * r.SizeFactor;
                    if (r.Subscript) sub = true;
                    if (r.Superscript) sup = true;
                    color = r.Color ?? color;
                    highlight = r.Highlight ?? highlight;
                }
                // The order of these elements is fixed by the file format.
                var f = Escape(font);
                sb.Append("<w:r><w:rPr><w:rFonts w:ascii=\"").Append(f).Append("\" w:hAnsi=\"").Append(f).Append("\" w:cs=\"").Append(f).Append("\"/>");
                if (bold) sb.Append("<w:b/>");
                if (italic) sb.Append("<w:i/>");
                if (strike) sb.Append("<w:strike/>");
                if (color != null) sb.Append("<w:color w:val=\"").Append(color.Substring(1)).Append("\"/>");
                var half = N(Math.Max(2, (long)Math.Round(size * 2)));
                sb.Append("<w:sz w:val=\"").Append(half).Append("\"/><w:szCs w:val=\"").Append(half).Append("\"/>");
                if (underline) sb.Append("<w:u w:val=\"single\"/>");
                if (highlight != null) sb.Append("<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"").Append(highlight.Substring(1)).Append("\"/>");
                if (sub || sup) sb.Append("<w:vertAlign w:val=\"").Append(sup ? "superscript" : "subscript").Append("\"/>");
                sb.Append("</w:rPr>");
                Text(sb, laid.Text.Substring(from, at[i + 1] - from));
                sb.Append("</w:r>");
            }
        }

        /// <summary>Text with its line breaks and tabs. Called by: Runs().</summary>
        private static void Text(StringBuilder sb, string text)
        {
            var start = 0;
            for (var i = 0; i <= text.Length; i++)
            {
                if (i < text.Length && text[i] != '\v' && text[i] != '\t') continue;
                if (i > start) sb.Append("<w:t xml:space=\"preserve\">").Append(Escape(text.Substring(start, i - start))).Append("</w:t>");
                if (i < text.Length) sb.Append(text[i] == '\t' ? "<w:tab/>" : "<w:br/>");
                start = i + 1;
            }
        }

        /// <summary>One picture, no wider than its place. Called by: Flow().</summary>
        private static void Picture(StringBuilder sb, StitchedPicture pic, int id, float width)
        {
            var cx = pic.Width * 9525L; // 96 dpi, in EMUs
            var cy = pic.Height * 9525L;
            var max = (long)(width * 12700);
            if (cx > max) { cy = Math.Max(1, cy * max / cx); cx = max; }
            var size = "cx=\"" + N(cx) + "\" cy=\"" + N(cy) + "\"";
            const string name = "RUDRM protected picture";
            sb.Append("<w:r><w:drawing><wp:inline distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\"><wp:extent ").Append(size)
              .Append("/><wp:docPr id=\"").Append(N(id)).Append("\" name=\"").Append(name).Append("\" descr=\"\"/>")
              .Append("<a:graphic><a:graphicData uri=\"").Append(Draw).Append("picture\"><pic:pic><pic:nvPicPr><pic:cNvPr id=\"").Append(N(id))
              .Append("\" name=\"").Append(name).Append("\"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed=\"rId").Append(N(id))
              .Append("\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext ").Append(size)
              .Append("/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>");
        }

        /// <summary>A table's start, up to its first row. Called by: Columns(), Table().</summary>
        private static void OpenTable(StringBuilder sb, IEnumerable<float> widths, bool lines)
        {
            var list = widths.ToList();
            sb.Append("<w:tbl><w:tblPr><w:tblW w:w=\"").Append(Twips(list.Sum())).Append("\" w:type=\"dxa\"/><w:tblBorders>");
            foreach (var side in new[] { "top", "left", "bottom", "right", "insideH", "insideV" })
                sb.Append("<w:").Append(side).Append(lines ? " w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"A6A6A6\"/>" : " w:val=\"nil\"/>");
            sb.Append("</w:tblBorders><w:tblLayout w:type=\"fixed\"/></w:tblPr><w:tblGrid>");
            foreach (var w in list) sb.Append("<w:gridCol w:w=\"").Append(Twips(w)).Append("\"/>");
            sb.Append("</w:tblGrid>");
        }

        /// <summary>Called by: Columns(), Table().</summary>
        private static string CellWidth(float points) { return "<w:tcW w:w=\"" + Twips(points) + "\" w:type=\"dxa\"/>"; }
        /// <summary>Points as twentieths of one. Called by: OpenTable(), CellWidth().</summary>
        private static string Twips(float points) { return N((long)Math.Round(points * 20)); }
        /// <summary>A number the same in every language. Called by: everything that writes one.</summary>
        private static string N(long n) { return n.ToString(CultureInfo.InvariantCulture); }

        /// <summary>Text that is safe in XML; characters XML can't hold are left out.</summary>
        /// <remarks>Called by: Runs(), Text().</remarks>
        private static string Escape(string s)
        {
            var sb = new StringBuilder(s.Length);
            for (var i = 0; i < s.Length; i++)
            {
                var c = s[i];
                if (char.IsHighSurrogate(c) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1])) { sb.Append(c).Append(s[++i]); continue; }
                if (!System.Xml.XmlConvert.IsXmlChar(c)) continue;
                sb.Append(c == '&' ? "&amp;" : c == '<' ? "&lt;" : c == '>' ? "&gt;" : c == '"' ? "&quot;" : c.ToString());
            }
            return sb.ToString();
        }

        /// <summary>The parts around the body. Called by: Build().</summary>
        private static string Package(string body, List<StitchedPicture> pictures)
        {
            const string relType = "application/vnd.openxmlformats-package.relationships+xml";
            var sb = new StringBuilder("<?xml version=\"1.0\" standalone=\"yes\"?><?mso-application progid=\"Word.Document\"?>");
            sb.Append("<pkg:package xmlns:pkg=\"http://schemas.microsoft.com/office/2006/xmlPackage\">");
            sb.Append("<pkg:part pkg:name=\"/_rels/.rels\" pkg:contentType=\"").Append(relType).Append("\"><pkg:xmlData><Relationships xmlns=\"").Append(PkgRel)
              .Append("\"><Relationship Id=\"rId1\" Type=\"").Append(Rel).Append("/officeDocument\" Target=\"word/document.xml\"/></Relationships></pkg:xmlData></pkg:part>");
            sb.Append("<pkg:part pkg:name=\"/word/_rels/document.xml.rels\" pkg:contentType=\"").Append(relType).Append("\"><pkg:xmlData><Relationships xmlns=\"").Append(PkgRel).Append("\">");
            for (var i = 1; i <= pictures.Count; i++)
                sb.Append("<Relationship Id=\"rId").Append(N(i)).Append("\" Type=\"").Append(Rel).Append("/image\" Target=\"media/image").Append(N(i)).Append(".png\"/>");
            sb.Append("</Relationships></pkg:xmlData></pkg:part>");
            sb.Append("<pkg:part pkg:name=\"/word/document.xml\" pkg:contentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"><pkg:xmlData>")
              .Append("<w:document xmlns:w=\"").Append(W).Append("\" xmlns:r=\"").Append(Rel).Append("\" xmlns:wp=\"").Append(Draw).Append("wordprocessingDrawing\" xmlns:a=\"")
              .Append(Draw).Append("main\" xmlns:pic=\"").Append(Draw).Append("picture\"><w:body>").Append(body).Append("</w:body></w:document></pkg:xmlData></pkg:part>");
            for (var i = 1; i <= pictures.Count; i++)
                sb.Append("<pkg:part pkg:name=\"/word/media/image").Append(N(i)).Append(".png\" pkg:contentType=\"image/png\" pkg:compression=\"store\"><pkg:binaryData>")
                  .Append(Convert.ToBase64String(pictures[i - 1].Png, Base64FormattingOptions.InsertLineBreaks)).Append("</pkg:binaryData></pkg:part>");
            return sb.Append("</pkg:package>").ToString();
        }
    }
}
