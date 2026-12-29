// Turns a clip's blocks (type, text, marks - from rudrm-agent) into one string plus the
// character formatting to apply to it. No Office types here, so the Smoke project can
// test it; Word and PowerPoint each apply the runs through their own object model.
//
// Formatting is done character by character, never by pasting markup. Word refuses a
// paragraph mark inside the inline content control, so headings and lists can't use real
// paragraph styles there: a heading is bold and larger, a list item starts with "• " or
// "1. ", a quote is italic, code is Consolas. PowerPoint uses the same so both look alike
// and the text a region should hold (compared against what is on the slide) is the same
// function in both.
//
// "UTF-16 offset" means a position counted in C# chars. "\v" (vertical tab) is how Word and
// PowerPoint store a manual line break, "\r" how they store the end of a paragraph.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace Rudrm.Office
{
    /// <summary>A formatting flag over [Start, End) UTF-16 offsets of a block's text.</summary>
    /// <remarks>Called by: OpenedClip.From() makes them, RichLayout reads them; CoreTests,
    /// EmailClipTests and Rudrm.Office.Smoke.</remarks>
    public struct ClipMark
    {
        /// <summary>Start offset (inclusive) in the block's text.</summary>
        public int Start;
        /// <summary>End offset (exclusive) in the block's text.</summary>
        public int End;
        /// <summary>One flag char: b bold, i italic, u underline, s strike, c code (mono), _ subscript,
        /// ^ superscript, a link; with a value, k color, h highlight, z size in pixels, f font.</summary>
        public char Flag;
        /// <summary>The value of a k, h, z or f mark, else null.</summary>
        public string Value;
    }

    /// <summary>
    /// One block of a clip as the agent returns it: type, text and character
    /// marks for text, or the stitched picture for a picture block.
    /// </summary>
    /// <remarks>Called by: OpenedClip.From() makes them; both ClipManager classes,
    /// ProtectedClipForm and RichLayout read them.</remarks>
    public sealed class ClipBlock
    {
        /// <summary>The segment index: reading order among text and pictures.</summary>
        public long Index;          // the segment index: reading order among text and pictures
        /// <summary>Block type: p, h1-h3, bullet, ordered, quote, code, or "picture".</summary>
        public string Type = "p";   // p h1 h2 h3 bullet ordered quote code, or "picture"
        /// <summary>The block's text (empty for a picture).</summary>
        public string Text = "";
        /// <summary>Character formatting marks over <see cref="Text"/>.</summary>
        public List<ClipMark> Marks = new List<ClipMark>();
        /// <summary>Set when Type is "picture": the stitched image (see PictureStitcher).</summary>
        public StitchedPicture Picture;
        /// <summary>Its column in a side by side layout: layout number, column, how many columns;
        /// or null.</summary>
        public int[] Place;
        /// <summary>Its table cell: table, row, column, columns spanned, rows spanned, header (1),
        /// width in pixels; or null.</summary>
        public int[] Cell;
        /// <summary>"center", "right" or "justify"; null = left.</summary>
        public string Align;
        /// <summary>Indent steps.</summary>
        public int Indent;
        /// <summary>Line spacing in hundredths; 0 = the usual.</summary>
        public int Spacing;
    }

    /// <summary>The marker a picture block takes up in the laid-out text (U+FFFC, object replacement).</summary>
    /// <remarks>Called by: RichLayout.Build(), CoreTests and Rudrm.Office.Smoke.</remarks>
    public static class PictureMarker
    {
        /// <summary>U+FFFC: one placeholder character per picture in the laid-out text.</summary>
        public const char Char = '\uFFFC';
    }

    /// <summary>A picture placed at [Offset, Offset + 1) of the laid-out text.</summary>
    /// <remarks>Called by: RichLayout.Build() makes them; WriteRegion() in Word's ClipManager and
    /// ProtectedClipForm.Render() read them.</remarks>
    public struct PicturePlacement
    {
        /// <summary>Offset of the picture's marker character in the laid-out text.</summary>
        public int Offset;
        /// <summary>The stitched picture to put there.</summary>
        public StitchedPicture Picture;
    }

    /// <summary>Formatting for [Start, Start + Length) of the laid-out text.</summary>
    /// <remarks>Called by: RichLayout.Build() makes them; WriteRegion() in both ClipManager classes
    /// and ProtectedClipForm.Format() apply them.</remarks>
    public struct FormatRun
    {
        /// <summary>Offset in the laid-out text where the run starts.</summary>
        public int Start;
        /// <summary>Run length in characters.</summary>
        public int Length;
        /// <summary>Draw this range bold.</summary>
        public bool Bold;
        /// <summary>Draw this range italic.</summary>
        public bool Italic;
        /// <summary>Draw this range underlined.</summary>
        public bool Underline;
        /// <summary>Draw this range struck through.</summary>
        public bool Strike;
        /// <summary>Draw this range in a monospace font (code).</summary>
        public bool Mono;
        /// <summary>Multiply the region's base font size by this; 0 = leave the size alone.</summary>
        public float SizeFactor;
        /// <summary>Draw this range as subscript.</summary>
        public bool Subscript;
        /// <summary>Draw this range as superscript.</summary>
        public bool Superscript;
        /// <summary>Text color as "#rrggbb"; null = leave it alone.</summary>
        public string Color;
        /// <summary>Highlight color as "#rrggbb"; null = none.</summary>
        public string Highlight;
        /// <summary>Font family; null = leave it alone (Mono has its own).</summary>
        public string Font;
    }

    /// <summary>The laid-out clip: one string, the formatting runs over it, and its pictures.</summary>
    /// <remarks>Called by: RichLayout.Build() returns it; both ClipManager classes and
    /// ProtectedClipForm use it.</remarks>
    public sealed class LaidOut
    {
        /// <summary>The blocks joined into one string (separators and list prefixes included).</summary>
        public string Text = "";
        /// <summary>Character formatting to apply over <see cref="Text"/>.</summary>
        public List<FormatRun> Runs = new List<FormatRun>();
        /// <summary>Where each picture goes in <see cref="Text"/>.</summary>
        public List<PicturePlacement> Pictures = new List<PicturePlacement>();
    }

    /// <summary>
    /// Turns clip blocks into laid-out text: one string plus character
    /// formatting runs. No Office types, so the Smoke/tests projects can
    /// verify it and Word/PowerPoint apply runs through their own models.
    /// </summary>
    /// <remarks>
    /// Formatting is character-by-character, never pasted markup. Word refuses
    /// a paragraph mark inside the inline content control, so headings and
    /// lists cannot use real paragraph styles there: a heading is bold and
    /// larger, a list item gets a "• " or "1. " prefix, a quote is italic,
    /// code is Consolas. PowerPoint uses the same, so both look alike and the
    /// text a region should hold is the same function in both.
    /// Called by: both ClipManager classes, ProtectedClipForm, CoreTests and Rudrm.Office.Smoke.
    /// </remarks>
    public static class RichLayout
    {
        /// <summary>
        /// <paramref name="blockSeparator"/> goes between blocks ("\v" in Word, "\r" in
        /// PowerPoint); a "\n" inside a block's text becomes <paramref name="lineBreak"/> ("\v"
        /// in both), which keeps its length and so the marks' offsets.
        /// </summary>
        /// <param name="blocks">The clip's blocks in reading order.</param>
        /// <param name="blockSeparator">Inserted between blocks.</param>
        /// <param name="lineBreak">Replacement for newlines inside a block's text.</param>
        /// <param name="orderedBefore">How many numbered items come right before these.</param>
        /// <returns>The joined text, its formatting runs, and picture placements.</returns>
        /// <remarks>Called by: Render() and the write and restore methods of both ClipManager
        /// classes, ProtectedClipForm.Render(), CoreTests and Rudrm.Office.Smoke.</remarks>
        public static LaidOut Build(IList<ClipBlock> blocks, string blockSeparator, string lineBreak, int orderedBefore = 0)
        {
            var text = new StringBuilder();
            var runs = new List<FormatRun>();
            var pictures = new List<PicturePlacement>();
            var ordered = orderedBefore; // position in the current run of "ordered" blocks
            for (var i = 0; i < blocks.Count; i++)
            {
                var b = blocks[i];
                // A table can't go in a clip: its rows are lines, their cells apart by tabs.
                if (i > 0) text.Append(b.Type == "cell" ? "\t" : blockSeparator);
                if (b.Type == "picture")
                {
                    pictures.Add(new PicturePlacement { Offset = text.Length, Picture = b.Picture });
                    text.Append(PictureMarker.Char);
                    ordered = 0;
                    continue;
                }
                ordered = b.Type == "ordered" ? ordered + 1 : 0;

                var prefix = b.Type == "task" ? "\u2610 " : b.Type == "done" ? "\u2611 "
                    : b.Type == "bullet" ? "\u2022 "
                    : b.Type == "ordered" ? ordered.ToString(CultureInfo.InvariantCulture) + ". "
                    : "";
                // "\r\n" first so it is one break, not two. Each replacement keeps the length of
                // a lone "\n" or "\r"; a "\r\n" shrinks by one, which the marks can't know about,
                // but the server's editor only ever produces "\n".
                var body = (b.Text ?? "").Replace("\r\n", lineBreak).Replace("\n", lineBreak).Replace("\r", lineBreak);
                var start = text.Length;
                text.Append(prefix).Append(body);
                var bodyStart = start + prefix.Length;

                // Whole-block style.
                var style = BlockStyle(b.Type);
                if (body.Length > 0 && (style.Bold || style.Italic || style.Mono || style.SizeFactor > 0))
                {
                    style.Start = start;
                    style.Length = prefix.Length + body.Length;
                    runs.Add(style);
                }
                // Marks, clamped to the text: they come from the agent, but a bad offset
                // must not throw inside Word's or PowerPoint's UI thread.
                foreach (var m in b.Marks)
                {
                    var s = Math.Max(0, Math.Min(m.Start, body.Length));
                    var e = Math.Max(s, Math.Min(m.End, body.Length));
                    if (e == s) continue;
                    var run = new FormatRun { Start = bodyStart + s, Length = e - s };
                    switch (m.Flag)
                    {
                        case 'b': run.Bold = true; break;
                        case 'i': run.Italic = true; break;
                        case 'u': run.Underline = true; break;
                        case 's': run.Strike = true; break;
                        case 'c': run.Mono = true; break;
                        case '_': run.Subscript = true; break;
                        case '^': run.Superscript = true; break;
                        case 'a': run.Underline = true; break; // the address isn't kept
                        case 'k': run.Color = Hex(m.Value); break;
                        case 'h': run.Highlight = Hex(m.Value); break;
                        case 'z':
                            int px;
                            // The editor's text is 15px; sizes follow the region's own base size.
                            if (int.TryParse(m.Value, out px) && px >= 8 && px <= 96) run.SizeFactor = px / 15f;
                            break;
                        case 'f':
                            if (m.Value == "mono") run.Mono = true;
                            else if (m.Value == "serif") run.Font = "Cambria";
                            break;
                        default: continue;
                    }
                    runs.Add(run);
                }
            }
            return new LaidOut { Text = text.ToString(), Runs = runs, Pictures = pictures };
        }

        /// <summary>The value if it is "#rrggbb", else null. Called by: Build().</summary>
        private static string Hex(string value)
        {
            int rgb;
            return value != null && value.Length == 7 && value[0] == '#'
                && int.TryParse(value.Substring(1), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out rgb) ? value : null;
        }

        /// <summary>A "#rrggbb" color as the number Word and PowerPoint use (red in the low byte).</summary>
        /// <param name="color">A value of <see cref="FormatRun.Color"/> or Highlight.</param>
        /// <returns>The Office RGB value.</returns>
        /// <remarks>Called by: WriteRegion() in both ClipManager classes.</remarks>
        public static int OfficeColor(string color)
        {
            var rgb = int.Parse(color.Substring(1), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
            return ((rgb & 0xFF) << 16) | (rgb & 0xFF00) | (rgb >> 16);
        }

        /// <summary>The formatting of a whole block of this type.</summary>
        /// <param name="type">The block's type, as in <see cref="ClipBlock.Type"/>.</param>
        /// <returns>A run with no position yet; an unknown type gets no formatting.</returns>
        /// <remarks>Called by: Build().</remarks>
        private static FormatRun BlockStyle(string type)
        {
            switch (type)
            {
                case "h1": return new FormatRun { Bold = true, SizeFactor = 1.6f };
                case "h2": return new FormatRun { Bold = true, SizeFactor = 1.35f };
                case "h3": return new FormatRun { Bold = true, SizeFactor = 1.15f };
                case "h4": return new FormatRun { Bold = true, Italic = true };
                case "h5": return new FormatRun { Bold = true };
                case "h6": return new FormatRun { Bold = true, Italic = true, SizeFactor = 0.85f };
                case "title": return new FormatRun { SizeFactor = 2.2f };
                case "subtitle": return new FormatRun { Italic = true, SizeFactor = 1.25f };
                case "intense": return new FormatRun { Bold = true, Italic = true };
                case "character": return new FormatRun { Bold = true };
                case "direction": return new FormatRun { Italic = true };
                case "scene": return new FormatRun { Bold = true, SizeFactor = 1.35f };
                case "song": return new FormatRun { Bold = true, SizeFactor = 1.15f };
                case "quote": return new FormatRun { Italic = true };
                case "code": return new FormatRun { Mono = true };
                default: return new FormatRun();
            }
        }

        /// <summary>
        /// A string that changes when the blocks' text, types or marks change, to decide whether
        /// a lease renewal needs to re-render. (The text alone isn't enough: a clip's formatting
        /// is part of what is on the page.)
        /// </summary>
        /// <param name="blocks">The clip's blocks to fingerprint.</param>
        /// <returns>A string equal exactly when text, types, marks and pictures all match.</returns>
        /// <remarks>Called by: Render() in Word's ClipManager, CoreTests and
        /// Rudrm.Office.Smoke.</remarks>
        public static string Signature(IList<ClipBlock> blocks)
        {
            var sb = new StringBuilder();
            // \u0001 and \u0002 are control characters that don't occur in a clip's text, so two
            // different clips can't run together into the same string.
            foreach (var b in blocks)
            {
                sb.Append(string.Join(",", b.Place ?? new int[0])).Append('/').Append(string.Join(",", b.Cell ?? new int[0])).Append('/')
                  .Append(b.Align).Append('/').Append(b.Indent).Append('/').Append(b.Spacing).Append('\u0001');
                if (b.Type == "picture")
                {
                    // Hash of the stitched PNG: a renewal that returns the same pictures must not re-insert them.
                    sb.Append("picture\u0001").Append(b.Picture != null ? b.Picture.Hash : "").Append('\u0002');
                    continue;
                }
                sb.Append(b.Type).Append('\u0001').Append(b.Text).Append('\u0001');
                foreach (var m in b.Marks) sb.Append(m.Start).Append(',').Append(m.End).Append(m.Flag).Append(m.Value).Append(';');
                sb.Append('\u0002');
            }
            return sb.ToString();
        }
    }
}
