// A console program that tries out Rudrm.Office.Core without Office. Exit code 0 = passed, 1 = failed.
//
// Usage: Rudrm.Office.Smoke [word|ppt]
//        Rudrm.Office.Smoke --squat-test   (P9-90; no rudrm-agent running)
//        Rudrm.Office.Smoke --layout-test  (no agent needed)
//
// The two tests run in CI (.forgejo/workflows/ci.yml); the first form is run by hand, with a
// running agent and a grant just made in the viewer:
// hello -> pending -> redeem the newest grant -> open (lease + decrypt) ->
// round-trip the package through JSON (as the document stores it) -> open
// again (renewal) -> close.
using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using Rudrm.Office;

/// <summary>
/// Console smoke driver for the Office-independent core: talks to a live
/// rudrm-agent over the pipe (hello → pending → redeem → open → renew →
/// close), plus offline layout tests and the P9-90 pipe-squat test.
/// </summary>
internal static class Program
{
    /// <summary>
    /// P9-90: squat on the agent's pipe name and answer like an agent;
    /// AgentClient must refuse to send anything to it.
    /// </summary>
    /// <returns>0 on PASS, 1 on FAIL.</returns>
    /// <remarks>Called by: Main() for --squat-test.</remarks>
    private static int SquatTest()
    {
        using (var server = new NamedPipeServerStream(AgentClient.PipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous))
        {
            string received = null;
            // The false agent: waits for a client, notes what it receives and answers as if all is
            // well.
            var serving = System.Threading.Tasks.Task.Run(() =>
            {
                server.WaitForConnection();
                var reader = new StreamReader(server, new UTF8Encoding(false));
                received = reader.ReadLine();
                if (received == null) return;
                var reply = Encoding.UTF8.GetBytes("{\"id\":1,\"ok\":true,\"result\":{\"deviceId\":\"squatter\"}}\n");
                server.Write(reply, 0, reply.Length);
                server.Flush();
            });
            string outcome;
            using (var agent = new AgentClient())
            {
                try
                {
                    agent.Hello();
                    outcome = "FAIL: the squatter answered and was believed";
                }
                catch (AgentException e)
                {
                    // Any other error (a timeout, say) would not prove that the client looked at
                    // who was there.
                    outcome = e.GetType().Name == "AgentUnavailableException" && e.Message == "the process serving the RUDRM pipe is not rudrm-agent"
                        ? "PASS: " + e.Message
                        : "FAIL: " + e.GetType().Name + ": " + e.Message;
                }
            }
            serving.Wait(5000);
            if (received != null) outcome = "FAIL: the squatter received " + received;
            Console.WriteLine("P9-90 " + outcome);
            return outcome.StartsWith("PASS") ? 0 : 1;
        }
    }

