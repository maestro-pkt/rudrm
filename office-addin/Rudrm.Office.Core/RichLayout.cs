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

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace Rudrm.Office
{
    /// <summary>A formatting flag over [Start, End) UTF-16 offsets of a block's text.</summary>
    public struct ClipMark
    {
        public int Start;
        public int End;
        public char Flag; // b i u s c
    }

    public sealed class ClipBlock
    {
        public long Index;          // the segment index: reading order among text and pictures
        public string Type = "p";   // p h1 h2 h3 bullet ordered quote code, or "picture"
        public string Text = "";
        public List<ClipMark> Marks = new List<ClipMark>();
        /// <summary>Set when Type is "picture": the stitched image (see PictureStitcher).</summary>
        public StitchedPicture Picture;
    }

    /// <summary>The marker a picture block takes up in the laid-out text (U+FFFC, object replacement).</summary>
    public static class PictureMarker
    {
        public const char Char = '\uFFFC';
    }

    /// <summary>A picture placed at [Offset, Offset + 1) of the laid-out text.</summary>
    public struct PicturePlacement
    {
        public int Offset;
        public StitchedPicture Picture;
    }

    /// <summary>Formatting for [Start, Start + Length) of the laid-out text.</summary>
    public struct FormatRun
    {
        public int Start;
        public int Length;
        public bool Bold;
        public bool Italic;
        public bool Underline;
        public bool Strike;
        public bool Mono;
        /// <summary>Multiply the region's base font size by this; 0 = leave the size alone.</summary>
        public float SizeFactor;
    }

    public sealed class LaidOut
    {
        public string Text = "";
        public List<FormatRun> Runs = new List<FormatRun>();
        public List<PicturePlacement> Pictures = new List<PicturePlacement>();
    }

    public static class RichLayout
    {
        /// <summary>
        /// <paramref name="blockSeparator"/> goes between blocks ("\v" in Word, "\r" in
        /// PowerPoint); a "\n" inside a block's text becomes <paramref name="lineBreak"/> ("\v"
        /// in both), which keeps its length and so the marks' offsets.
        /// </summary>
        public static LaidOut Build(IList<ClipBlock> blocks, string blockSeparator, string lineBreak)
        {
            var text = new StringBuilder();
            var runs = new List<FormatRun>();
            var pictures = new List<PicturePlacement>();
            var ordered = 0; // position in the current run of "ordered" blocks
            for (var i = 0; i < blocks.Count; i++)
            {
                var b = blocks[i];
                if (i > 0) text.Append(blockSeparator);
                if (b.Type == "picture")
                {
                    pictures.Add(new PicturePlacement { Offset = text.Length, Picture = b.Picture });
                    text.Append(PictureMarker.Char);
                    ordered = 0;
                    continue;
                }
                ordered = b.Type == "ordered" ? ordered + 1 : 0;

                var prefix = b.Type == "bullet" ? "\u2022 "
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
                        default: continue;
                    }
                    runs.Add(run);
                }
            }
            return new LaidOut { Text = text.ToString(), Runs = runs, Pictures = pictures };
        }

        private static FormatRun BlockStyle(string type)
        {
            switch (type)
            {
                case "h1": return new FormatRun { Bold = true, SizeFactor = 1.6f };
                case "h2": return new FormatRun { Bold = true, SizeFactor = 1.35f };
                case "h3": return new FormatRun { Bold = true, SizeFactor = 1.15f };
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
        public static string Signature(IList<ClipBlock> blocks)
        {
            var sb = new StringBuilder();
            foreach (var b in blocks)
            {
                if (b.Type == "picture")
                {
                    // Hash of the stitched PNG: a renewal that returns the same pictures must not re-insert them.
                    sb.Append("picture\u0001").Append(b.Picture != null ? b.Picture.Hash : "").Append('\u0002');
                    continue;
                }
                sb.Append(b.Type).Append('\u0001').Append(b.Text).Append('\u0001');
                foreach (var m in b.Marks) sb.Append(m.Start).Append(',').Append(m.End).Append(m.Flag).Append(';');
                sb.Append('\u0002');
            }
            return sb.ToString();
        }
    }
}
