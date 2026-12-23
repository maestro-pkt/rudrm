// The window that shows an email's protected clips (site/history/
// outlook-clip-design.md). The message itself only ever holds a placeholder, so
// Outlook has nothing to autosave, cache or sync. The content exists here, in
// memory: the window is excluded from screen capture, can't be copied from, and
// goes back to a placeholder when a renewal is refused.
//
// Here rather than in Rudrm.Outlook because it needs no Office types, so the
// tests can drive it.

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Windows.Forms;

namespace Rudrm.Office
{
    /// <summary>One clip as the window shows it: content, or why not.</summary>
    public sealed class ClipView
    {
        /// <summary>The content item's title, or a generic label before it is known.</summary>
        public string Title;
        /// <summary>The clip's blocks; null shows the placeholder.</summary>
        public List<ClipBlock> Blocks;
        /// <summary>Why there is no content.</summary>
        public string Error;
    }

    /// <summary>A read-only text box that only scrolls: no copy, cut or shortcuts.</summary>
    public sealed class ProtectedTextBox : RichTextBox
    {
        private const int WM_KEYDOWN = 0x100, WM_CUT = 0x300, WM_COPY = 0x301;

        /// <summary>Creates the box with shortcuts, links and drag-out off.</summary>
        public ProtectedTextBox()
        {
            ReadOnly = true;
            ShortcutsEnabled = false;
            DetectUrls = false;
            EnableAutoDragDrop = false;
            BackColor = SystemColors.Window;
            BorderStyle = BorderStyle.None;
            Font = new Font("Calibri", 11f);
        }

        /// <summary>Only the keys that move around the text get through.</summary>
        /// <param name="key">The key pressed.</param>
        public static bool KeyAllowed(Keys key)
        {
            return key == Keys.Up || key == Keys.Down || key == Keys.Left || key == Keys.Right ||
                   key == Keys.PageUp || key == Keys.PageDown || key == Keys.Home || key == Keys.End;
        }