    /// <summary>Offline checks for layout, stitching, Flat OPC and temp files.</summary>
    /// <returns>0 when every check passes, 1 otherwise.</returns>
    /// <remarks>Called by: Main() for --layout-test.</remarks>
    private static int LayoutTest()
    {
        var failures = 0;
        // Prints one PASS or FAIL line and counts the failures.
        Action<string, bool> check = (name, ok) => { Console.WriteLine((ok ? "PASS " : "FAIL ") + name); if (!ok) failures++; };

        var blocks = new System.Collections.Generic.List<ClipBlock>
        {
            new ClipBlock { Type = "h1", Text = "Title" },
            new ClipBlock { Type = "p", Text = "plain bold end", Marks = { new ClipMark { Start = 6, End = 10, Flag = 'b' } } },
            new ClipBlock { Type = "bullet", Text = "one" },
            new ClipBlock { Type = "ordered", Text = "first" },
            new ClipBlock { Type = "ordered", Text = "second" },
            new ClipBlock { Type = "p", Text = "after" },
            new ClipBlock { Type = "ordered", Text = "restart" },
        };
        var l = RichLayout.Build(blocks, "\v", "\v");
        check("blocks join with the separator, lists get prefixes",
            l.Text == "Title\vplain bold end\v\u2022 one\v1. first\v2. second\vafter\v1. restart");
        var bold = l.Runs.Find(r => r.Bold && r.SizeFactor == 0);
        check("a mark lands on its characters, after the block's start",
            l.Text.Substring(bold.Start, bold.Length) == "bold");
        var head = l.Runs.Find(r => r.SizeFactor > 1.5f);
        check("a heading is bold and larger over the whole block", head.Bold && l.Text.Substring(head.Start, head.Length) == "Title");

        var odd = RichLayout.Build(new[] { new ClipBlock { Text = "ab", Marks = { new ClipMark { Start = 1, End = 99, Flag = 'i' }, new ClipMark { Start = 5, End = 9, Flag = 'b' }, new ClipMark { Start = 0, End = 1, Flag = '?' } } } }, "\r", "\v");
        check("out-of-range and unknown marks are clamped or dropped, never thrown",
            odd.Runs.Count == 1 && odd.Runs[0].Start == 1 && odd.Runs[0].Length == 1 && odd.Runs[0].Italic);

        var nl = RichLayout.Build(new[] { new ClipBlock { Text = "a\nb", Marks = { new ClipMark { Start = 2, End = 3, Flag = 'b' } } } }, "\r", "\v");
        check("a newline inside a block becomes a line break and keeps the offsets",
            nl.Text == "a\vb" && nl.Text.Substring(nl.Runs[0].Start, nl.Runs[0].Length) == "b");

        var a = RichLayout.Signature(blocks);
        blocks[1].Marks.Clear();
        check("the signature changes when only a mark changes", a != RichLayout.Signature(blocks));

        // Pictures (step 3): tiles stitched at their offsets, a marker in the text, a stable hash.
        // Makes a PNG of one plain color.
        Func<System.Drawing.Color, int, int, byte[]> tilePng = (c, w, h) =>
        {
            using (var bmp = new System.Drawing.Bitmap(w, h))
            {
                using (var g = System.Drawing.Graphics.FromImage(bmp)) g.Clear(c);
                using (var ms = new System.IO.MemoryStream()) { bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png); return ms.ToArray(); }
            }
        };
        var tiles = new System.Collections.Generic.List<PictureTile>
        {
            new PictureTile { Left = 0, Top = 0, Width = 512, Height = 100, Png = tilePng(System.Drawing.Color.Red, 512, 100) },
            new PictureTile { Left = 512, Top = 0, Width = 88, Height = 100, Png = tilePng(System.Drawing.Color.Blue, 88, 100) },
        };
        var pic = PictureStitcher.Stitch(tiles);
        check("tiles stitch into one picture of the full size", pic.Width == 600 && pic.Height == 100);
        using (var ms = new System.IO.MemoryStream(pic.Png))
        using (var img = new System.Drawing.Bitmap(ms))
        {
            check("each tile sits at its offset",
                img.GetPixel(10, 10).ToArgb() == System.Drawing.Color.Red.ToArgb() && img.GetPixel(550, 10).ToArgb() == System.Drawing.Color.Blue.ToArgb());
        }
        check("stitching the same tiles gives the same hash", PictureStitcher.Stitch(tiles).Hash == pic.Hash);
        var threw = false;
        try { PictureStitcher.Stitch(new[] { new PictureTile { Left = -1, Top = 0, Width = 1, Height = 1, Png = tiles[0].Png } }); }
        catch (ArgumentException) { threw = true; }
        check("a bad tile position is refused", threw);

        var mixed = new System.Collections.Generic.List<ClipBlock>
        {
            new ClipBlock { Type = "p", Text = "before" },
            new ClipBlock { Type = "picture", Picture = pic },
            new ClipBlock { Type = "p", Text = "after" },
        };
        var ml = RichLayout.Build(mixed, "\v", "\v");
        check("a picture takes one marker character and is placed there",
            ml.Text == "before\v\uFFFC\vafter" && ml.Pictures.Count == 1 && ml.Pictures[0].Offset == 7 && ml.Text[ml.Pictures[0].Offset] == PictureMarker.Char);
        var sigBefore = RichLayout.Signature(mixed);
        var other = PictureStitcher.Stitch(new[] { new PictureTile { Left = 0, Top = 0, Width = 10, Height = 10, Png = tilePng(System.Drawing.Color.Green, 10, 10) } });
        mixed[1] = new ClipBlock { Type = "picture", Picture = other };
        check("the signature changes when only a picture changes", sigBefore != RichLayout.Signature(mixed));

