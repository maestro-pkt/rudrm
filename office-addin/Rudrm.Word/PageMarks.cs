// The viewer's number at the top and bottom of every page while protected content shows. It is a
// text box in each page header, so Word repeats it on every page and the document's own text and
// headers don't move. It is taken out before every save.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Mso = Microsoft.Office.Core;
using Word = Microsoft.Office.Interop.Word;

namespace Rudrm.WordAddIn
{
    /// <summary>Puts the "Shown to" marks on a document's pages, and takes them off.</summary>
    /// <remarks>Called by: ClipManager.</remarks>
    internal static class PageMarks
    {
        private const string Name = "RUDRM page mark ";
        private const float Height = 18;
        private const float Edge = 12; // from the top and bottom of the paper

        /// <summary>
        /// Makes sure every page shows the number: adds what is missing or was changed, and keeps
        /// the windows in Print Layout, the view that shows page headers.
        /// </summary>
        /// <param name="doc">The document.</param>
        /// <param name="number">The viewer's number.</param>
        /// <returns>True when something had to be added.</returns>
        /// <remarks>Called by: ClipManager.SecureSettings(). If it fails, the content is hidden.</remarks>
        public static bool Ensure(Word.Document doc, string number)
        {
            var text = "Shown to " + number;
            var added = false;
            var saved = doc.Saved;
            foreach (Word.Window w in doc.Windows)
            {
                if (w.View.Type != Word.WdViewType.wdPrintView && w.View.Type != Word.WdViewType.wdPrintPreview)
                    w.View.Type = Word.WdViewType.wdPrintView;
                if (!w.View.DisplayPageBoundaries) w.View.DisplayPageBoundaries = true;
            }
            foreach (Word.Section section in doc.Sections)
            {
                foreach (Word.HeaderFooter header in section.Headers)
                {
                    // A linked header shows the marks of the section before it.
                    if (!header.Exists || (section.Index > 1 && header.LinkToPrevious)) continue;
                    var page = section.PageSetup;
                    var tops = new[] { Edge, page.PageHeight - Edge - Height };
                    var mine = Marks(header.Range.ShapeRange);
                    if (mine.Count == 2 && Good(mine[0], text, tops, page.PageWidth) && Good(mine[1], text, tops, page.PageWidth)
                        && Math.Abs(mine[0].Top - mine[1].Top) > 1) continue;
                    foreach (var old in mine) old.Delete();
                    foreach (var top in tops) Add(header, text, top, page.PageWidth);
                    added = true;
                }
            }
            if (added) doc.Saved = saved; // not the person's edit
            return added;
        }

        /// <summary>Takes every mark out of the document.</summary>
        /// <param name="doc">The document.</param>
        /// <remarks>Called by: ClipManager.StripAll() and UpdateCapture().</remarks>
        public static void Remove(Word.Document doc)
        {
            var saved = doc.Saved;
            // Any header's Shapes holds those of all the document's headers and footers.
            var mine = new List<Word.Shape>();
            foreach (Word.Shape s in doc.Sections[1].Headers[Word.WdHeaderFooterIndex.wdHeaderFooterPrimary].Shapes)
                if (s.Name.StartsWith(Name, StringComparison.Ordinal)) mine.Add(s);
            if (mine.Count == 0) return;
            foreach (var s in mine) s.Delete();
            doc.Saved = saved;
        }

        /// <summary>Our marks among some shapes. Called by: Ensure().</summary>
        private static List<Word.Shape> Marks(Word.ShapeRange shapes)
        {
            var mine = new List<Word.Shape>();
            foreach (Word.Shape s in shapes) if (s.Name.StartsWith(Name, StringComparison.Ordinal)) mine.Add(s);
            return mine;
        }

        /// <summary>Whether a mark is as Add() made it. Called by: Ensure().</summary>
        private static bool Good(Word.Shape s, string text, float[] tops, float width)
        {
            return s.Visible == Mso.MsoTriState.msoTrue
                && (s.TextFrame.TextRange.Text ?? "").TrimEnd('\r') == text // hidden text reads as null
                && (Math.Abs(s.Top - tops[0]) < 1 || Math.Abs(s.Top - tops[1]) < 1)
                && Math.Abs(s.Left) < 1 && Math.Abs(s.Width - width) < 1 && Math.Abs(s.Height - Height) < 1
                && s.Rotation == 0
                && s.RelativeHorizontalPosition == Word.WdRelativeHorizontalPosition.wdRelativeHorizontalPositionPage
                && s.RelativeVerticalPosition == Word.WdRelativeVerticalPosition.wdRelativeVerticalPositionPage
                && s.WrapFormat.Type == Word.WdWrapType.wdWrapFront
                && s.Fill.Visible == Mso.MsoTriState.msoFalse
                && s.TextFrame.MarginTop == 0 && s.TextFrame.MarginBottom == 0
                && Readable(s.TextFrame.TextRange);
        }

        /// <summary>
        /// Whether the text still looks as Add() made it: not white, tiny, hidden or pushed aside.
        /// Text that is only partly changed reads as "mixed", which matches nothing here.
        /// Called by: Good().
        /// </summary>
        private static bool Readable(Word.Range t)
        {
            var f = t.Font;
            var p = t.ParagraphFormat;
            return f.Color == Word.WdColor.wdColorGray50 && f.Size == 9 && f.Name == "Calibri" && f.Hidden == 0
                && f.Scaling == 100 && f.Spacing == 0 && f.Position == 0 && f.Fill.Transparency < 0.01f
                && p.Alignment == Word.WdParagraphAlignment.wdAlignParagraphCenter
                && p.LeftIndent == 0 && p.RightIndent == 0 && p.SpaceBefore == 0;
        }

        /// <summary>Adds one mark, across the page. Called by: Ensure().</summary>
        private static void Add(Word.HeaderFooter header, string text, float top, float width)
        {
            object anchor = header.Range;
            var s = header.Shapes.AddTextbox(Mso.MsoTextOrientation.msoTextOrientationHorizontal, 0, top, width, Height, ref anchor);
            s.Name = Name + Guid.NewGuid().ToString("N").Substring(0, 8);
            s.WrapFormat.Type = Word.WdWrapType.wdWrapFront;
            s.RelativeHorizontalPosition = Word.WdRelativeHorizontalPosition.wdRelativeHorizontalPositionPage;
            s.RelativeVerticalPosition = Word.WdRelativeVerticalPosition.wdRelativeVerticalPositionPage;
            s.Left = 0;
            s.Top = top;
            s.Line.Visible = Mso.MsoTriState.msoFalse;
            s.Fill.Visible = Mso.MsoTriState.msoFalse;
            s.TextFrame.MarginTop = s.TextFrame.MarginBottom = 0;
            var t = s.TextFrame.TextRange;
            t.Text = text;
            t.Font.Reset();
            t.Font.Name = "Calibri";
            t.Font.Size = 9;
            t.Font.Italic = 1;
            t.Font.Color = Word.WdColor.wdColorGray50;
            t.ParagraphFormat.SpaceBefore = t.ParagraphFormat.SpaceAfter = 0;
            t.ParagraphFormat.Alignment = Word.WdParagraphAlignment.wdAlignParagraphCenter;
        }
    }
}