        // Filtered here, not in ProcessCmdKey: a form inside Outlook runs on Outlook's
        // message loop, which never calls WinForms' key preprocessing.
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_COPY || m.Msg == WM_CUT) return;
            if (m.Msg == WM_KEYDOWN && !KeyAllowed((Keys)(m.WParam.ToInt64() & 0xFFFF))) return;
            base.WndProc(ref m);
        }
    }

    /// <summary>
    /// Shows the clips one email refers to. Asks rudrm-agent for each reference
    /// (the server checks this reader), renews the leases at 80% and replaces a
    /// clip with the reason when that fails.
    /// </summary>
    public sealed class ProtectedClipForm : Form
    {
        private sealed class Clip
        {
            public string Reference;
            public ClipPackage Package;
            public long RenewAfterMs;
            public readonly ClipView View = new ClipView { Title = "Protected content", Error = "checking your access..." };
        }

        private readonly AgentClient _agent;
        private readonly List<Clip> _clips;
        private readonly ProtectedTextBox _box = new ProtectedTextBox { Dock = DockStyle.Fill };
        private readonly Timer _renew = new Timer();
        private bool _closed;

        /// <summary>Creates the window for a message's references.</summary>
        /// <param name="agent">The add-in's pipe client; used on a worker thread.</param>
        /// <param name="references">From <see cref="ClipReference.Find"/>.</param>
        public ProtectedClipForm(AgentClient agent, IList<string> references)
        {
            _agent = agent;
            _clips = references.Select(r => new Clip { Reference = r }).ToList();
            Text = "RUDRM - protected content";
            Size = new Size(640, 720);
            StartPosition = FormStartPosition.CenterScreen;
            Padding = new Padding(12);
            BackColor = SystemColors.Window;
            Controls.Add(_box);
            _renew.Tick += (s, e) => { _renew.Stop(); Fetch(_clips.Where(c => c.View.Blocks != null).ToList()); };
        }

        // Before anything is shown, and again if WinForms recreates the handle.
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            CaptureExclusion.Protect(Handle); // throws: fail closed, no window
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            Render(_box, _clips.Select(c => c.View));
            Fetch(_clips);
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            _closed = true;
            _renew.Dispose();
            _box.Clear();
            var held = _clips.Where(c => c.Package != null).Select(c => c.Package.LicenseId).ToList();
            foreach (var id in held) _agent.RunAsync(a => { a.Close(id); return true; });
            foreach (var c in _clips) c.View.Blocks = null;
            base.OnFormClosed(e);
        }

        // Read (first time) and open (every time) each clip on a worker thread, then
        // update the window on its own thread. BeginInvoke, not await: inside an
        // Office host there may be no SynchronizationContext to come back on.
        private void Fetch(List<Clip> clips)
        {
            var renewing = clips.Any(c => c.View.Blocks != null);
            _agent.RunAsync(agent =>
            {
                var updates = new List<Action>();
                foreach (var clip in clips)
                {
                    var c = clip;
                    try
                    {
                        var package = c.Package ?? agent.Read(c.Reference);
                        var opened = agent.Open(package);
                        updates.Add(() =>
                        {
                            c.Package = package;
                            c.RenewAfterMs = opened.RenewAfterMs;
                            c.View.Title = package.Title;
                            c.View.Blocks = opened.WithPictures;
                            c.View.Error = null;
                        });
                    }
                    catch (Exception ex)
                    {
                        // Refused, revoked, expired or no agent: whatever it is, nothing stays shown.
                        updates.Add(() =>
                        {
                            c.View.Blocks = null;
                            c.View.Error = ex.Message;
                        });
                    }
                }
                return updates;
            }).ContinueWith(task =>
            {
                if (_closed || !IsHandleCreated) return;
                BeginInvoke((Action)(() =>
                {
                    if (_closed) return;
                    var failed = task.IsFaulted;
                    if (failed) foreach (var c in clips) { c.View.Blocks = null; c.View.Error = task.Exception.GetBaseException().Message; }
                    else foreach (var update in task.Result) update();
                    // A renewal that succeeded changes nothing on screen; keep the scroll position.
                    if (!renewing || failed || clips.Any(c => c.View.Blocks == null)) Render(_box, _clips.Select(c => c.View));
                    var next = _clips.Where(c => c.View.Blocks != null).Select(c => c.RenewAfterMs).DefaultIfEmpty(0).Min();
                    if (next <= 0) return;
                    _renew.Interval = (int)Math.Max(1000, Math.Min(next, int.MaxValue));
                    _renew.Start();
                }));
            });
        }

        /// <summary>Replace the box's content with these clips.</summary>
        /// <param name="box">The box to fill.</param>
        /// <param name="clips">The clips in message order.</param>
        public static void Render(ProtectedTextBox box, IEnumerable<ClipView> clips)
        {
            box.ReadOnly = false; // pictures can't be inserted into a read-only box
            try
            {
                box.Clear();
                foreach (var clip in clips)
                {
                    if (clip.Blocks == null)
                    {
                        Append(box, "[Protected content] " + clip.Title + " - " + clip.Error + "\n\n", FontStyle.Italic);
                        continue;
                    }
                    Append(box, clip.Title + "\n", FontStyle.Bold);
                    var start = box.TextLength;
                    var laid = RichLayout.Build(clip.Blocks, "\n", "\n");
                    Append(box, laid.Text + "\n\n", FontStyle.Regular);
                    Format(box, start, laid);
                    // Last picture first, so the earlier offsets stay right.
                    foreach (var p in laid.Pictures.OrderByDescending(p => p.Offset))
                    {
                        box.Select(start + p.Offset, 1);
                        box.SelectedRtf = PictureRtf(p.Picture, box.ClientSize.Width);
                    }
                }
                box.Select(0, 0);
            }
            finally { box.ReadOnly = true; }
        }

        private static void Append(RichTextBox box, string text, FontStyle style)
        {
            var start = box.TextLength;
            box.AppendText(text);
            box.Select(start, box.TextLength - start);
            box.SelectionFont = new Font(box.Font, style);
        }

        // Runs overlap (bold over italic), and a font is set whole, so style each stretch
        // between run boundaries with everything that covers it.
        private static void Format(RichTextBox box, int start, LaidOut laid)
        {
            var edges = laid.Runs.SelectMany(r => new[] { r.Start, r.Start + r.Length }).Distinct().OrderBy(x => x).ToList();
            for (var i = 0; i + 1 < edges.Count; i++)
            {
                var from = edges[i];
                var covering = laid.Runs.Where(r => r.Start <= from && from < r.Start + r.Length).ToList();
                if (covering.Count == 0) continue;
                var style = FontStyle.Regular;
                if (covering.Any(r => r.Bold)) style |= FontStyle.Bold;
                if (covering.Any(r => r.Italic)) style |= FontStyle.Italic;
                if (covering.Any(r => r.Underline)) style |= FontStyle.Underline;
                if (covering.Any(r => r.Strike)) style |= FontStyle.Strikeout;
                var factor = covering.Max(r => r.SizeFactor);
                box.Select(start + from, edges[i + 1] - from);
                box.SelectionFont = new Font(covering.Any(r => r.Mono) ? "Consolas" : box.Font.FontFamily.Name,
                    box.Font.Size * (factor > 0 ? factor : 1f), style);
            }
        }

        // The picture goes in as RTF, straight from memory: no clipboard, no file.
        private static string PictureRtf(StitchedPicture picture, int boxWidth)
        {
            var scale = Math.Min(1.0, Math.Max(100, boxWidth - 30) / (double)picture.Width);
            var rtf = new StringBuilder(picture.Png.Length * 2 + 120);
            rtf.AppendFormat(CultureInfo.InvariantCulture, @"{{\rtf1{{\pict\pngblip\picw{0}\pich{1}\picwgoal{2}\pichgoal{3} ",
                picture.Width, picture.Height, (int)(picture.Width * scale * 15), (int)(picture.Height * scale * 15));
            foreach (var b in picture.Png) rtf.Append(b.ToString("x2", CultureInfo.InvariantCulture));
            return rtf.Append("}}").ToString();
        }
    }
}
