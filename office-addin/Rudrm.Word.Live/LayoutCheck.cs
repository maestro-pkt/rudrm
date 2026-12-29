// P7-95 to P7-100: a clip's columns, tables, alignment and pictures, and the viewer's number on every
// page, in real Word. About half a minute. Close Word first.
//
// Run by hand: Rudrm.Word.Live.exe --layout <folder for pictures of the pages>
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Threading;
using System.Windows.Forms;
using Rudrm.Office;
using Rudrm.WordAddIn;
using Word = Microsoft.Office.Interop.Word;

/// <summary>Inserts a clip like a script's list of characters, and looks at what Word made of it.</summary>
/// <remarks>Called by: Program.Main().</remarks>
internal static class LayoutCheck
{
    private const string Number = "5418093";
    private static int _failed;

    /// <summary>Runs the checks. Called by: Program.Main().</summary>
    /// <returns>0 = all passed, 1 = a check failed.</returns>
    public static int Run(Word.Application word, string folder)
    {
        Directory.CreateDirectory(folder);
        var agent = new AgentClient
        {
            Package = ClipPackage.FromRaw(new Dictionary<string, object> { { "licenseId", "layout-1" }, { "title", "Characters" }, { "segments", new object[] { 1, 2, 3 } } }),
            Reply = Reply(),
        };
        var doc = word.Documents.Add();
        doc.Content.Text = "Before the clip and after it";
        doc.Content.Font.Name = "Georgia";
        doc.Sections[1].Headers[Word.WdHeaderFooterIndex.wdHeaderFooterPrimary].Range.Text = "My own header";
        using (var manager = new ClipManager(word, agent))
        {
            word.Selection.SetRange(16, 16); // in the middle of the sentence
            manager.InsertAsync(new PendingGrant());
            Wait(() => manager.Describe(doc).Any() && doc.Tables.Count > 0);
            Look(doc, Path.Combine(folder, "shown"));

            var cc = doc.SelectContentControlsByTag("rudrm:layout-1")[1];
            Check("P7-95 three columns, each picture above its name", doc.Tables.Count == 2 && doc.Tables[1].Columns.Count == 3
                && doc.Tables[1].Cell(1, 2).Range.InlineShapes.Count == 1 && doc.Tables[1].Cell(1, 2).Range.Text.Contains("PEABODY"));
            Check("P7-96 headings and names are centered", cc.Range.Paragraphs[1].Alignment == Word.WdParagraphAlignment.wdAlignParagraphCenter
                && doc.Tables[1].Cell(1, 1).Range.Paragraphs[2].Alignment == Word.WdParagraphAlignment.wdAlignParagraphCenter);
            Check("P7-97 a table with a joined cell", doc.Tables[2].Range.Cells.Count == 5);
            Check("P7-98 the text around the clip is whole", doc.Content.Text.StartsWith("Before the clip ") && doc.Content.Text.TrimEnd('\r').EndsWith("and after it"));
            Check("P7-98 everything is in the region, and locked", cc.LockContents && doc.Tables[1].Range.InRange(cc.Range) && doc.Tables[2].Range.InRange(cc.Range));
            Check("P7-99 the number is on every page, not in the text", !doc.Content.Text.Contains(Number) && MarkCount(doc) == 2 && doc.ComputeStatistics(Word.WdStatistic.wdStatisticPages) >= 2);
            Check("P7-99 the person's own header is untouched", doc.Sections[1].Headers[Word.WdHeaderFooterIndex.wdHeaderFooterPrimary].Range.Text.Contains("My own header"));

            // Taking a mark off, or going to a view without page headers, is put right.
            foreach (Word.Shape s in doc.Sections[1].Headers[Word.WdHeaderFooterIndex.wdHeaderFooterPrimary].Shapes) { s.Delete(); break; }
            word.ActiveWindow.View.Type = Word.WdViewType.wdWebView;
            Wait(() => MarkCount(doc) == 2 && word.ActiveWindow.View.Type == Word.WdViewType.wdPrintView, 12);
            Check("P7-99 a deleted mark and Print Layout come back", MarkCount(doc) == 2 && word.ActiveWindow.View.Type == Word.WdViewType.wdPrintView);

            word.Selection.EndKey(Word.WdUnits.wdStory);
            manager.InsertCopy("layout-1");
            Check("P7-100 a second copy looks the same", doc.Tables.Count == 4);

            var path = Path.Combine(folder, "saved.docx");
            manager.SaveStripped(doc, false, path);
            var saved = "";
            using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            using (var zip = new ZipArchive(file))
                foreach (var e in zip.Entries)
                {
                    if (e.FullName.Contains("media/")) saved += "PICTURE";
                    using (var r = new StreamReader(e.Open())) saved += r.ReadToEnd();
                }
            Check("P7-100 nothing of the clip or the number is in the file", saved.Contains("Before the clip") && !saved.Contains("PEABODY") && !saved.Contains("PICTURE") && !saved.Contains(Number));
            Check("P7-100 it all comes back after the save", doc.Tables.Count == 4 && MarkCount(doc) == 2);

            agent.Refuse = true;
            manager.Revalidate(doc);
            Wait(() => doc.Tables.Count == 0 && MarkCount(doc) == 0);
            Look(doc, Path.Combine(folder, "revoked"));
            Check("P7-100 a revoked clip leaves only placeholders", doc.Tables.Count == 0 && doc.InlineShapes.Count == 0 && MarkCount(doc) == 0
                && !doc.Content.Text.Contains("PEABODY") && doc.Content.Text.Contains(ClipManager.PlaceholderText));
        }
        return _failed == 0 ? 0 : 1;
    }