        var xml = FlatOpc.InlinePicture(pic, "x\"<y>");
        var doc = new System.Xml.XmlDocument();
        doc.LoadXml(xml);
        check("the Flat OPC package is well-formed, embeds the PNG and never links it",
            xml.Contains("r:embed=\"rId1\"") && !xml.Contains("r:link") && !xml.Contains("TargetMode") && xml.Contains(Convert.ToBase64String(pic.Png, 0, 15)));
        {
            var data = new byte[] { 1, 2, 3, 4, 5 };
            string seen = null; byte[] read = null;
            PictureTempFile.Use(data, p => { seen = p; read = System.IO.File.ReadAllBytes(p); return 0; });
            check("the temp file holds the picture while it is used", read != null && read.Length == 5 && read[4] == 5);
            check("the temp file is gone afterwards", seen != null && !System.IO.File.Exists(seen));
            // The callback throws on purpose: the file must be removed all the same.
            try { PictureTempFile.Use<int>(data, p => { seen = p; throw new InvalidOperationException("x"); }); } catch (InvalidOperationException) { }
            check("the temp file is gone after a failure too", !System.IO.File.Exists(seen));
            var left = System.IO.Path.Combine(PictureTempFile.Folder, "left-over.png");
            System.IO.File.WriteAllBytes(left, data);
            PictureTempFile.Sweep();
            check("a sweep removes a leftover", !System.IO.File.Exists(left));
        }
        return failures == 0 ? 0 : 1;
    }

    /// <summary>
    /// Entry point: <c>--squat-test</c>, <c>--layout-test</c>, or a live-agent
    /// round trip for <c>word</c> (default) / <c>ppt</c>.
    /// </summary>
    /// <param name="args">Mode flags as above.</param>
    /// <returns>0 on success, 1 on failure.</returns>
    /// <remarks>Called by: Windows, when the program starts.</remarks>
    private static int Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--squat-test") return SquatTest();
        if (args.Length > 0 && args[0] == "--layout-test") return LayoutTest();
        var app = args.Length > 0 ? args[0] : "word";
        using (var agent = new AgentClient())
        {
            try
            {
                Console.WriteLine("pipe: " + AgentClient.PipeName);
                Console.WriteLine("hello: deviceId " + agent.Hello()["deviceId"]);
                var grants = agent.Pending(app);
                Console.WriteLine("pending " + app + " grants: " + grants.Count);
                foreach (var g in grants) Console.WriteLine("  " + g.GrantId + "  " + g);
                if (grants.Count == 0) return 0;

                var pkg = agent.Redeem(grants[0].GrantId);
                Console.WriteLine("redeemed -> license " + pkg.LicenseId + ", \"" + pkg.Title + "\"");
                var stored = pkg.ToJson();
                Console.WriteLine("package JSON: " + stored.Length + " chars, contains a key: " +
                                  (stored.Contains("wrappedKey") || stored.Contains("dek")));

                var opened = agent.Open(ClipPackage.FromJson(stored));
                Console.WriteLine("lease " + opened.LeaseId + " expires " + opened.ExpiresAt + ", renew in " + opened.RenewAfterMs + " ms");
                for (var i = 0; i < opened.Paragraphs.Count; i++) Console.WriteLine("  [" + i + "] " + opened.Paragraphs[i]);

                var renewed = agent.Open(ClipPackage.FromJson(stored));
                Console.WriteLine("renewed -> lease " + renewed.LeaseId);
                agent.Close(pkg.LicenseId);
                Console.WriteLine("closed");
                return 0;
            }
            catch (AgentException e)
            {
                Console.WriteLine("agent error: " + e.Message);
                return 1;
            }
        }
    }
}
