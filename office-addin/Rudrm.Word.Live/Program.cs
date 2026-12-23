// P7-90 to P7-32: AutoRecover and drag and drop while a clip shows, in real Word. About 3.5 minutes,
// because Word's shortest AutoRecover interval is one minute. Close Word first. The person's two
// settings are put back at the end.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;
using Rudrm.Office;
using Rudrm.WordAddIn;
using Word = Microsoft.Office.Interop.Word;

internal static class Program
{
    private const string Control = "RUDRMCONTROLTEXT", Secret = "RUDRMSECRETTEXT";
    private static int _failed;

    [STAThread]
    private static int Main()
    {
        if (Process.GetProcessesByName("WINWORD").Length > 0) { Console.WriteLine("Close Word first."); return 2; }
        var start = DateTime.Now;
        var word = StartWord(out var process);
        int interval = word.Options.SaveInterval;
        bool drag = word.Options.AllowDragAndDrop;
        try
        {
            word.Options.SaveInterval = 1;
            word.Options.AllowDragAndDrop = true;

            // The control: the same search must find ordinary text in a snapshot.
            var plain = word.Documents.Add();
            plain.Content.Text = Control;
            WaitForSnapshot(plain);
            Check("P7-90 control: Word's AutoRecover does write ordinary text to disk", Snapshots(Control, start).Any());
            plain.Close(false);

            var agent = new AgentClient { Text = Secret };
            var clips = new ClipManager(word, agent);
            var doc = word.Documents.Add();
            AddClip(doc);
            clips.Attach(doc);
            Pump(20, () => clips.HasVisiblePlaintext(doc));
            Check("P7-90 the clip shows", doc.Content.Text.Contains(Secret));
            Check("P7-90 AutoRecover and drag and drop are off, and the pane says so",
                word.Options.SaveInterval == 0 && !word.Options.AllowDragAndDrop && clips.Notice != null);
            word.Options.SaveInterval = 1;
            Pump(15, () => word.Options.SaveInterval == 0);
            Check("P7-91 turned on again while the clip shows: off within seconds", word.Options.SaveInterval == 0);
            WaitForSnapshot(doc);
            Check("P7-90 no snapshot holds the clip's text", !Snapshots(Secret, start).Any());

            agent.Refuse = true;
            clips.Revalidate(doc);
            Pump(20, () => clips.Notice == null);
            Check("P7-92 after a revocation the clip is hidden and both settings are back",
                !doc.Content.Text.Contains(Secret) && word.Options.SaveInterval == 1 && word.Options.AllowDragAndDrop);

            agent.Refuse = false;
            clips.Revalidate(doc);
            Pump(20, () => clips.HasVisiblePlaintext(doc));
            var heldAtCrash = word.Options.SaveInterval == 0;
            process.Kill(); // this program's own Word
            process.WaitForExit();
            word = StartWord(out process);
            word.Documents.Add();
            clips = new ClipManager(word, agent);
            Pump(20, () => Kept() == 0);
            Check("P7-93 Word killed while the clip showed: the next start gives both settings back",
                heldAtCrash && Kept() == 0 && word.Options.SaveInterval == 1 && word.Options.AllowDragAndDrop);
        }
        catch (Exception e) { Check("unexpected: " + e, false); }
        finally
        {
            word.Options.SaveInterval = interval;
            word.Options.AllowDragAndDrop = drag;
            word.Quit(false);
            Registry.CurrentUser.DeleteSubKeyTree(SettingHold.DefaultKey, false);
        }
        Console.WriteLine(_failed == 0 ? "all passed" : _failed + " failed");
        return _failed == 0 ? 0 : 1;
    }

    private static Word.Application StartWord(out Process process)
    {
        var word = new Word.Application { Visible = true, DisplayAlerts = Word.WdAlertLevel.wdAlertsNone };
        process = Process.GetProcessesByName("WINWORD").Single();
        return word;
    }

    private static void AddClip(Word.Document doc)
    {
        var pkg = ClipPackage.FromRaw(new Dictionary<string, object> { ["licenseId"] = "live-test", ["title"] = "Live test", ["targetApp"] = "word" });
        ClipStore.Add(doc, pkg);
        var cc = doc.ContentControls.Add(Word.WdContentControlType.wdContentControlRichText, doc.Content);
        cc.Tag = ClipManager.TagPrefix + pkg.LicenseId;
    }

    /// <summary>Word only writes a snapshot of a document that changed, so type outside the clip.</summary>
    private static void WaitForSnapshot(Word.Document doc)
    {
        for (var i = 0; i < 3; i++)
        {
            Pump(27, () => false);
            doc.Content.InsertParagraphAfter();
            doc.Saved = false;
        }
        Pump(10, () => false);
    }

    private static int Kept()
    {
        using (var k = Registry.CurrentUser.OpenSubKey(SettingHold.DefaultKey)) return k == null ? 0 : k.ValueCount;
    }

    private static IEnumerable<string> Snapshots(string text, DateTime since)
    {
        var roots = new[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"Microsoft\Word"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Microsoft\Office\UnsavedFiles"),
        };
        foreach (var file in roots.Where(Directory.Exists).SelectMany(r => Directory.GetFiles(r, "*", SearchOption.AllDirectories)))
        {
            if (File.GetLastWriteTime(file) < start(since)) continue;
            var ms = new MemoryStream();
            using (var fs = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) fs.CopyTo(ms);
            var hit = Holds(ms.ToArray(), text);
            if (!hit && ms.Length > 4 && ms.GetBuffer()[0] == 'P' && ms.GetBuffer()[1] == 'K')
            {
                using (var zip = new ZipArchive(ms))
                    hit = zip.Entries.Any(e => { using (var r = new StreamReader(e.Open())) return r.ReadToEnd().Contains(text); });
            }
            if (hit) yield return file;
        }
        DateTime start(DateTime t) { return t.AddSeconds(-1); }
    }

    private static bool Holds(byte[] b, string text)
    {
        return Encoding.UTF8.GetString(b).Contains(text) || Encoding.Unicode.GetString(b).Contains(text);
    }

    private static void Pump(int seconds, Func<bool> done)
    {
        var end = DateTime.Now.AddSeconds(seconds);
        while (DateTime.Now < end && !done()) { Application.DoEvents(); Thread.Sleep(50); }
    }

    private static void Check(string what, bool ok)
    {
        if (!ok) _failed++;
        Console.WriteLine((ok ? "PASS  " : "FAIL  ") + what);
    }
}
