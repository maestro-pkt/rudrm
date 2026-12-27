// The window that shows an email's protected clips (site/history/
// outlook-clip-design.md). The message itself only ever holds a placeholder, so
// Outlook has nothing to autosave, cache or sync. The content exists here, in
// memory: the window is excluded from screen capture, can't be copied from, and
// goes back to a placeholder when a renewal is refused.
//
// Here rather than in Rudrm.Outlook because it needs no Office types, so the
// tests can drive it.
//
// This is WinForms, .NET's classic window toolkit. Every window has a "handle" (HWND), the
// number Windows knows it by, and receives "messages" such as "key pressed". Only the thread
// that made a window may touch it; BeginInvoke queues work for that thread.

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
    /// <remarks>Called by: ProtectedClipForm keeps one per clip and Render() draws them;
    /// EmailClipTests.</remarks>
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
    /// <remarks>Called by: ProtectedClipForm and EmailClipTests.</remarks>
    public sealed class ProtectedTextBox : RichTextBox
    {
        /// <summary>Numbers of the Windows messages for a key press, Cut and Copy.</summary>
        private const int WM_KEYDOWN = 0x100, WM_CUT = 0x300, WM_COPY = 0x301;

        /// <summary>Creates the box with shortcuts, links and drag-out off.</summary>
        /// <remarks>Called by: ProtectedClipForm and EmailClipTests.</remarks>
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
        /// <returns>True for the arrows, Page Up, Page Down, Home and End.</returns>
        /// <remarks>Called by: WndProc(), and EmailClipTests.</remarks>
        public static bool KeyAllowed(Keys key)
        {
            return key == Keys.Up || key == Keys.Down || key == Keys.Left || key == Keys.Right ||
                   key == Keys.PageUp || key == Keys.PageDown || key == Keys.Home || key == Keys.End;
        }

        /// <summary>Receives every Windows message for the box, and drops copy, cut and most keys.</summary>
        /// <param name="m">The message; WParam holds the key's code in its low 16 bits.</param>
        /// <remarks>
        /// Filtered here, not in ProcessCmdKey: a form inside Outlook runs on Outlook's
        /// message loop, which never calls WinForms' key preprocessing.
        /// Called by: Windows Forms, for each message.
        /// </remarks>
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
    /// <remarks>Called by: ThisAddIn.ShowProtected() in the Outlook add-in, and
    /// EmailClipTests.</remarks>
    public sealed class ProtectedClipForm : Form
    {
        /// <summary>
        /// One clip of the message: its reference, and what has been fetched for it so far.
        /// </summary>
        /// <remarks>Called by: ProtectedClipForm only.</remarks>
        private sealed class Clip
        {
            /// <summary>The reference from the message's marker.</summary>
            public string Reference;
            /// <summary>
            /// The key-free package; null until the first fetch works, then used again for each
            /// renewal.
            /// </summary>
            public ClipPackage Package;
            /// <summary>How long after the last open to renew, in milliseconds.</summary>
            public long RenewAfterMs;
            /// <summary>What the window shows for this clip.</summary>
            public readonly ClipView View = new ClipView { Title = "Protected content", Error = "checking your access..." };
        }

        // The pipe client, the message's clips, the box that shows them, the timer for the next
        // renewal, and whether the window has closed (a fetch may still be running then).
        private readonly AgentClient _agent;
        private readonly List<Clip> _clips;
        private readonly ProtectedTextBox _box = new ProtectedTextBox { Dock = DockStyle.Fill };
        private readonly Timer _renew = new Timer();
        private bool _closed;

        /// <summary>Creates the window for a message's references.</summary>
        /// <param name="agent">The add-in's pipe client; used on a worker thread.</param>
        /// <param name="references">From <see cref="ClipReference.Find"/>.</param>
        /// <remarks>Called by: ThisAddIn.ShowProtected() in the Outlook add-in, and
        /// EmailClipTests.</remarks>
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
            // Renew only what is showing: a clip that was refused stays refused until the window is
            // opened again.
            _renew.Tick += (s, e) => { _renew.Stop(); Fetch(_clips.Where(c => c.View.Blocks != null).ToList()); };
        }

        /// <summary>Excludes the window from screen capture before anything is shown.</summary>
        /// <param name="e">Not used.</param>
        /// <remarks>Called by: Windows Forms, when the window's handle is made, and again if it is
        /// ever remade: a new handle starts without the exclusion.</remarks>
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            CaptureExclusion.Protect(Handle); // throws: fail closed, no window
        }

        /// <summary>Shows the placeholders at once, then asks for the content.</summary>
        /// <param name="e">Not used.</param>
        /// <remarks>Called by: Windows Forms, the first time the window appears.</remarks>
        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            Render(_box, _clips.Select(c => c.View));
            Fetch(_clips);
        }

        /// <summary>Clears the content and gives the leases back to the agent.</summary>
        /// <param name="e">Why it closed; not used.</param>
        /// <remarks>Called by: Windows Forms, after the window closes.</remarks>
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

        /// <summary>
        /// Reads (first time) and opens (every time) each clip on a worker thread, then
        /// updates the window on its own thread and sets the timer for the next renewal.
        /// </summary>
        /// <param name="clips">The clips to fetch or renew.</param>
        /// <remarks>
        /// BeginInvoke, not await: inside an Office host there may be no
        /// SynchronizationContext (what "await" uses to return to the window's thread).
        /// Called by: OnShown() for all clips, and the renewal timer for those showing.
        /// </remarks>
        private void Fetch(List<Clip> clips)
        {
            var renewing = clips.Any(c => c.View.Blocks != null);
            _agent.RunAsync(agent =>
            {
                // The worker thread must not touch the window, so it collects the changes as a list
                // of small functions, and the window's thread runs them.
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
                    // One timer serves all clips, so it follows the one that needs renewing first.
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
        /// <remarks>Called by: OnShown(), Fetch(), and EmailClipTests.</remarks>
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

        /// <summary>Adds text at the end of the box in one style.</summary>
        /// <param name="box">The box.</param>
        /// <param name="text">The text to add.</param>
        /// <param name="style">Regular, bold or italic.</param>
        /// <remarks>Called by: Render().</remarks>
        private static void Append(RichTextBox box, string text, FontStyle style)
        {
            var start = box.TextLength;
            box.AppendText(text);
            box.Select(start, box.TextLength - start);
            box.SelectionFont = new Font(box.Font, style);
        }

        /// <summary>Applies a clip's formatting to the text just added.</summary>
        /// <param name="box">The box.</param>
        /// <param name="start">Where the clip's text starts in the box.</param>
        /// <param name="laid">The clip's text and formatting runs.</param>
        /// <remarks>
        /// Runs overlap (bold over italic), and a font is set whole, so style each stretch
        /// between run boundaries with everything that covers it.
        /// Called by: Render().
        /// </remarks>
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
                var family = covering.Select(r => r.Font).FirstOrDefault(f => f != null);
                box.SelectionFont = new Font(covering.Any(r => r.Mono) ? "Consolas" : family ?? box.Font.FontFamily.Name,
                    box.Font.Size * (factor > 0 ? factor : 1f), style);
                if (covering.Any(r => r.Subscript)) box.SelectionCharOffset = -(int)(box.Font.Size / 3);
                if (covering.Any(r => r.Superscript)) box.SelectionCharOffset = (int)(box.Font.Size / 2);
                var color = covering.Select(r => r.Color).FirstOrDefault(c => c != null);
                if (color != null) box.SelectionColor = ColorTranslator.FromHtml(color);
                var back = covering.Select(r => r.Highlight).FirstOrDefault(c => c != null);
                if (back != null) box.SelectionBackColor = ColorTranslator.FromHtml(back);
            }
        }

        /// <summary>
        /// Wraps a picture in RTF (Rich Text Format), which the box can insert straight from
        /// memory: no clipboard, no file.
        /// </summary>
        /// <param name="picture">The picture.</param>
        /// <param name="boxWidth">The box's width in pixels; a wider picture is shrunk to fit.</param>
        /// <returns>A small RTF document holding only the picture.</returns>
        /// <remarks>Called by: Render().</remarks>
        private static string PictureRtf(StitchedPicture picture, int boxWidth)
        {
            var scale = Math.Min(1.0, Math.Max(100, boxWidth - 30) / (double)picture.Width);
            var rtf = new StringBuilder(picture.Png.Length * 2 + 120);
            // \pngblip says the data is a PNG, written as hex digits. \picw and \pich are its size
            // in pixels, \picwgoal and \pichgoal the size to show it at in twips (1/1440 inch, so
            // 15 to a pixel at 96 dpi). "{{" in a format string is one "{".
            rtf.AppendFormat(CultureInfo.InvariantCulture, @"{{\rtf1{{\pict\pngblip\picw{0}\pich{1}\picwgoal{2}\pichgoal{3} ",
                picture.Width, picture.Height, (int)(picture.Width * scale * 15), (int)(picture.Height * scale * 15));
            foreach (var b in picture.Png) rtf.Append(b.ToString("x2", CultureInfo.InvariantCulture));
            return rtf.Append("}}").ToString();
        }
    }
}
