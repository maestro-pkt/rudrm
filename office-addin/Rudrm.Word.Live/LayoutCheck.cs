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
            Wait(() => doc.Content.Text.Contains("PEABODY"));
            Look(doc, Path.Combine(folder, "shown"));

            var cc = doc.SelectContentControlsByTag("rudrm:layout-1")[1];
            var frame = doc.Tables[1];
            Check("P7-95 three columns, each picture above its name", frame.Tables.Count == 2 && frame.Tables[1].Columns.Count == 3
                && frame.Tables[1].Cell(1, 2).Range.InlineShapes.Count == 1 && frame.Tables[1].Cell(1, 2).Range.Text.Contains("PEABODY"));
            Check("P7-96 headings and names are centered", frame.Cell(2, 2).Range.Paragraphs[1].Alignment == Word.WdParagraphAlignment.wdAlignParagraphCenter
                && frame.Tables[1].Cell(1, 1).Range.Paragraphs[2].Alignment == Word.WdParagraphAlignment.wdAlignParagraphCenter);
            Check("P7-97 a table with a joined cell", frame.Tables[2].Range.Cells.Count == 5);
            Check("P7-98 the text around the clip is whole", doc.Content.Text.StartsWith("Before the clip ") && doc.Content.Text.TrimEnd('\r').EndsWith("and after it"));
            Check("P7-98 everything is in the region, and locked", cc.LockContents && frame.Range.Start >= cc.Range.Start - 1 && frame.Range.End <= cc.Range.End);
            Check("P7-99 the number frames a clip of several pages", frame.Range.Text.Split(new[] { Number }, StringSplitOptions.None).Length > 4
                && doc.ComputeStatistics(Word.WdStatistic.wdStatisticPages) >= 2);
            Check("P7-99 nothing in headers or footers", doc.Sections[1].Headers[Word.WdHeaderFooterIndex.wdHeaderFooterPrimary].Shapes.Count == 0);
            Check("P7-99 the person's own header is untouched", doc.Sections[1].Headers[Word.WdHeaderFooterIndex.wdHeaderFooterPrimary].Range.Text.Contains("My own header"));

            word.Selection.EndKey(Word.WdUnits.wdStory);
            manager.InsertCopy("layout-1");
            Check("P7-100 a second copy looks the same", doc.Tables.Count == 2);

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
            Check("P7-100 it all comes back after the save", doc.Tables.Count == 2);

            // The agent stops, then comes back: the clip shows again without anyone asking.
            agent.Stopped = true;
            manager.Revalidate(doc);
            Wait(() => doc.Tables.Count == 0);
            Check("P7-105 without the agent the placeholder says it isn't running", doc.Tables.Count == 0 && doc.Content.Text.Contains("agent isn't running"));
            var calls = agent.Calls;
            Wait(() => false, 6);
            Check("P7-105 the agent isn't called while it's away", agent.Calls == calls);
            agent.Stopped = false;
            Wait(() => doc.Tables.Count == 2);
            Check("P7-105 the clip opens by itself when the agent is back", doc.Tables.Count == 2);

            agent.Refuse = true;
            manager.Revalidate(doc);
            Wait(() => doc.Tables.Count == 0);
            Look(doc, Path.Combine(folder, "revoked"));
            Check("P7-100 a revoked clip leaves only placeholders", doc.Tables.Count == 0 && doc.InlineShapes.Count == 0 && !doc.Content.Text.Contains(Number)
                && !doc.Content.Text.Contains("PEABODY") && doc.Content.Text.Contains(ClipManager.PlaceholderText));
            calls = agent.Calls;
            Wait(() => false, 6);
            Check("P7-105 a revoked clip isn't asked for again", agent.Calls == calls);
            agent.Refuse = false;
            manager.OpenHidden();
            Wait(() => doc.Tables.Count == 2);
            Check("P7-105 Refresh tries a hidden clip again", doc.Tables.Count == 2);
        }
        InATable(word);
        NumbersAndCopies(word);
        Tampering(word);
        LostRegions(word, folder);
        OldInline(word);
        Untitled(word);
        InASentence(word, "a short line", folder);
        InASentence(word, string.Join(" ", Enumerable.Repeat("words", 100)), folder);
        return _failed == 0 ? 0 : 1;
    }

    /// <summary>P7-102: a clip in a cell of the person's own table: hiding it must leave the table.
    /// Called by: Run().</summary>
    private static void InATable(Word.Application word)
    {
        var agent = new AgentClient
        {
            Package = ClipPackage.FromRaw(new Dictionary<string, object> { { "licenseId", "layout-2" }, { "title", "In a table" }, { "segments", new object[] { 1, 2, 3 } } }),
            Reply = Reply(),
        };
        agent.Reply["licenseId"] = "layout-2";
        var doc = word.Documents.Add();
        doc.Content.Text = "Above\rBelow";
        var mine = doc.Tables.Add(doc.Range(6, 6), 2, 2);
        mine.Cell(1, 1).Range.Text = "MY FIGURES";
        mine.Cell(1, 2).Range.Text = "before";
        mine.Cell(2, 2).Range.Text = "MY TOTAL";
        Func<bool> whole = () => doc.Tables.Count == 1 && doc.Tables[1].Rows.Count == 2
            && doc.Content.Text.Contains("MY FIGURES") && doc.Content.Text.Contains("MY TOTAL") && doc.Content.Text.Contains("Below");
        using (var manager = new ClipManager(word, agent))
        {
            var at = mine.Cell(1, 2).Range.End - 1;
            word.Selection.SetRange(at, at);
            manager.InsertAsync(new PendingGrant());
            Wait(() => doc.Content.Text.Contains("PEABODY"), 6);
            Check("P7-102 a clip shows in a cell of the person's table", whole() && doc.Content.Text.Contains("PEABODY"));
            // Content that lands outside the region, or after the region is lost, doesn't stay.
            foreach (var lost in new[] { false, true })
            {
                var refused = false;
                try
                {
                    manager.KeepInside(doc, "layout-2", () =>
                    {
                        var region = doc.SelectContentControlsByTag("rudrm:layout-2")[1];
                        region.LockContents = false;
                        region.LockContentControl = false;
                        if (lost) { region.Range.Text = "LEAK"; region.Delete(false); throw new InvalidOperationException("test"); }
                        var next = doc.Range(region.Range.End + 1, region.Range.End + 1);
                        next.InsertAfter("LEAK");
                    });
                }
                catch (InvalidOperationException) { refused = true; }
                Check("P7-104 content " + (lost ? "without a region" : "outside its region") + " is deleted", refused && whole() && doc.Tables[1].Cell(1, 2).Range.Text.Trim('\r', '\a') == "before" && doc.ContentControls.Count == 0);
                if (lost) break;
                doc.Range(doc.Tables[1].Cell(1, 2).Range.End - 1, doc.Tables[1].Cell(1, 2).Range.End - 1).Select();
                manager.InsertCopy("layout-2");
            }
            doc.Range(doc.Tables[1].Cell(1, 2).Range.End - 1, doc.Tables[1].Cell(1, 2).Range.End - 1).Select();
            manager.InsertCopy("layout-2");
            Check("P7-102 it can be inserted again", whole() && doc.Content.Text.Contains("PEABODY"));

            agent.Refuse = true;
            manager.Revalidate(doc);
            Wait(() => !doc.Content.Text.Contains("PEABODY"), 6);
            Check("P7-102 hiding it leaves the person's table whole", whole());
            Check("P7-102 and nothing of the clip", !doc.Content.Text.Contains("PEABODY") && doc.InlineShapes.Count == 0);
        }
    }

    /// <summary>P7-107: a short clip stays in the sentence; a long paragraph gets a frame of its own.
    /// Called by: Run().</summary>
    private static void InASentence(Word.Application word, string text, string folder)
    {
        var agent = new AgentClient
        {
            Package = ClipPackage.FromRaw(new Dictionary<string, object> { { "licenseId", "layout-3" }, { "title", "Sentence" }, { "segments", new object[] { 1 } } }),
            Text = text,
        };
        var shortClip = text.Length <= 200;
        var doc = word.Documents.Add();
        doc.Content.Text = "Before the clip and after it";
        using (var manager = new ClipManager(word, agent))
        {
            word.Selection.SetRange(16, 16);
            manager.InsertAsync(new PendingGrant());
            Wait(() => doc.Content.Text.Contains(text.Substring(0, 12)));
            var all = doc.Content.Text;
            Check(shortClip ? "P7-107 a short clip stays in the sentence, with the number after it" : "P7-107 a long paragraph gets a frame of its own",
                shortClip ? doc.Tables.Count == 0 && all.Contains("Before the clip " + text + " [Shown to " + Number + "]and after it")
                    : doc.Tables.Count == 1 && doc.Tables[1].Range.Text.Contains(Number) && doc.ContentControls.Count == 1);
            if (shortClip)
            {
                var region = doc.SelectContentControlsByTag("rudrm:layout-3")[1];
                region.LockContents = false;
                region.Range.HighlightColorIndex = Word.WdColorIndex.wdBlack;
                region.LockContents = true;
                Wait(() => region.Range.HighlightColorIndex == Word.WdColorIndex.wdNoHighlight, 14);
                Check("P7-112 a highlighted short clip is written again, unhighlighted", region.Range.HighlightColorIndex == Word.WdColorIndex.wdNoHighlight);
            }
            Check("P7-107 the sentence around it survives", all.Contains("Before the clip") && all.Contains("and after it"));
            Look(doc, Path.Combine(folder, shortClip ? "short" : "long"));
        }
        doc.Close(false);
    }

    /// <summary>P7-108 to P7-110: the frame comes back when changed, each clip keeps its own
    /// number, and a copy of a long clip made while it is hidden gets a frame. Called by: Run().</summary>
    private static void NumbersAndCopies(Word.Application word)
    {
        Func<string, ClipPackage> package = id => ClipPackage.FromRaw(new Dictionary<string, object> { { "licenseId", id }, { "title", id }, { "segments", new object[] { 1 } } });
        var agent = new AgentClient { Package = package("layout-4"), Text = string.Join(" ", Enumerable.Repeat("words", 100)) };
        var doc = word.Documents.Add();
        using (var manager = new ClipManager(word, agent))
        {
            manager.InsertAsync(new PendingGrant());
            Wait(() => doc.Tables.Count == 1);
            Func<Word.ContentControl> region = () => doc.SelectContentControlsByTag("rudrm:layout-4")[1];
            Func<Word.Range> top = () => doc.Tables[1].Cell(1, 1).Range;
            Func<bool> sound = () => doc.Tables.Count == 1 && region().LockContents && region().LockContentControl
                && top().Text.Contains("5418093") && top().Font.Color != Word.WdColor.wdColorWhite;

            region().LockContents = false;
            region().LockContentControl = false;
            Wait(sound, 12);
            Check("P7-108 an unlocked clip is locked again", sound());
            region().LockContents = false;
            top().Font.Color = Word.WdColor.wdColorWhite;
            region().LockContents = true;
            Wait(sound, 12);
            Check("P7-108 a number painted white comes back", sound());

            agent.Package = package("layout-5");
            agent.Number = "7777777";
            agent.Text = "a short line";
            doc.Content.InsertParagraphAfter();
            word.Selection.EndKey(Word.WdUnits.wdStory);
            manager.InsertAsync(new PendingGrant());
            Wait(() => doc.Content.Text.Contains("7777777"), 6);
            doc.Content.InsertParagraphAfter();
            word.Selection.EndKey(Word.WdUnits.wdStory);
            manager.InsertCopy("layout-4");
            Check("P7-109 each clip keeps its own number", doc.Tables.Count == 3 && doc.Tables[3].Range.Text.Contains("5418093") && !doc.Tables[3].Range.Text.Contains("7777777"));
        }
        doc.Close(false);

        agent = new AgentClient { Package = package("layout-6"), Text = string.Join(" ", Enumerable.Repeat("words", 100)), Stopped = true };
        doc = word.Documents.Add();
        using (var manager = new ClipManager(word, agent))
        {
            manager.InsertAsync(new PendingGrant());
            Wait(() => doc.Content.Text.Contains("isn't running"), 6);
            doc.Content.InsertParagraphAfter();
            word.Selection.EndKey(Word.WdUnits.wdStory);
            manager.InsertCopy("layout-6");
            agent.Stopped = false;
            Wait(() => doc.Tables.Count == 2);
            Check("P7-110 a copy of a long clip made while hidden gets a frame", doc.Tables.Count == 2);
        }
        doc.Close(false);
    }

    /// <summary>A long clip in a new document, shown. Called by: Tampering(), LostRegions().</summary>
    private static Word.Document LongClip(Word.Application word, ClipManager manager, AgentClient agent)
    {
        var doc = word.Documents.Add();
        manager.InsertAsync(new PendingGrant());
        Wait(() => doc.Tables.Count == 1);
        return doc;
    }

    private static AgentClient LongAgent(string id)
    {
        return new AgentClient
        {
            Package = ClipPackage.FromRaw(new Dictionary<string, object> { { "licenseId", id }, { "title", id }, { "segments", new object[] { 1 } } }),
            Text = "RUDRMSECRETTEXT with a mispeled wrod " + string.Join(" ", Enumerable.Repeat("words", 100)),
        };
    }

    /// <summary>P7-112: any change to how the number shows is undone, and an untouched clip is left
    /// alone. Called by: Run().</summary>
    private static void Tampering(Word.Application word)
    {
        var agent = LongAgent("layout-8");
        using (var manager = new ClipManager(word, agent))
        {
            var doc = LongClip(word, manager, agent);
            doc.Content.InsertParagraphAfter();
            var end = doc.Content;
            end.Collapse(Word.WdCollapseDirection.wdCollapseEnd);
            end.InsertAfter("my own words");
            Wait(() => false, 25);
            Check("P7-112 an untouched clip isn't written again (undo still works)", doc.Undo() && !doc.Content.Text.Contains("my own words"));

            Func<Word.ContentControl> region = () => doc.SelectContentControlsByTag("rudrm:layout-8")[1];
            Func<Word.Cell> top = () => doc.Tables[1].Cell(1, 1);
            var changes = new Dictionary<string, Tuple<Action, Func<bool>>>
            {
                { "highlighted", Tuple.Create<Action, Func<bool>>(() => top().Range.HighlightColorIndex = Word.WdColorIndex.wdBlack, () => top().Range.HighlightColorIndex == Word.WdColorIndex.wdNoHighlight) },
                { "on a shaded cell", Tuple.Create<Action, Func<bool>>(() => top().Shading.BackgroundPatternColor = Word.WdColor.wdColorGray50, () => top().Shading.BackgroundPatternColor == Word.WdColor.wdColorAutomatic) },
                { "indented off the cell", Tuple.Create<Action, Func<bool>>(() => top().Range.ParagraphFormat.LeftIndent = 900, () => top().Range.ParagraphFormat.LeftIndent < 1) },
                { "in a flattened row", Tuple.Create<Action, Func<bool>>(() => { var row = doc.Tables[1].Rows[2]; row.HeightRule = Word.WdRowHeightRule.wdRowHeightExactly; row.Height = 1; }, () => doc.Tables[1].Rows[2].HeightRule != Word.WdRowHeightRule.wdRowHeightExactly) },
            };
            foreach (var change in changes)
            {
                var done = "";
                try
                {
                    region().LockContents = false;
                    change.Value.Item1();
                    region().LockContents = true;
                    Wait(change.Value.Item2, 14);
                }
                catch (Exception e) { done = " (" + e.Message + ")"; }
                Check("P7-112 a number " + change.Key + " comes back" + done, done == "" && change.Value.Item2());
            }
            doc.Close(false);
        }
    }

    /// <summary>P7-113: content whose region was removed or renamed stays under the add-in.
    /// Called by: Run().</summary>
    private static void LostRegions(Word.Application word, string folder)
    {
        var agent = LongAgent("layout-9");
        using (var manager = new ClipManager(word, agent))
        {
            var doc = LongClip(word, manager, agent);
            Func<Word.ContentControl> region = () => doc.SelectContentControlsByTag("rudrm:layout-9")[1];
            Func<string> saved = () =>
            {
                var path = Path.Combine(folder, "lost.docx");
                manager.SaveStripped(doc, false, path);
                var all = "";
                using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                using (var zip = new ZipArchive(file))
                    foreach (var e in zip.Entries) using (var r = new StreamReader(e.Open())) all += r.ReadToEnd();
                return all;
            };

            region().LockContents = false;
            region().LockContentControl = false;
            region().Tag = "something else";
            var file1 = saved();
            Check("P7-113 a renamed region is still kept out of the saved file", !file1.Contains("RUDRMSECRETTEXT"));
            Check("P7-113 and gets its tag back", doc.SelectContentControlsByTag("rudrm:layout-9").Count == 1);

            region().LockContents = false;
            region().LockContentControl = false;
            region().Delete(false); // the box goes, its content stays
            Check("P7-113 content without its region is kept out of the saved file", !saved().Contains("RUDRMSECRETTEXT") && !doc.Content.Text.Contains("RUDRMSECRETTEXT"));

            manager.InsertCopy("layout-9");
            region().LockContents = false;
            region().LockContentControl = false;
            region().Delete(false);
            Wait(() => !doc.Content.Text.Contains("RUDRMSECRETTEXT"), 14);
            Check("P7-113 content without its region is deleted within seconds", !doc.Content.Text.Contains("RUDRMSECRETTEXT") && doc.Tables.Count == 0);

            manager.InsertCopy("layout-9");
            region().LockContents = false;
            region().LockContentControl = false;
            region().Delete(false);
            Wait(() => !doc.Content.Text.Contains("RUDRMSECRETTEXT"), 14);
            for (var i = 0; i < 20 && doc.Undo(); i++) { }
            Check("P7-113 undo doesn't bring deleted content back", !doc.Content.Text.Contains("RUDRMSECRETTEXT"));

            manager.InsertCopy("layout-9");
            region().LockContents = false;
            region().LockContentControl = false;
            var content = region().Range.Duplicate;
            region().Delete(false);
            content.Tables[1].Delete(); // gone before the add-in looks
            if (content.End > content.Start) content.Delete();
            Wait(() => false, 8);
            for (var i = 0; i < 20 && doc.Undo(); i++) { }
            Wait(() => false, 1);
            Check("P7-113 nor content the person deleted before the add-in looked", !doc.Content.Text.Contains("RUDRMSECRETTEXT"));

            manager.InsertCopy("layout-9");
            region().LockContentControl = false;
            region().LockContents = false;
            region().Delete(true); // the person removes the whole clip: nothing to clean up
            doc.Content.Text = "kept";
            Wait(() => false, 8);
            Check("P7-113 removing a whole clip leaves the rest alone", doc.Content.Text.Contains("kept"));

            var stray = doc.ContentControls.Add(Word.WdContentControlType.wdContentControlRichText, doc.Range(0, 0));
            stray.Tag = "rudrm:layout-9";
            Wait(() => doc.Content.Text.Contains("RUDRMSECRETTEXT"), 14);
            Check("P7-113 an inline region the add-in didn't make never shows a long clip", !doc.Content.Text.Contains("RUDRMSECRETTEXT"));
            doc.Close(false);
        }
    }

    /// <summary>P7-114: an in-sentence region saved by an older add-in gets a frame for a long clip.
    /// Called by: Run().</summary>
    private static void OldInline(Word.Application word)
    {
        var agent = LongAgent("layout-10");
        var doc = word.Documents.Add();
        doc.Content.Text = "Before the clip and after it";
        ClipStore.Add(doc, agent.Package);
        var cc = doc.ContentControls.Add(Word.WdContentControlType.wdContentControlRichText, doc.Range(16, 16));
        cc.Tag = ClipManager.TagPrefix + "layout-10";
        cc.Title = "RUDRM: layout-10";
        using (var manager = new ClipManager(word, agent))
        {
            manager.Attach(doc);
            Wait(() => doc.Content.Text.Contains("RUDRMSECRETTEXT"));
            Check("P7-114 an old in-sentence region of a long clip gets a frame", doc.Tables.Count == 1 && doc.Tables[1].Range.Text.Contains("5418093"));
        }
        doc.Close(false);
    }

    /// <summary>P7-111: a region with no title is still counted as showing, so it gets every
    /// protection. Called by: Run().</summary>
    private static void Untitled(Word.Application word)
    {
        var agent = new AgentClient { Text = "UNTITLED SECRET" };
        var doc = word.Documents.Add();
        using (var manager = new ClipManager(word, agent))
        {
            var pkg = ClipPackage.FromRaw(new Dictionary<string, object> { { "licenseId", "layout-7" }, { "title", "Untitled" }, { "targetApp", "word" } });
            ClipStore.Add(doc, pkg);
            doc.ContentControls.Add(Word.WdContentControlType.wdContentControlRichText, doc.Content).Tag = ClipManager.TagPrefix + pkg.LicenseId;
            manager.Attach(doc);
            Wait(() => doc.Content.Text.Contains("UNTITLED SECRET"), 6);
            Wait(() => manager.HasVisiblePlaintext(doc), 3);
            Check("P7-111 a region with no title counts as showing", doc.Content.Text.Contains("UNTITLED SECRET") && manager.HasVisiblePlaintext(doc));
        }
        doc.Close(false);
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