    /// <summary>What the agent would answer. Called by: Run().</summary>
    private static Dictionary<string, object> Reply()
    {
        var text = new List<object>();
        var pictures = new List<object>();
        var index = 0;
        Action<string, string, object[], object[]> add = (type, t, place, cell) => text.Add(new Dictionary<string, object>
        {
            { "index", index++ }, { "type", type }, { "text", t }, { "marks", new object[0] }, { "place", place }, { "cell", cell },
            { "align", cell == null ? "center" : null },
        });
        add("h1", "Characters", null, null);
        var names = new[] { "MABEL", "PEABODY", "REGINALD" };
        for (var c = 0; c < 3; c++)
        {
            pictures.Add(new Dictionary<string, object> { { "index", index++ }, { "place", new object[] { 1, c, 3 } }, { "tiles", new object[] { Tile(c) } } });
            add("character", names[c], new object[] { 1, c, 3 }, null);
            add("p", "a character with a great many questions", new object[] { 1, c, 3 }, null);
        }
        add("ordered", "First & <foremost>", null, null);
        add("ordered", "Second", null, null);
        add("cell", "Songs", null, new object[] { 1, 0, 0, 2, 1, 1, 0 });
        add("cell", "One", null, new object[] { 1, 1, 0, 1, 1, 0, 0 });
        add("cell", "Two", null, new object[] { 1, 1, 1, 1, 1, 0, 0 });
        add("cell", "Three", null, new object[] { 1, 2, 0, 1, 1, 0, 0 });
        add("cell", "Four", null, new object[] { 1, 2, 1, 1, 1, 0, 0 });
        for (var i = 0; i < 40; i++) add("p", "Line " + i, null, null);
        return new Dictionary<string, object>
        {
            { "licenseId", "layout-1" }, { "leaseId", "l" }, { "expiresAt", "" }, { "renewAfterMs", 600000 }, { "viewerNumber", Number },
            { "paragraphs", text }, { "pictures", pictures },
        };
    }

    /// <summary>A picture tile in a color of its own. Called by: Reply().</summary>
    private static Dictionary<string, object> Tile(int n)
    {
        using (var bmp = new Bitmap(180, 120))
        using (var g = Graphics.FromImage(bmp))
        using (var ms = new MemoryStream())
        {
            g.Clear(new[] { Color.SteelBlue, Color.IndianRed, Color.SeaGreen }[n]);
            bmp.Save(ms, ImageFormat.Png);
            return new Dictionary<string, object> { { "left", 0 }, { "top", 0 }, { "width", 180 }, { "height", 120 }, { "png", Convert.ToBase64String(ms.ToArray()) } };
        }
    }

    /// <summary>How many of our marks the document has. Called by: Run().</summary>
    private static int MarkCount(Word.Document doc)
    {
        var n = 0;
        foreach (Word.Shape s in doc.Sections[1].Headers[Word.WdHeaderFooterIndex.wdHeaderFooterPrimary].Shapes)
            if (s.TextFrame.TextRange.Text.Contains("Shown to " + Number)) n++;
        return n;
    }

    /// <summary>Saves a picture of each page, to look at. Called by: Run().</summary>
    private static void Look(Word.Document doc, string name)
    {
        doc.Repaginate();
        var n = 0;
        foreach (Word.Page page in doc.ActiveWindow.Panes[1].Pages)
        {
            using (var ms = new MemoryStream((byte[])page.EnhMetaFileBits))
            using (var emf = new Metafile(ms))
            using (var bmp = new Bitmap(816, 1056))
            using (var g = Graphics.FromImage(bmp))
            {
                g.Clear(Color.White);
                g.DrawImage(emf, 0, 0, 816, 1056);
                bmp.Save(name + "-" + ++n + ".png", ImageFormat.Png);
            }
        }
    }

    /// <summary>Lets the add-in's timers and answers run until something holds. Called by: Run().</summary>
    private static void Wait(Func<bool> until, int seconds = 15)
    {
        var clock = Stopwatch.StartNew();
        while (clock.Elapsed.TotalSeconds < seconds && !until()) { Application.DoEvents(); Thread.Sleep(50); }
    }

    /// <summary>Prints one result. Called by: Run().</summary>
    private static void Check(string what, bool ok)
    {
        if (!ok) _failed++;
        Console.WriteLine((ok ? "PASS " : "FAIL ") + what);
    }
}
