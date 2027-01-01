// Turns a Word document (Flat OPC, as Document.Content.WordOpenXML returns it) into the HTML that
// POST /api/content takes for a document, for "Send to RUDRM". No Office types, so it is tested with
// XML strings (Rudrm.Office.Tests/WordToHtmlTests.cs). server/server/utils/document.ts is the
// specification of what the server accepts.
//
// Two rules hold throughout: nothing the person can't see is sent (hidden text, field codes, the
// cut-off part of a picture, comments, properties), and nothing is left out without being listed.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace Rudrm.Office
{
    /// <summary>A document that can't be sent; the message is shown to the person.</summary>
    public sealed class WordToHtmlException : Exception
    {
        public WordToHtmlException(string message) : base(message) { }
    }

    public sealed class Converted
    {
        public string Html;
        /// <summary>Page setup as POST /api/content takes it; null when it is the default.</summary>
        public Dictionary<string, object> Page;
        /// <summary>What was left out or changed, one line per kind with a count.</summary>
        public List<string> Dropped;
    }

    public static class WordToHtml
    {
        /// <summary>Converts a whole document.</summary>
        /// <exception cref="WordToHtmlException">The document holds a RUDRM clip or tracked
        /// changes, is empty, or is over a server limit.</exception>
        /// <remarks>Called by: SendDocument in the Word add-in.</remarks>
        public static Converted Convert(string flatOpc)
        {
            return new Conversion(flatOpc).Run();
        }

        private sealed class Conversion
        {
            private static readonly XNamespace Pkg = "http://schemas.microsoft.com/office/2006/xmlPackage";
            private static readonly XNamespace W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
            private static readonly XNamespace R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
            private static readonly XNamespace A = "http://schemas.openxmlformats.org/drawingml/2006/main";
            private static readonly XNamespace Wp = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
            private static readonly XNamespace Mc = "http://schemas.openxmlformats.org/markup-compatibility/2006";
            private static readonly XNamespace M = "http://schemas.openxmlformats.org/officeDocument/2006/math";

            // server/server/utils/document.ts DOC_LIMITS.
            private const int MaxBlocks = 8000, MaxBlockChars = 20000, MaxImages = 500, MaxImageBytes = 15 * 1024 * 1024;
            private const int MaxFootnotes = 200, MaxFootnoteChars = 1000, MaxHtmlBytes = 40 * 1024 * 1024, PageTextMax = 200;
            private const string Clip = "rudrm:"; // ClipManager.TagPrefix in the add-ins

            private readonly Dictionary<string, XElement> _xml = new Dictionary<string, XElement>(StringComparer.OrdinalIgnoreCase);
            private readonly Dictionary<string, string> _binary = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            private readonly Dictionary<string, XElement> _styles = new Dictionary<string, XElement>();
            private readonly Dictionary<string, int> _dropped = new Dictionary<string, int>();
            private readonly List<string> _droppedOrder = new List<string>();
            private XElement _defaultRun, _defaultParagraph;
            private string _defaultStyle;
            private int _bodyHalfPoints;
            private int _blocks, _images, _footnotes;

            /// <summary>Open fields, outermost first; true once its shown result has begun.</summary>
            private readonly List<Field> _fields = new List<Field>();
            private sealed class Field { public bool Shown; public readonly StringBuilder Code = new StringBuilder(); }

            public Conversion(string flatOpc)
            {
                XElement package;
                try { package = XDocument.Parse(flatOpc, LoadOptions.PreserveWhitespace).Root; }
                catch (System.Xml.XmlException) { throw new WordToHtmlException("Word's copy of the document couldn't be read."); }
                foreach (var part in package.Elements(Pkg + "part"))
                {
                    var name = (string)part.Attribute(Pkg + "name");
                    var data = part.Element(Pkg + "xmlData");
                    if (data != null) _xml[name] = data.Elements().FirstOrDefault();
                    else _binary[name] = (string)part.Element(Pkg + "binaryData");
                }
                LoadStyles();
            }

            private XElement Part(string name)
            {
                XElement e;
                return _xml.TryGetValue(name, out e) ? e : null;
            }

            private static string Val(XElement e)
            {
                return e == null ? null : (string)e.Attribute(W + "val");
            }

            private static int? Number(string s)
            {
                int n;
                return int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out n) ? n : (int?)null;
            }

            /// <summary>An on/off property: present without a value means on.</summary>
            private static bool On(XElement properties, string name)
            {
                var e = properties.Element(W + name);
                if (e == null) return false;
                var v = Val(e);
                return v != "0" && v != "false" && v != "off" && v != "none";
            }

            private void Drop(string kind)
            {
                if (!_dropped.ContainsKey(kind))
                {
                    _dropped[kind] = 0;
                    _droppedOrder.Add(kind);
                }
                _dropped[kind]++;
            }

            // --- styles ----------------------------------------------------------------------

            private void LoadStyles()
            {
                var styles = Part("/word/styles.xml");
                if (styles != null)
                {
                    foreach (var s in styles.Elements(W + "style"))
                    {
                        var id = (string)s.Attribute(W + "styleId");
                        if (id == null) continue;
                        _styles[id] = s;
                        var isDefault = (string)s.Attribute(W + "default");
                        if ((string)s.Attribute(W + "type") == "paragraph" && (isDefault == "1" || isDefault == "true")) _defaultStyle = id;
                    }
                    var defaults = styles.Element(W + "docDefaults");
                    if (defaults != null)
                    {
                        _defaultRun = defaults.Element(W + "rPrDefault")?.Element(W + "rPr");
                        _defaultParagraph = defaults.Element(W + "pPrDefault")?.Element(W + "pPr");
                    }
                }
                var body = Merge(new[] { _defaultRun }.Concat(Chain(_defaultStyle).Select(s => s.Element(W + "rPr"))));
                _bodyHalfPoints = Number(Val(body.Element(W + "sz"))) ?? 20;
            }

            /// <summary>The style and those it is based on, the base first.</summary>
            private IEnumerable<XElement> Chain(string id)
            {
                var chain = new List<XElement>();
                XElement style;
                while (id != null && _styles.TryGetValue(id, out style) && !chain.Contains(style))
                {
                    chain.Insert(0, style);
                    id = Val(style.Element(W + "basedOn"));
                }
                return chain;
            }

            /// <summary>Properties laid over one another; a later one replaces an earlier one by name.</summary>
            private static XElement Merge(IEnumerable<XElement> layers)
            {
                var byName = new Dictionary<XName, XElement>();
                var order = new List<XName>();
                foreach (var layer in layers)
                {
                    if (layer == null) continue;
                    foreach (var e in layer.Elements())
                    {
                        if (!byName.ContainsKey(e.Name)) order.Add(e.Name);
                        byName[e.Name] = e;
                    }
                }
                return new XElement(W + "merged", order.Select(n => new XElement(byName[n])));
            }

            // --- the walk ----------------------------------------------------------------------

            private enum Kind { Paragraph, PageBreak, ColumnBreak, Table }

            private sealed class Item
            {
                public Kind Kind;
                public string Tag = "p", Attributes = "", Inner = "";
                public string ListId; // a list paragraph when not null
                public int Level;
                public bool Ordered, HasContent;
            }

            /// <summary>One paragraph, or a part of it between breaks, as it is written.</summary>
            private sealed class Line
            {
                public readonly StringBuilder Html = new StringBuilder();
                private string _open = "", _close = "";
                public int Characters;
                public bool Pictures;

                public void Text(string open, string close, string escaped, int characters)
                {
                    if (open != _open)
                    {
                        Html.Append(_close).Append(open);
                        _open = open;
                        _close = close;
                    }
                    Html.Append(escaped);
                    Characters += characters;
                }

                /// <summary>Something that goes outside any formatting.</summary>
                public void Raw(string html)
                {
                    Html.Append(_close);
                    _open = _close = "";
                    Html.Append(html);
                }
            }

            private sealed class Context
            {
                public string Part;
                public bool InCell, HeaderFooter;
                public XElement TableRun; // the table style's run properties
            }

            public Converted Run()
            {
                var document = Part("/word/document.xml");
                var body = document?.Element(W + "body");
                if (body == null) throw new WordToHtmlException("Word's copy of the document couldn't be read.");
                Refuse();

                var html = new StringBuilder();
                var section = new List<XElement>();
                var sections = new List<KeyValuePair<List<XElement>, XElement>>();
                foreach (var block in Blocks(body))
                {
                    if (block.Name == W + "sectPr") continue;
                    section.Add(block);
                    var ends = block.Element(W + "pPr")?.Element(W + "sectPr");
                    if (ends == null) continue;
                    sections.Add(new KeyValuePair<List<XElement>, XElement>(section, ends));
                    section = new List<XElement>();
                }
                var last = body.Element(W + "sectPr");
                sections.Add(new KeyValuePair<List<XElement>, XElement>(section, last));

                var context = new Context { Part = "/word/document.xml" };
                for (var i = 0; i < sections.Count; i++)
                {
                    var properties = sections[i].Value;
                    // A section starts on a new page unless it says otherwise.
                    var type = Val(properties?.Element(W + "type"));
                    if (i > 0 && sections[i].Key.Count > 0 && type != "continuous" && type != "nextColumn") html.Append("<div data-page-break></div>");
                    var items = new List<Item>();
                    foreach (var block in sections[i].Key) Block(block, context, items);
                    Write(html, items, Number((string)properties?.Element(W + "cols")?.Attribute(W + "num")) ?? 1);
                }

                if (_blocks == 0) throw new WordToHtmlException("The document is empty.");
                var page = Page(sections[0].Value ?? last);
                var result = html.ToString();
                if (Encoding.UTF8.GetByteCount(result) > MaxHtmlBytes) throw new WordToHtmlException("The document is over 40 MB.");
                return new Converted
                {
                    Html = result,
                    Page = page,
                    Dropped = _droppedOrder.Select(k => k + " (" + _dropped[k] + ")").ToList(),
                };
            }

            /// <summary>Documents that mustn't be sent at all, wherever in them the reason is.</summary>
            private void Refuse()
            {
                var tracked = new HashSet<string> { "ins", "del", "moveFrom", "moveTo", "cellIns", "cellDel", "cellMerge", "numberingChange", "tblGridChange" };
                foreach (var part in _xml.Where(p => p.Key.StartsWith("/word/", StringComparison.OrdinalIgnoreCase) && p.Value != null
                    && p.Key != "/word/styles.xml" && p.Key != "/word/numbering.xml"))
                {
                    foreach (var e in part.Value.DescendantsAndSelf().Where(e => e.Name.Namespace == W))
                    {
                        if (e.Name.LocalName == "tag" && (Val(e) ?? "").StartsWith(Clip, StringComparison.OrdinalIgnoreCase))
                            throw new WordToHtmlException("This document holds a RUDRM protected clip. Protected content can't be sent again; remove the clip first.");
                        if (tracked.Contains(e.Name.LocalName) || e.Name.LocalName.EndsWith("PrChange", StringComparison.Ordinal))
                            throw new WordToHtmlException("This document has tracked changes. Accept or reject them all, then send it.");
                    }
                }
            }

            /// <summary>Paragraphs and tables, looking through content controls and the like.</summary>
            private IEnumerable<XElement> Blocks(XElement parent)
            {
                foreach (var e in parent.Elements())
                {
                    if (e.Name == W + "p" || e.Name == W + "tbl" || e.Name == W + "sectPr") yield return e;
                    else if (e.Name == W + "sdt" || e.Name == W + "sdtContent" || e.Name == W + "customXml")
                    {
                        foreach (var inner in Blocks(e)) yield return inner;
                    }
                    else if (e.Name == M + "oMathPara") Drop("equations");
                    else if (e.Name == W + "altChunk") Drop("embedded documents");
                }
            }

            private void Block(XElement block, Context context, List<Item> items)
            {
                if (block.Name == W + "tbl") Table(block, context, items);
                else Paragraph(block, context, items);
            }

            private void Paragraph(XElement p, Context context, List<Item> items)
            {
                var direct = p.Element(W + "pPr");
                var styleId = Val(direct?.Element(W + "pStyle")) ?? _defaultStyle;
                var chain = Chain(styleId).ToList();
                var properties = Merge(new[] { _defaultParagraph }.Concat(chain.Select(s => s.Element(W + "pPr"))).Concat(new[] { direct }));
                var names = chain.Select(s => (Val(s.Element(W + "name")) ?? "").ToLowerInvariant()).ToList();

                var shape = new Item { Kind = Kind.Paragraph };
                var outline = Number(Val(properties.Element(W + "outlineLvl")));
                var numbering = NumberingOf(properties);
                if (outline >= 0 && outline < 9)
                {
                    shape.Tag = "h" + (Math.Min(outline.Value, 5) + 1);
                    if (numbering != null) Drop("heading numbers");
                }
                else if (names.Contains("title")) shape.Attributes = " data-style=\"title\"";
                else if (names.Contains("subtitle")) shape.Attributes = " data-style=\"subtitle\"";
                else if (names.Contains("intense quote")) { shape.Tag = "blockquote"; shape.Attributes = " data-style=\"intense\""; }
                else if (names.Contains("quote")) shape.Tag = "blockquote";
                else if (numbering != null)
                {
                    shape.Tag = "li";
                    shape.ListId = numbering.Item1;
                    shape.Level = numbering.Item2;
                    shape.Ordered = numbering.Item3;
                }
                shape.Attributes += ParagraphAttributes(properties, shape.ListId != null);

                var lines = new List<Line> { new Line() };
                var breaks = new List<Kind>(); // breaks[i] comes after lines[i]
                if (On(properties, "pageBreakBefore") && !context.InCell) items.Add(new Item { Kind = Kind.PageBreak });
                Action<Kind> split = kind =>
                {
                    if (context.InCell || context.HeaderFooter) return;
                    breaks.Add(kind);
                    lines.Add(new Line());
                };
                Inline(p, context, chain, lines, split, false);

                for (var i = 0; i < lines.Count; i++)
                {
                    var line = lines[i];
                    line.Raw("");
                    if (line.Characters > MaxBlockChars) throw new WordToHtmlException("A paragraph is over 20,000 characters. Split it, then send again.");
                    var has = line.Characters > 0 || line.Pictures;
                    // A part left empty by a break isn't a paragraph of its own.
                    if (has || lines.Count == 1)
                    {
                        if (has && ++_blocks > MaxBlocks) throw new WordToHtmlException("The document is over " + MaxBlocks + " blocks.");
                        items.Add(new Item
                        {
                            Kind = Kind.Paragraph, Tag = shape.Tag, Attributes = shape.Attributes, ListId = shape.ListId,
                            Level = shape.Level, Ordered = shape.Ordered, Inner = line.Html.ToString(), HasContent = has,
                        });
                    }
                    if (i < breaks.Count) items.Add(new Item { Kind = breaks[i] });
                }
            }

            private static string ParagraphAttributes(XElement properties, bool inList)
            {
                var style = new List<string>();
                var jc = Val(properties.Element(W + "jc"));
                if (jc == "center") style.Add("text-align:center");
                else if (jc == "right" || jc == "end") style.Add("text-align:right");
                else if (jc == "both" || jc == "distribute") style.Add("text-align:justify");

                var spacing = properties.Element(W + "spacing");
                var rule = (string)spacing?.Attribute(W + "lineRule");
                var line = Number((string)spacing?.Attribute(W + "line"));
                if (line > 0 && (rule == null || rule == "auto"))
                {
                    var ratio = line.Value / 240.0;
                    var nearest = new[] { 1, 1.15, 1.5, 2, 2.5 }.OrderBy(v => Math.Abs(v - ratio)).First();
                    if (nearest != 1) style.Add("line-height:" + nearest.ToString(CultureInfo.InvariantCulture));
                }
                var result = style.Count == 0 ? "" : " style=\"" + string.Join(";", style) + "\"";

                if (inList) return result; // the list indents it
                var indent = properties.Element(W + "ind");
                var left = Number((string)indent?.Attribute(W + "left") ?? (string)indent?.Attribute(W + "start"));
                var steps = left > 0 ? Math.Min(8, (int)Math.Round(left.Value / 720.0, MidpointRounding.AwayFromZero)) : 0;
                return steps > 0 ? result + " data-indent=\"" + steps + "\"" : result;
            }

            /// <summary>The list a paragraph is in: its number id, level and whether it counts.</summary>
            private Tuple<string, int, bool> NumberingOf(XElement properties)
            {
                var numPr = properties.Element(W + "numPr");
                var id = Val(numPr?.Element(W + "numId"));
                if (id == null || id == "0") return null;
                var level = Math.Max(0, Math.Min(8, Number(Val(numPr.Element(W + "ilvl"))) ?? 0));
                var format = LevelFormat(id, level, 0);
                return format == "none" ? null : Tuple.Create(id, level, format != "bullet");
            }

            private string LevelFormat(string numId, int level, int depth)
            {
                var numbering = Part("/word/numbering.xml");
                var num = numbering?.Elements(W + "num").FirstOrDefault(n => (string)n.Attribute(W + "numId") == numId);
                if (num == null) return "bullet";
                Func<XElement, XElement> levelOf = parent => parent?.Elements(W + "lvl")
                    .FirstOrDefault(l => (string)l.Attribute(W + "ilvl") == level.ToString(CultureInfo.InvariantCulture));
                var replaced = levelOf(num.Elements(W + "lvlOverride")
                    .FirstOrDefault(o => (string)o.Attribute(W + "ilvl") == level.ToString(CultureInfo.InvariantCulture)));
                var abstractId = Val(num.Element(W + "abstractNumId"));
                var definition = numbering.Elements(W + "abstractNum").FirstOrDefault(a => (string)a.Attribute(W + "abstractNumId") == abstractId);
                var link = Val(definition?.Element(W + "numStyleLink"));
                if (replaced == null && link != null && depth < 3)
                {
                    var linked = Val(Merge(Chain(link).Select(s => s.Element(W + "pPr"))).Element(W + "numPr")?.Element(W + "numId"));
                    if (linked != null) return LevelFormat(linked, level, depth + 1);
                }
                return Val((replaced ?? levelOf(definition))?.Element(W + "numFmt")) ?? "decimal";
            }

            // --- inside a paragraph ------------------------------------------------------------

            private void Inline(XElement parent, Context context, List<XElement> paragraph, List<Line> lines, Action<Kind> split, bool link)
            {
                foreach (var e in parent.Elements())
                {
                    if (e.Name == W + "r") Run(e, context, paragraph, lines, split, link);
                    else if (e.Name == W + "hyperlink") Inline(e, context, paragraph, lines, split, true);
                    else if (e.Name == W + "fldSimple")
                    {
                        if (context.HeaderFooter && PageNumberCode((string)e.Attribute(W + "instr"))) Drop("page numbers in the header or footer");
                        else Inline(e, context, paragraph, lines, split, link);
                    }
                    else if (e.Name == W + "sdt" || e.Name == W + "sdtContent" || e.Name == W + "smartTag" || e.Name == W + "customXml"
                        || e.Name == W + "dir" || e.Name == W + "bdo" || e.Name == W + "rubyBase")
                        Inline(e, context, paragraph, lines, split, link);
                    else if (e.Name == M + "oMath" || e.Name == M + "oMathPara") Drop("equations");
                }
            }

            private static bool PageNumberCode(string code)
            {
                return code != null && Regex.IsMatch(code, @"^\s*(PAGE|NUMPAGES|SECTIONPAGES)\b", RegexOptions.IgnoreCase);
            }

            /// <summary>Whether text here is shown: every open field is past its instruction.</summary>
            private bool Visible(Context context)
            {
                return _fields.All(f => f.Shown && !(context.HeaderFooter && PageNumberCode(f.Code.ToString())));
            }

            private void Run(XElement r, Context context, List<XElement> paragraph, List<Line> lines, Action<Kind> split, bool link)
            {
                var direct = r.Element(W + "rPr");
                var character = Val(direct?.Element(W + "rStyle"));
                var properties = Merge(new[] { _defaultRun, context.TableRun }
                    .Concat(paragraph.Select(s => s.Element(W + "rPr")))
                    .Concat(Chain(character).Select(s => s.Element(W + "rPr")))
                    .Concat(new[] { direct }));
                var hidden = On(properties, "vanish");
                var format = Format(properties, link);

                foreach (var e in Contents(r))
                {
                    if (e.Name == W + "fldChar")
                    {
                        var type = (string)e.Attribute(W + "fldCharType");
                        if (type == "begin") _fields.Add(new Field());
                        else if (_fields.Count > 0 && type == "separate") _fields[_fields.Count - 1].Shown = true;
                        else if (_fields.Count > 0 && type == "end")
                        {
                            if (context.HeaderFooter && PageNumberCode(_fields[_fields.Count - 1].Code.ToString())) Drop("page numbers in the header or footer");
                            _fields.RemoveAt(_fields.Count - 1);
                        }
                        continue;
                    }
                    if (e.Name == W + "instrText")
                    {
                        if (_fields.Count > 0) _fields[_fields.Count - 1].Code.Append(e.Value);
                        continue;
                    }
                    if (hidden || !Visible(context)) continue;
                    var line = lines[lines.Count - 1];
                    Action<string> text = s => line.Text(format.Item1, format.Item2, Escape(s), s.Length);

                    if (e.Name == W + "t") text(e.Value);
                    else if (e.Name == W + "tab" || e.Name == W + "ptab") text("\t");
                    else if (e.Name == W + "noBreakHyphen") text("‑");
                    else if (e.Name == W + "br" || e.Name == W + "cr")
                    {
                        var type = (string)e.Attribute(W + "type");
                        if (type == "page") split(Kind.PageBreak);
                        else if (type == "column") split(Kind.ColumnBreak);
                        else line.Text(format.Item1, format.Item2, "<br>", 1);
                    }
                    else if (e.Name == W + "footnoteReference") Footnote(e, line);
                    else if (e.Name == W + "endnoteReference") Drop("endnotes");
                    else if (e.Name == W + "commentReference") Drop("comments");
                    else if (e.Name == W + "sym") Drop("symbols");
                    else if (e.Name == W + "object") Drop("embedded objects");
                    else if (e.Name == W + "pict") Drop(e.Descendants().Any(d => d.Name.LocalName == "textbox") ? "text boxes" : "shapes and old-format pictures");
                    else if (e.Name == W + "drawing") Drawing(e, context, line);
                    else if (e.Name == W + "ruby")
                    {
                        Drop("phonetic guides");
                        var under = e.Element(W + "rubyBase");
                        if (under != null) Inline(under, context, paragraph, lines, split, link);
                    }
                }
            }

            /// <summary>A run's children, taking one branch of each alternative.</summary>
            private static IEnumerable<XElement> Contents(XElement run)
            {
                foreach (var e in run.Elements())
                {
                    if (e.Name != Mc + "AlternateContent") yield return e;
                    else
                    {
                        var branch = e.Element(Mc + "Choice") ?? e.Element(Mc + "Fallback");
                        if (branch == null) continue;
                        foreach (var inner in branch.Elements()) yield return inner;
                    }
                }
            }

            /// <summary>The opening and closing tags for a run's properties.</summary>
            private Tuple<string, string> Format(XElement properties, bool link)
            {
                var open = new StringBuilder();
                var close = new StringBuilder();
                Action<string, string> tag = (name, attributes) =>
                {
                    open.Append('<').Append(name).Append(attributes).Append('>');
                    close.Insert(0, "</" + name + ">");
                };
                if (link) tag("a", "");

                var style = new List<string>();
                var color = Color(properties.Element(W + "color"));
                if (color != null && color != "#000000") style.Add("color:" + color);
                var size = Number(Val(properties.Element(W + "sz")));
                if (size > 0 && size != _bodyHalfPoints) style.Add("font-size:" + (size.Value / 2.0).ToString(CultureInfo.InvariantCulture) + "pt");
                var family = Family(properties.Element(W + "rFonts"));
                if (family != null) style.Add("font-family:" + family);
                if (style.Count > 0) tag("span", " style=\"" + string.Join(";", style) + "\"");

                var back = Highlight(Val(properties.Element(W + "highlight")))
                    ?? Hex((string)properties.Element(W + "shd")?.Attribute(W + "fill"));
                if (back != null && back != "#ffffff") tag("mark", " style=\"background-color:" + back + "\"");

                if (On(properties, "b")) tag("strong", "");
                if (On(properties, "i")) tag("em", "");
                if (On(properties, "u")) tag("u", "");
                if (On(properties, "strike") || On(properties, "dstrike")) tag("s", "");
                var vertical = Val(properties.Element(W + "vertAlign"));
                if (vertical == "superscript") tag("sup", "");
                if (vertical == "subscript") tag("sub", "");
                return Tuple.Create(open.ToString(), close.ToString());
            }

            private static string Hex(string value)
            {
                return value != null && Regex.IsMatch(value, "^[0-9a-fA-F]{6}$") ? "#" + value.ToLowerInvariant() : null;
            }

            private string Color(XElement color)
            {
                if (color == null) return null;
                var direct = Hex(Val(color));
                var theme = (string)color.Attribute(W + "themeColor");
                if (direct != null || theme == null) return direct;
                var name = theme == "text1" || theme == "dark1" ? "dk1" : theme == "background1" || theme == "light1" ? "lt1"
                    : theme == "text2" || theme == "dark2" ? "dk2" : theme == "background2" || theme == "light2" ? "lt2"
                    : theme == "hyperlink" ? "hlink" : theme == "followedHyperlink" ? "folHlink" : theme;
                var entry = Theme()?.Descendants(A + "clrScheme").Elements(A + name).Elements().FirstOrDefault();
                return Hex((string)entry?.Attribute("val")) ?? Hex((string)entry?.Attribute("lastClr"));
            }

            private XElement Theme()
            {
                return Part("/word/theme/theme1.xml");
            }

            private static readonly Regex Monospace = new Regex("mono|consolas|courier|lucida console|cascadia", RegexOptions.IgnoreCase);
            private static readonly Regex Serif = new Regex("^(times|cambria|georgia|garamond|book antiqua|palatino|constantia|century|bodoni|baskerville)|(?<!sans[ -])serif", RegexOptions.IgnoreCase);

            private string Family(XElement fonts)
            {
                if (fonts == null) return null;
                var name = (string)fonts.Attribute(W + "ascii");
                var theme = (string)fonts.Attribute(W + "asciiTheme");
                if (theme != null)
                {
                    var which = theme.StartsWith("major", StringComparison.Ordinal) ? "majorFont" : "minorFont";
                    name = (string)Theme()?.Descendants(A + which).Elements(A + "latin").FirstOrDefault()?.Attribute("typeface") ?? name;
                }
                if (name == null) return null;
                return Monospace.IsMatch(name) ? "monospace" : Serif.IsMatch(name) ? "serif" : null;
            }

            private static readonly Dictionary<string, string> Highlights = new Dictionary<string, string>
            {
                { "black", "#000000" }, { "blue", "#0000ff" }, { "cyan", "#00ffff" }, { "green", "#00ff00" },
                { "magenta", "#ff00ff" }, { "red", "#ff0000" }, { "yellow", "#ffff00" }, { "white", "#ffffff" },
                { "darkBlue", "#000080" }, { "darkCyan", "#008080" }, { "darkGreen", "#008000" }, { "darkMagenta", "#800080" },
                { "darkRed", "#800000" }, { "darkYellow", "#808000" }, { "darkGray", "#808080" }, { "lightGray", "#c0c0c0" },
            };

            private static string Highlight(string name)
            {
                string hex;
                return name != null && Highlights.TryGetValue(name, out hex) ? hex : null;
            }

            private void Footnote(XElement reference, Line line)
            {
                var id = (string)reference.Attribute(W + "id");
                var note = Part("/word/footnotes.xml")?.Elements(W + "footnote").FirstOrDefault(f => (string)f.Attribute(W + "id") == id);
                if (note == null) return;
                var text = PlainText(note, "/word/footnotes.xml", false);
                if (text.Length == 0) return;
                if (text.Length > MaxFootnoteChars) throw new WordToHtmlException("A footnote is over " + MaxFootnoteChars + " characters.");
                if (++_footnotes > MaxFootnotes) throw new WordToHtmlException("The document has over " + MaxFootnotes + " footnotes.");
                line.Raw("<span data-footnote=\"" + Escape(text) + "\"></span>");
            }

            /// <summary>The visible text of a footnote, header or footer, on one line.</summary>
            private string PlainText(XElement root, string part, bool headerFooter)
            {
                var outer = _fields.ToList();
                _fields.Clear();
                var context = new Context { Part = part, InCell = true, HeaderFooter = headerFooter };
                var text = new StringBuilder();
                foreach (var p in root.Descendants(W + "p").Where(p => !p.Ancestors(W + "txbxContent").Any()))
                {
                    var line = new Line();
                    var styleId = Val(p.Element(W + "pPr")?.Element(W + "pStyle")) ?? _defaultStyle;
                    Inline(p, context, Chain(styleId).ToList(), new List<Line> { line }, k => { }, false);
                    line.Raw("");
                    var plain = Regex.Replace(line.Html.ToString().Replace("<br>", " "), "<[^>]*>", "");
                    text.Append(plain).Append(' ');
                }
                _fields.Clear();
                _fields.AddRange(outer);
                var joined = text.ToString().Replace("&lt;", "<").Replace("&gt;", ">").Replace("&quot;", "\"").Replace("&amp;", "&");
                return Regex.Replace(joined, @"\s+", " ").Trim();
            }

            // --- pictures ----------------------------------------------------------------------

            private void Drawing(XElement drawing, Context context, Line line)
            {
                var data = drawing.Descendants(A + "graphicData").FirstOrDefault();
                var uri = (string)data?.Attribute("uri") ?? "";
                if (!uri.EndsWith("/picture", StringComparison.Ordinal))
                {
                    Drop(uri.EndsWith("/chart", StringComparison.Ordinal) || uri.EndsWith("/chartex", StringComparison.Ordinal) ? "charts"
                        : uri.EndsWith("/diagram", StringComparison.Ordinal) ? "SmartArt"
                        : drawing.Descendants(W + "txbxContent").Any() ? "text boxes" : "shapes");
                    return;
                }
                var shown = (string)drawing.Descendants(Wp + "docPr").FirstOrDefault()?.Attribute("hidden");
                if (shown == "1" || shown == "true") { Drop("hidden pictures"); return; }
                if (context.InCell) { Drop(context.HeaderFooter ? "pictures in the header or footer" : "pictures in tables"); return; }

                var blip = data.Descendants(A + "blip").FirstOrDefault();
                var embed = (string)blip?.Attribute(R + "embed");
                if (embed == null) { Drop("linked pictures"); return; }
                var target = Target(context.Part, embed);
                string base64;
                if (target == null || !_binary.TryGetValue(target, out base64)) { Drop("pictures that couldn't be read"); return; }
                byte[] bytes;
                try { bytes = System.Convert.FromBase64String(base64); }
                catch (FormatException) { Drop("pictures that couldn't be read"); return; }

                string type;
                var crop = data.Descendants(A + "srcRect").FirstOrDefault();
                bytes = Picture(bytes, crop, out type);
                if (bytes == null) { Drop("pictures that couldn't be converted"); return; }
                if (bytes.Length > MaxImageBytes) throw new WordToHtmlException("A picture is over 15 MB. Make it smaller, then send again.");
                if (++_images > MaxImages) throw new WordToHtmlException("The document has over " + MaxImages + " pictures.");
                line.Raw("<img src=\"data:" + type + ";base64," + System.Convert.ToBase64String(bytes) + "\">");
                line.Pictures = true;
            }

            private static string TypeOf(byte[] b)
            {
                if (b.Length > 8 && b[0] == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G') return "image/png";
                if (b.Length > 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF) return "image/jpeg";
                if (b.Length > 6 && b[0] == 'G' && b[1] == 'I' && b[2] == 'F') return "image/gif";
                if (b.Length > 12 && b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F' && b[8] == 'W' && b[9] == 'E') return "image/webp";
                return null;
            }

            /// <summary>
            /// The bytes to send: as they are when the server takes the format and nothing is cut
            /// off, else a PNG of the part Word shows. Null when that can't be made.
            /// </summary>
            private static byte[] Picture(byte[] bytes, XElement crop, out string type)
            {
                Func<string, double> edge = name => Math.Max(0, Number((string)crop?.Attribute(name)) ?? 0) / 100000.0;
                double left = edge("l"), top = edge("t"), right = edge("r"), bottom = edge("b");
                var cropped = left + top + right + bottom > 0;
                type = TypeOf(bytes);
                if (type != null && !cropped) return bytes;
                type = "image/png";
                try
                {
                    using (var source = new MemoryStream(bytes))
                    using (var image = Image.FromStream(source))
                    {
                        int x = (int)Math.Round(image.Width * left), y = (int)Math.Round(image.Height * top);
                        var width = (int)Math.Round(image.Width * (1 - left - right));
                        var height = (int)Math.Round(image.Height * (1 - top - bottom));
                        if (width < 1 || height < 1) return null;
                        using (var target = new Bitmap(width, height))
                        using (var output = new MemoryStream())
                        {
                            using (var graphics = Graphics.FromImage(target))
                                graphics.DrawImage(image, new Rectangle(0, 0, width, height), new Rectangle(x, y, width, height), GraphicsUnit.Pixel);
                            target.Save(output, ImageFormat.Png);
                            return output.ToArray();
                        }
                    }
                }
                catch (Exception e) when (e is ArgumentException || e is OutOfMemoryException || e is System.Runtime.InteropServices.ExternalException)
                {
                    return null; // GDI+'s answers for a format it doesn't know
                }
            }

            /// <summary>The part an embedded relationship names; null for a linked one.</summary>
            private string Target(string part, string id)
            {
                var slash = part.LastIndexOf('/');
                var rels = Part(part.Substring(0, slash) + "/_rels" + part.Substring(slash) + ".rels");
                var rel = rels?.Elements().FirstOrDefault(e => (string)e.Attribute("Id") == id);
                if (rel == null || (string)rel.Attribute("TargetMode") == "External") return null;
                var target = (string)rel.Attribute("Target");
                return new Uri(new Uri("http://part" + part), target).AbsolutePath;
            }

            // --- tables ------------------------------------------------------------------------

            private static IEnumerable<XElement> Under(XElement parent, XName name)
            {
                foreach (var e in parent.Elements())
                {
                    if (e.Name == name) yield return e;
                    else if (e.Name == W + "sdt" || e.Name == W + "sdtContent" || e.Name == W + "customXml")
                    {
                        foreach (var inner in Under(e, name)) yield return inner;
                    }
                }
            }

            private sealed class Cell
            {
                public XElement Element;
                public int Column, Span;
                public string Merge; // null, "restart" or "continue"
            }

            private void Table(XElement table, Context context, List<Item> items)
            {
                var widths = table.Element(W + "tblGrid")?.Elements(W + "gridCol")
                    .Select(c => Number((string)c.Attribute(W + "w")) ?? 0).ToList() ?? new List<int>();
                var style = Val(table.Element(W + "tblPr")?.Element(W + "tblStyle"));
                var inner = new Context
                {
                    Part = context.Part, InCell = true, HeaderFooter = context.HeaderFooter,
                    TableRun = Merge(Chain(style).Select(s => s.Element(W + "rPr"))),
                };

                var rows = new List<Tuple<bool, List<Cell>>>();
                foreach (var tr in Under(table, W + "tr"))
                {
                    var properties = tr.Element(W + "trPr");
                    if (properties != null && On(properties, "hidden")) continue;
                    var cells = new List<Cell>();
                    var column = Number(Val(properties?.Element(W + "gridBefore"))) ?? 0;
                    if (column > 0) cells.Add(new Cell { Column = 0, Span = column });
                    foreach (var tc in Under(tr, W + "tc"))
                    {
                        var tcPr = tc.Element(W + "tcPr");
                        var span = Math.Max(1, Number(Val(tcPr?.Element(W + "gridSpan"))) ?? 1);
                        var merge = tcPr?.Element(W + "vMerge");
                        cells.Add(new Cell { Element = tc, Column = column, Span = span, Merge = merge == null ? null : Val(merge) == "restart" ? "restart" : "continue" });
                        column += span;
                    }
                    rows.Add(Tuple.Create(properties != null && On(properties, "tblHeader"), cells));
                }
                if (rows.Count == 0) return;

                var html = new StringBuilder("<table>");
                var content = false;
                for (var r = 0; r < rows.Count; r++)
                {
                    html.Append("<tr>");
                    foreach (var cell in rows[r].Item2)
                    {
                        if (cell.Merge == "continue") continue;
                        var tag = rows[r].Item1 ? "th" : "td";
                        html.Append('<').Append(tag);
                        if (cell.Span > 1) html.Append(" colspan=\"").Append(cell.Span).Append('"');
                        if (cell.Merge == "restart")
                        {
                            var down = 1;
                            while (r + down < rows.Count && rows[r + down].Item2.Any(c => c.Column == cell.Column && c.Merge == "continue")) down++;
                            if (down > 1) html.Append(" rowspan=\"").Append(down).Append('"');
                        }
                        var width = widths.Skip(cell.Column).Take(cell.Span).Sum() / 15;
                        if (width > 0) html.Append(" colwidth=\"").Append(width).Append('"');
                        html.Append('>');
                        if (cell.Element != null)
                        {
                            var inside = new List<Item>();
                            foreach (var block in Blocks(cell.Element))
                            {
                                if (block.Name == W + "p") Paragraph(block, inner, inside);
                                else if (block.Name == W + "tbl")
                                {
                                    // The server has no table inside a table: its text goes in the cell.
                                    Drop("tables inside tables (their text is kept)");
                                    foreach (var p in block.Descendants(W + "p")) Paragraph(p, inner, inside);
                                }
                            }
                            content |= inside.Any(i => i.HasContent);
                            WriteItems(html, inside);
                        }
                        html.Append("</").Append(tag).Append('>');
                    }
                    html.Append("</tr>");
                }
                html.Append("</table>");
                if (content) items.Add(new Item { Kind = Kind.Table, Inner = html.ToString() });
            }

            // --- writing -----------------------------------------------------------------------

            /// <summary>Ordered lists already written, to notice one that goes on after a break.</summary>
            private readonly HashSet<string> _counted = new HashSet<string>();

            /// <summary>One section's items: as columns when it has two or three with breaks.</summary>
            private void Write(StringBuilder html, List<Item> items, int columns)
            {
                if (columns > 1)
                {
                    var parts = new List<List<Item>> { new List<Item>() };
                    foreach (var item in items)
                    {
                        if (item.Kind == Kind.ColumnBreak) parts.Add(new List<Item>());
                        else parts[parts.Count - 1].Add(item);
                    }
                    var fits = parts.Count >= 2 && parts.Count <= Math.Min(columns, 3)
                        && items.All(i => i.Kind != Kind.Table && i.Kind != Kind.PageBreak);
                    if (fits)
                    {
                        html.Append("<div data-columns>");
                        foreach (var part in parts)
                        {
                            html.Append("<div data-column>");
                            WriteItems(html, part);
                            html.Append("</div>");
                        }
                        html.Append("</div>");
                        return;
                    }
                    if (items.Any(i => i.HasContent || i.Kind == Kind.Table)) Drop("column layouts (sent as one column)");
                }
                WriteItems(html, items);
            }

            /// <summary>Paragraphs, breaks and tables, with list paragraphs gathered into lists.</summary>
            private void WriteItems(StringBuilder html, List<Item> items)
            {
                var open = new Stack<Item>(); // one per open list, the deepest on top
                Action<int> close = depth =>
                {
                    while (open.Count > depth) html.Append("</li></").Append(open.Pop().Ordered ? "ol" : "ul").Append('>');
                };
                var inList = new HashSet<string>(); // numbered lists in the run of list paragraphs
                foreach (var item in items)
                {
                    if (item.Kind == Kind.Paragraph && item.ListId != null)
                    {
                        if (!item.HasContent) continue;
                        close(item.Level + 1);
                        if (open.Count == item.Level + 1 && (open.Peek().ListId != item.ListId || open.Peek().Ordered != item.Ordered)) close(item.Level);
                        if (item.Ordered && !inList.Contains(item.ListId + "/" + item.Level))
                        {
                            inList.Add(item.ListId + "/" + item.Level);
                            if (!_counted.Add(item.ListId + "/" + item.Level)) Drop("list numbering that went on after a break (starts at 1 again)");
                        }
                        if (open.Count == item.Level + 1) html.Append("</li>");
                        while (open.Count < item.Level + 1)
                        {
                            html.Append(item.Ordered ? "<ol>" : "<ul>");
                            open.Push(item);
                            if (open.Count < item.Level + 1) html.Append("<li>");
                        }
                        html.Append("<li").Append(item.Attributes).Append('>').Append(item.Inner);
                        continue;
                    }
                    close(0);
                    inList.Clear();
                    if (item.Kind == Kind.PageBreak) html.Append("<div data-page-break></div>");
                    else if (item.Kind == Kind.Table) html.Append(item.Inner);
                    else if (item.Kind == Kind.Paragraph && item.HasContent)
                        html.Append('<').Append(item.Tag).Append(item.Attributes).Append('>').Append(item.Inner).Append("</").Append(item.Tag).Append('>');
                }
                close(0);
            }

            private static string Escape(string s)
            {
                return s.Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;").Replace("\"", "&quot;");
            }

            // --- the page ----------------------------------------------------------------------

            private Dictionary<string, object> Page(XElement section)
            {
                var size = section?.Element(W + "pgSz");
                var width = Number((string)size?.Attribute(W + "w")) ?? 11906;
                var height = Number((string)size?.Attribute(W + "h")) ?? 16838;
                var shortSide = Math.Min(width, height);
                var paper = Math.Abs(shortSide - 12240) < Math.Abs(shortSide - 11906) ? "letter" : "a4";
                var landscape = width > height;
                var left = Number((string)section?.Element(W + "pgMar")?.Attribute(W + "left")) ?? 1440;
                var margin = new[] { Tuple.Create("normal", 1440), Tuple.Create("narrow", 720), Tuple.Create("wide", 2160) }
                    .OrderBy(m => Math.Abs(m.Item2 - left)).First().Item1;
                var header = PageText(section, "headerReference");
                var footer = PageText(section, "footerReference");
                if (paper == "a4" && !landscape && margin == "normal" && header == "" && footer == "") return null;
                return new Dictionary<string, object>
                {
                    { "size", paper }, { "landscape", landscape }, { "margin", margin }, { "header", header }, { "footer", footer },
                };
            }

            private string PageText(XElement section, string reference)
            {
                if (section == null) return "";
                var references = section.Elements(W + reference).ToList();
                if (section.Element(W + "titlePg") != null && references.Any(r => (string)r.Attribute(W + "type") == "first"))
                    Drop("a different header or footer for the first page");
                var id = (string)references.FirstOrDefault(r => (string)r.Attribute(W + "type") == "default")?.Attribute(R + "id");
                var target = id == null ? null : Target("/word/document.xml", id);
                var part = target == null ? null : Part(target);
                if (part == null) return "";
                var text = PlainText(part, target, true);
                if (text.Length <= PageTextMax) return text;
                Drop("header or footer text over 200 characters (cut)");
                return text.Substring(0, PageTextMax);
            }
        }
    }
}
