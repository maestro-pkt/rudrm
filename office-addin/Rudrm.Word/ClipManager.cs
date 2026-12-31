// plan.md §7 "Office protection plan", Word half. Owns every protected
// region in every open document:
//
//   storage   Each clip is a locked rich-text content control tagged
//             "rudrm:<licenseId>". Its key-free ClipPackage (license +
//             segment ciphertext) lives in a CustomXMLPart (ClipStore.cs).
//   render    Opening a clip asks rudrm-agent for a lease and the plaintext
//             paragraphs, writes them into the control, re-locks it, and
//             schedules renewal at 80% of the TTL.
//   number    The viewer's number frames a region of whole paragraphs on all four sides
//             (RegionXml); a short clip in a sentence has it after its text.
//   revert    On expiry, revocation or a failed renewal the control goes
//             back to the placeholder. Without the add-in the user only
//             ever sees placeholders, because that is all a saved file holds.
//   save      The add-in cancels Word's own save and saves itself: strip
//             every region to its placeholder, save (showing Save As if
//             Word would have), then put the plaintext back - all
//             synchronously, so no modal dialog in between can save
//             plaintext. See SaveStripped.
//   capture   WDA_EXCLUDEFROMCAPTURE on the document's windows while any
//             region shows plaintext (in-process; see CaptureExclusion).
//
//   settings  AutoRecover and drag and drop are off in all of Word while any
//             region shows plaintext, and AutoSave for that document. If one
//             can't be turned off, the region stays a placeholder (SettingHold).
//
// Known gap (not paper over): Word's undo stack
// is cleared after each render so Ctrl+Z can't fetch old placeholder or
// plaintext states back, which also drops the user's own undo history.
//
// Words used here: a "lease" is the server's short-lived permission to show a clip, taken by
// rudrm-agent and renewed while the clip shows. A "content control" is Word's named box around
// a piece of text. Word is driven through COM, so any call Word refuses throws a COMException,
// and all calls to Word are made on its UI thread.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Rudrm.Office;
using Word = Microsoft.Office.Interop.Word;

namespace Rudrm.WordAddIn
{
    /// <summary>
    /// Owns every protected region in every open Word document: storage in
    /// locked rich-text content controls, rendering from agent leases, renewal
    /// at 80% of the lease TTL, revert to placeholder, and strip-save-restore.
    /// </summary>
    /// <remarks>
    /// Each clip is a locked content control tagged <c>rudrm:&lt;licenseId&gt;</c>;
    /// its key-free ClipPackage lives in a CustomXMLPart (ClipStore). Without
    /// the add-in a saved file only ever shows placeholders, because that is
    /// all it holds. Save replaces Word's own: strip every region, save, then
    /// restore - all synchronously, so no modal dialog in between can save
    /// plaintext (see SaveStripped). Capture exclusion is in-process
    /// (CaptureExclusion). AutoRecover and drag and drop are off in all of Word
    /// while plaintext shows (SettingHold). Known gap: the undo
    /// stack is cleared after each render so Ctrl+Z can't fetch old states
    /// back, which also drops the user's own undo history.
    /// Called by: ThisAddIn (events), DrmRibbon, PendingClipsPane, TestAutomation, and
    /// Rudrm.Word.Live.
    /// </remarks>
    internal sealed class ClipManager : IDisposable
    {
        /// <summary>Content-control tag prefix; the rest of the tag is the license id.</summary>
        /// <remarks>Called by: this class, and Rudrm.Word.Live.</remarks>
        public const string TagPrefix = "rudrm:";
        /// <summary>What a region shows when its clip is not (or no longer) leased.</summary>
        public const string PlaceholderText = "[Protected content: requires RUDRM add-in]";
        /// <summary>
        /// Never renew more often than this, in milliseconds, whatever the agent answers.
        /// </summary>
        private const int MinRenewMs = 5000;
        /// <summary>How often to check Word's settings, in milliseconds.</summary>
        private const int SettingsMs = 5000;

        /// <summary>One clip of an open document, and what its regions show now.</summary>
        /// <remarks>Called by: ClipManager only.</remarks>
        private sealed class LiveClip
        {
            // The key-free package as stored in the document.
            public ClipPackage Package;
            /// <summary>The viewer's number, which goes around or after what the clip shows.</summary>
            public string ViewerNumber;
            // What each region (by control id) looked like when written, to notice a change.
            public readonly Dictionary<string, Region> Written = new Dictionary<string, Region>();
            public List<ClipBlock> Paragraphs; // null = showing the placeholder
            public bool HidePending; // the placeholder isn't written yet: Word refused, or it is being done
            /// <summary>True while plaintext is, or may still be, on the page.</summary>
            public bool Showing { get { return Paragraphs != null || HidePending || Writing; } }
            /// <summary>Its text is being written, so it counts as showing already.</summary>
            public bool Writing;
            // How long Word may be too busy to check this clip's frame. Its own limit, so that a
            // settings check that succeeds doesn't restart it.
            public readonly BusyLimit FrameBusy = new BusyLimit();
            // Fires when the lease is due for renewal; then why the clip isn't shown, for the pane.
            public Timer RenewTimer;
            public string LastError;
            public readonly OpenRetry Retry = new OpenRetry();
        }

        /// <summary>A region as last written: its box, what the box held, and how that looked.</summary>
        private sealed class Region
        {
            public Word.ContentControl Control;
            public Word.Range Range; // follows the content, also when the box is taken away
            public string Look;
            public DateTime NextLook;
        }

        /// <summary>An open document that holds clips, and those clips by license id.</summary>
        /// <remarks>Called by: ClipManager only.</remarks>
        private sealed class DocState
        {
            public Word.Document Doc;
            public readonly Dictionary<string, LiveClip> Clips = new Dictionary<string, LiveClip>();
            public readonly BusyLimit Busy = new BusyLimit();
            /// <summary>Clip content that landed outside its region and isn't deleted yet.</summary>
            public readonly List<Word.Range> Leftovers = new List<Word.Range>();
            /// <summary>Protected content was removed, and undo could still bring it back.</summary>
            public bool UndoPending;
        }

        // Word, the pipe client, and a hidden control that belongs to Word's UI thread.
        private readonly Word.Application _app;
        private readonly AgentClient _agent;
        private readonly Control _ui;
        // The open documents with clips, the two Word settings held off while a clip shows, and the
        // timer that checks them. _inOwnSave is true while SaveStripped() runs, so that the save
        // event it causes is let through.
        private readonly List<DocState> _docs = new List<DocState>();
        private readonly SettingHold[] _holds;
        private readonly Timer _settings;
        private bool _inOwnSave;

        /// <summary>Shows a message box, titled RUDRM. Replaced by the unit tests, which have nobody to
        /// answer one.</summary>
        internal static Func<string, MessageBoxButtons, MessageBoxIcon, DialogResult> ShowMessage =
            (text, buttons, icon) => MessageBox.Show(text, "RUDRM", buttons, icon);

        /// <summary>Raised whenever clip state changes, so the ribbon and panes can refresh.</summary>
        /// <remarks>Called by: Changed() raises it; ThisAddIn, PendingClipsPane listen.</remarks>
        public event Action StateChanged;

        /// <summary>Creates the manager and its UI-thread marshaller.</summary>
        /// <param name="app">The Word application (WINWORD.EXE).</param>
        /// <param name="agent">The named-pipe client to rudrm-agent.</param>
        /// <remarks>Called by: ThisAddIn_Startup(), and Rudrm.Word.Live.</remarks>
        public ClipManager(Word.Application app, AgentClient agent)
        {
            _app = app;
            _agent = agent;
            // A hidden control created on Word's UI thread: agent calls run on
            // the thread pool, and their results are marshalled back here.
            _ui = new Control();
            _ui.CreateControl();
            _holds = new[]
            {
                new SettingHold("Word AutoRecover", () => _app.Options.SaveInterval, v => _app.Options.SaveInterval = v),
                new SettingHold("Word drag and drop", () => _app.Options.AllowDragAndDrop ? 1 : 0, v => _app.Options.AllowDragAndDrop = v != 0),
            };
            _settings = new Timer { Interval = SettingsMs };
            _settings.Tick += (s, e) => AddInLog.Guard("settings", CheckSettings);
            _settings.Tick += (s, e) => AddInLog.Guard("retry", RetryOpen);
            _settings.Start();
        }

        /// <summary>What the person should know while Word's own settings are changed; null otherwise.</summary>
        /// <remarks>Called by: PendingClipsPane.RefreshInDoc(), SecureSettings(),
        /// ReleaseSettings(), and Rudrm.Word.Live.</remarks>
        public string Notice
        {
            get
            {
                return _holds.Any(h => h.Held)
                    ? "While protected content shows, AutoRecover and drag and drop are off in every Word document. Save your work."
                    : null;
            }
        }

        /// <summary>Everything that would copy plaintext to disk or let it be dragged out, off. Throws if something stays on.</summary>
        /// <param name="doc">The document that shows, or is about to show, plaintext.</param>
        /// <remarks>Called by: Render(), CheckSettings(), and SaveStripped().</remarks>
        private void SecureSettings(Word.Document doc)
        {
            var before = Notice;
            Exception failed = null;
            // Each on its own, so one that fails doesn't leave the others on.
            foreach (var step in _holds.Select(h => (Action)h.Hold).Concat(new Action[] { () => DisableAutoSave(doc) }))
            {
                // Keep the first error, but let a later one replace a "busy" error: busy may be
                // tolerated for a while (BusyLimit), so it must not cover up a real failure.
                try { step(); }
                catch (Exception e) { if (failed == null || BusyLimit.IsBusy(failed)) failed = e; }
            }
            // Throws the kept exception again with its original stack trace.
            if (failed != null) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(failed).Throw();
            if (before == null) _app.StatusBar = Notice;
        }

        // In the title of a region made inside a sentence and not yet written: if what it gets
        // doesn't fit a sentence, it moves to paragraphs of its own. The title is saved with the file.
        private const string NewTitle = "RUDRM (new): ", Title = "RUDRM: ";

        /// <summary>
        /// Every SettingsMs: turns the settings off again if they were turned on while plaintext shows
        /// (or hides it), and gives the person's values back when nothing shows any more - also those
        /// a crashed Word left behind.
        /// </summary>
        /// <remarks>Called by: the settings timer, every SettingsMs.</remarks>
        private void CheckSettings()
        {
            if (_inOwnSave) return;
            // Also where no clip shows any more.
            foreach (var st in _docs) ClearPendingUndo(st);
            var shown = _docs.Where(d => d.Clips.Values.Any(c => c.Showing)).ToList();
            foreach (var st in shown)
            {
                foreach (var kv in st.Clips.Where(c => c.Value.HidePending).ToList()) TryRevert(st, kv.Key, kv.Value.LastError);
                try
                {
                    SecureSettings(st.Doc);
                    st.Busy.Reset();
                }
                catch (Exception e) { if (!st.Busy.Tolerates(e)) HideAll(st, e.Message); }
                CheckRegions(st);
            }
            if (shown.Count == 0) ReleaseSettings();
        }

        /// <summary>
        /// Writes a shown region again if it was unlocked or anything about it changed, and deletes
        /// content whose region was taken away. A clip that can't be written is hidden.
        /// </summary>
        /// <remarks>Called by: CheckSettings().</remarks>
        private void CheckRegions(DocState st)
        {
            foreach (var kv in st.Clips.Where(c => c.Value.Paragraphs != null && !c.Value.HidePending && !c.Value.Writing).ToList())
            {
                try
                {
                    DropLost(st, kv.Key, kv.Value);
                    foreach (var cc in Controls(st.Doc, kv.Key).ToList())
                    {
                        Region written;
                        if (kv.Value.Written.TryGetValue(cc.ID, out written) && cc.LockContents && cc.LockContentControl)
                        {
                            if (DateTime.UtcNow < written.NextLook) continue;
                            var clock = System.Diagnostics.Stopwatch.StartNew();
                            var same = Look(cc) == written.Look;
                            // The markup carries the pictures, so a large clip is read less often.
                            written.NextLook = DateTime.UtcNow + TimeSpan.FromTicks(clock.Elapsed.Ticks * 20);
                            if (same) continue;
                        }
                        WriteBlocks(st, cc, kv.Value);
                        ClearUndo(st.Doc);
                    }
                    kv.Value.FrameBusy.Reset();
                }
                catch (COMException e) { if (!kv.Value.FrameBusy.Tolerates(e)) TryRevert(st, kv.Key, e.Message); }
                catch (InvalidOperationException e) { TryRevert(st, kv.Key, e.Message); }
            }
        }

        /// <summary>
        /// Deals with written regions that are no longer found by their tag. A renamed one gets its
        /// tag back. One whose box was taken away, content and all left behind, has that content
        /// deleted: nothing would lock it, strip it on save or hide it.
        /// </summary>
        /// <remarks>Called by: CheckRegions(), Revert() and StripAll().</remarks>
        private static void DropLost(DocState st, string licenseId, LiveClip clip)
        {
            var found = Controls(st.Doc, licenseId).Select(c => c.ID).ToList();
            foreach (var kv in clip.Written.Where(w => !found.Contains(w.Key)).ToList())
            {
                // Word takes a tag for a removed box without complaint, so look for it again.
                try { kv.Value.Control.Tag = TagPrefix + licenseId; }
                catch (COMException e) when (!BusyLimit.IsBusy(e)) { }
                if (Controls(st.Doc, licenseId).Any(c => c.ID == kv.Key)) continue;
                // Empty when the content went with the box.
                if (kv.Value.Range.End > kv.Value.Range.Start) st.Leftovers.Add(kv.Value.Range);
                clip.Written.Remove(kv.Key);
                // Even with nothing left to delete: the person may have just deleted it.
                st.UndoPending = true;
            }
            RemoveLeftovers(st);
        }

        /// <summary>A region's markup, and the number's look as Word resolves it (which covers
        /// styles, which the markup only names).</summary>
        /// <remarks>Called by: CheckRegions() and WriteBlocks().</remarks>
        private static string Look(Word.ContentControl cc)
        {
            var range = cc.Range;
            var text = range.Text ?? "";
            var sb = new System.Text.StringBuilder(text);
            Action<Word.Range> add = r =>
            {
                var f = r.Font;
                sb.Append('|').Append((int)f.Color).Append(',').Append(f.Size).Append(',').Append(f.Hidden).Append(',').Append(f.Scaling);
            };
            if (cc.Level != Word.WdContentControlLevel.wdContentControlLevelParagraph)
            {
                var mark = range.Duplicate;
                mark.Start = Math.Max(range.Start, range.End - "[Shown to 0000000]".Length);
                add(mark);
            }
            else if (range.Tables.Count > 0)
            {
                // The frame: its top and bottom rows, and the side cells between them.
                var frame = range.Tables[1];
                var rows = frame.Rows.Count;
                for (var r = 1; r <= rows; r++)
                {
                    add(frame.Cell(r, 1).Range);
                    if (r > 1 && r < rows) add(frame.Cell(r, 3).Range);
                }
            }
            return sb.Append('|').Append(Markup(range.WordOpenXML)).ToString();
        }

        /// <summary>The body of a range's markup, without what Word changes by itself.</summary>
        /// <remarks>Called by: Look().</remarks>
        private static string Markup(string package)
        {
            var from = package.IndexOf("<w:body>", StringComparison.Ordinal);
            var to = package.IndexOf("</w:body>", StringComparison.Ordinal);
            if (from >= 0 && to > from) package = package.Substring(from, to - from);
            return Volatile.Replace(package, "");
        }

        // Revision ids, spelling marks, page breaks as last laid out, and bookmarks.
        private static readonly System.Text.RegularExpressions.Regex Volatile = new System.Text.RegularExpressions.Regex(
            "\\s(w:rsid\\w*|w14:paraId|w14:textId)=\"[^\"]*\"|<w:(proofErr|lastRenderedPageBreak|bookmarkStart|bookmarkEnd)\\b[^>]*/>");

        /// <summary>
        /// Gives the person's own setting values back, once no document shows a clip.
        /// </summary>
        /// <remarks>Called by: CheckSettings() and Dispose().</remarks>
        private void ReleaseSettings()
        {
            var held = Notice != null;
            // Another Word may be the one holding them; its values aren't ours to give back.
            if (!held && System.Diagnostics.Process.GetProcessesByName("WINWORD").Length > 1) return;
            foreach (var h in _holds)
            {
                try { h.Release(); }
                catch (COMException) { } // next tick, or the next start
            }
            if (held) Changed();
        }

        /// <summary>Hides every clip of a document that shows.</summary>
        /// <param name="st">The document.</param>
        /// <param name="reason">Why, for the placeholder's text.</param>
        /// <remarks>Called by: CheckSettings() and SaveStripped(), when the settings can't be kept
        /// off.</remarks>
        private void HideAll(DocState st, string reason)
        {
            foreach (var id in st.Clips.Where(c => c.Value.Showing).Select(c => c.Key).ToList()) TryRevert(st, id, reason);
        }

        /// <summary>Hides one clip; if Word refuses, CheckSettings tries again.</summary>
        /// <param name="st">The document.</param>
        /// <param name="licenseId">The clip.</param>
        /// <param name="reason">Why, for the placeholder's text.</param>
        /// <remarks>Called by: CheckSettings() and HideAll().</remarks>
        private void TryRevert(DocState st, string licenseId, string reason)
        {
            AddInLog.Guard("hide", () => Revert(st, licenseId, reason));
        }

        /// <summary>The agent client (used by the pane to refresh grants).</summary>
        /// <remarks>Called by: PendingClipsPane.RefreshPending().</remarks>
        public AgentClient Agent { get { return _agent; } }

        // ------------------------------------------------------------ queries

        /// <summary>True when any region in the document currently shows plaintext.</summary>
        /// <param name="doc">The document to check.</param>
        /// <returns>True if at least one clip is rendered (not a placeholder).</returns>
        /// <remarks>Called by: DrmRibbon.OnExport() and GetExportVisible(), OnBeforePrint(), the
        /// print handler in ThisAddIn, and Rudrm.Word.Live.</remarks>
        public bool HasVisiblePlaintext(Word.Document doc)
        {
            var st = Find(doc);
            return st != null && st.Clips.Values.Any(c => c.Showing);
        }

        /// <summary>True when the document holds any clip, shown or placeholder.</summary>
        /// <param name="doc">The document to check.</param>
        /// <remarks>Called by: OnBeforeSave(), OnBeforeClose(), and the save handler in
        /// ThisAddIn.</remarks>
        public bool HasClips(Word.Document doc)
        {
            var st = Find(doc);
            return st != null && st.Clips.Count > 0;
        }

        /// <summary>
        /// True when the selection touches a protected region (including the
        /// control's own start/end markers). Copy/Cut are blocked then, and
        /// allowed otherwise.
        /// </summary>
        /// <param name="sel">The current selection, or null.</param>
        /// <returns>True when Copy, Cut or the right-click menu must be blocked.</returns>
        /// <remarks>Called by: DrmRibbon.OnCopyCut(), the right-click handler in ThisAddIn,
        /// InsertAsync() and InsertCopy().</remarks>
        public bool SelectionTouchesProtected(Word.Selection sel)
        {
            if (sel == null) return false;
            Word.Document doc;
            try { doc = sel.Document; } catch (COMException) { return false; }
            var st = Find(doc);
            if (st == null || st.Clips.Count == 0) return false;
            int start = sel.Range.Start, end = sel.Range.End;
            foreach (Word.ContentControl cc in doc.ContentControls)
            {
                if (!IsOurs(cc)) continue;
                // Include the control's own start/end markers.
                int ccStart = cc.Range.Start - 1, ccEnd = cc.Range.End + 1;
                // Two ranges overlap when each starts before the other ends. The second test is for
                // a plain cursor (start equals end) on or inside the control's edges.
                if (start < ccEnd && ccStart < end) return true;
                if (start == end && start >= ccStart && start <= ccEnd) return true;
            }
            return false;
        }

        // --------------------------------------------------------- lifecycle

        /// <summary>Pick up clips stored in a document (on open / at startup).</summary>
        /// <param name="doc">The document that just opened.</param>
        /// <remarks>Every stored region is forced to its placeholder first - a
        /// saved file only ever holds placeholders, but make sure - then leased.
        /// Called by: ThisAddIn, for DocumentOpen, NewDocument and documents already open at
        /// startup; Rudrm.Word.Live.
        /// </remarks>
        public void Attach(Word.Document doc)
        {
            Dictionary<string, ClipPackage> stored;
            try { stored = ClipStore.Load(doc); }
            catch (COMException) { return; } // Protected View etc.
            if (stored.Count == 0) return;

            var st = GetOrAdd(doc);
            foreach (var kv in stored)
            {
                if (st.Clips.ContainsKey(kv.Key)) continue;
                st.Clips[kv.Key] = new LiveClip { Package = kv.Value };
                // A saved file only ever holds placeholders, but make sure.
                foreach (var cc in Controls(doc, kv.Key)) WriteRegion(doc, cc, Placeholder(kv.Value, null));
                OpenAsync(st, kv.Key);
            }
            Changed();
        }

        /// <summary>Forget a document's clips and close their leases in the agent.</summary>
        /// <param name="doc">The document being closed.</param>
        /// <remarks>Called by: OnBeforeClose() and Dispose().</remarks>
        public void Detach(Word.Document doc)
        {
            var st = Find(doc);
            if (st == null) return;
            foreach (var kv in st.Clips)
            {
                StopTimer(kv.Value);
                // Not awaited: Word shouldn't wait for the agent, and a lease that isn't closed
                // runs out.
                var licenseId = kv.Key;
                Task.Run(() => { try { _agent.Close(licenseId); } catch (AgentException) { } });
            }
            _docs.Remove(st);
            Changed();
        }

        /// <summary>Redeem a pending grant and insert it at the selection.</summary>
        /// <param name="grant">The viewer's pending grant to spend.</param>
        /// <returns>Completes once the placeholder region is inserted and opening.</returns>
        /// <exception cref="InvalidOperationException">The cursor is inside protected
        /// content.</exception>
        /// <remarks>Called by: PendingClipsPane.InsertSelected(), and
        /// TestAutomation.InsertGrant().</remarks>
        public Task InsertAsync(PendingGrant grant)
        {
            var doc = _app.ActiveDocument;
            var sel = _app.Selection;
            if (SelectionTouchesProtected(sel))
            {
                throw new InvalidOperationException("Put the cursor outside protected content first.");
            }
            // Remember the place now: the cursor may have moved when the agent answers. "Collapse"
            // shrinks the range to its end, so a selection isn't replaced.
            var anchor = sel.Range;
            anchor.Collapse(Word.WdCollapseDirection.wdCollapseEnd);

            return _agent.RunAsync(a => a.Redeem(grant.GrantId)).ContinueWith(t => OnUi(() =>
            {
                if (t.IsFaulted) throw Unwrap(t.Exception);
                var pkg = t.Result;
                ClipStore.Add(doc, pkg);
                var own = Segments(pkg) > 1;
                var cc = AddRegion(doc, anchor, pkg, own);
                WriteRegion(doc, cc, Placeholder(pkg, "opening..."));
                var st = GetOrAdd(doc);
                st.Clips[pkg.LicenseId] = new LiveClip { Package = pkg };
                OpenAsync(st, pkg.LicenseId);
                Changed();
            }));
        }

        /// <summary>
        /// Insert another copy of a clip that's already in this document, at the
        /// cursor. No new grant: the copy is a second region tagged with the same
        /// clip license, so it shows, renews, reverts and is stripped on save
        /// together with the first. Copies stay inside this document; another
        /// document needs its own grant from the viewer.
        /// </summary>
        /// <param name="licenseId">The clip to repeat.</param>
        /// <exception cref="InvalidOperationException">The clip isn't in this document, or the
        /// cursor is inside protected content.</exception>
        /// <remarks>Called by: PendingClipsPane.InsertSelected().</remarks>
        public void InsertCopy(string licenseId)
        {
            var doc = _app.ActiveDocument;
            var st = Find(doc);
            LiveClip clip;
            if (st == null || !st.Clips.TryGetValue(licenseId, out clip))
            {
                throw new InvalidOperationException("That clip isn't in this document.");
            }
            var sel = _app.Selection;
            if (SelectionTouchesProtected(sel))
            {
                throw new InvalidOperationException("Put the cursor outside protected content first.");
            }
            var anchor = sel.Range;
            anchor.Collapse(Word.WdCollapseDirection.wdCollapseEnd);
            var cc = AddRegion(doc, anchor, clip.Package,
                clip.Paragraphs != null ? !RegionXml.IsShort(clip.Paragraphs) : Segments(clip.Package) > 1);
            WriteClip(st, cc, clip);
            ClearUndo(doc);
            UpdateCapture(st);
            Changed();
        }

        /// <summary>Re-run the lease (and so every server-side check) now.</summary>
        /// <param name="doc">The document whose clips to revalidate.</param>
        /// <remarks>Called by: DrmRibbon.OnRevalidate(), TestAutomation.Revalidate(), and
        /// Rudrm.Word.Live.</remarks>
        public void Revalidate(Word.Document doc)
        {
            var st = Find(doc);
            if (st == null) return;
            foreach (var id in st.Clips.Keys.ToList()) OpenAsync(st, id);
        }

        /// <summary>Tries every hidden clip again, in all open documents.</summary>
        /// <remarks>Called by: the pane's Refresh button, and Rudrm.Word.Live.</remarks>
        public void OpenHidden()
        {
            foreach (var st in _docs.ToList())
                foreach (var id in st.Clips.Where(c => c.Value.Paragraphs == null && !c.Value.Retry.Opening).Select(c => c.Key).ToList()) OpenAsync(st, id);
        }

        /// <summary>Tries the clips again that no agent answered for, once it runs.</summary>
        /// <remarks>Called by: the timer.</remarks>
        private void RetryOpen()
        {
            if (_inOwnSave) return;
            var due = _docs.SelectMany(st => st.Clips.Where(c => c.Value.Retry.Due(DateTime.UtcNow)).Select(c => new { st, c.Key })).ToList();
            if (due.Count == 0 || !_agent.IsRunning()) return;
            foreach (var d in due) OpenAsync(d.st, d.Key);
        }

        // ------------------------------------------------- lease + rendering

        /// <summary>
        /// Asks the agent for a lease and the plaintext, then shows the clip, or hides it when
        /// refused.
        /// </summary>
        /// <param name="st">The document.</param>
        /// <param name="licenseId">The clip.</param>
        /// <remarks>Called by: Attach(), InsertAsync(), Revalidate(), and the clip's renewal
        /// timer.</remarks>
        private void OpenAsync(DocState st, string licenseId)
        {
            LiveClip clip;
            if (!st.Clips.TryGetValue(licenseId, out clip)) return;
            StopTimer(clip);
            var pkg = clip.Package;
            clip.Retry.Started();
            _agent.RunAsync(a => a.Open(pkg, true)).ContinueWith(t => OnUi(() =>
            {
                if (!_docs.Contains(st) || !st.Clips.ContainsKey(licenseId)) return; // closed meanwhile
                if (t.IsFaulted)
                {
                    var error = Unwrap(t.Exception);
                    clip.Retry.Failed(error, DateTime.UtcNow);
                    // The placeholder says so already: writing it again would only clear the undo list.
                    if (clip.Paragraphs == null && !clip.HidePending && clip.LastError == error.Message) return;
                    Revert(st, licenseId, error.Message);
                    return;
                }
                clip.Retry.Succeeded();
                Render(st, licenseId, t.Result);
            }));
        }

        /// <summary>
        /// Writes an opened clip into its regions and sets the timer for the next renewal.
        /// </summary>
        /// <param name="st">The document.</param>
        /// <param name="licenseId">The clip.</param>
        /// <param name="opened">What the agent returned.</param>
        /// <remarks>Called by: OpenAsync().</remarks>
        private void Render(DocState st, string licenseId, OpenedClip opened)
        {
            var clip = st.Clips[licenseId];
            if (opened.ViewerNumber == null)
            {
                Revert(st, licenseId, "the agent sent no viewer number");
                return;
            }
            // First make sure nothing would copy the text to disk; only then write it.
            try { SecureSettings(st.Doc); }
            catch (Exception e)
            {
                Revert(st, licenseId, e.Message);
                return;
            }
            // Text, block types and formatting all count: a renewal that only changes a mark re-renders.
            // Pictures count by their hash, so a renewal that returns the same ones doesn't re-insert them.
            var changed = clip.Paragraphs == null || clip.ViewerNumber != opened.ViewerNumber || RichLayout.Signature(clip.Paragraphs) != RichLayout.Signature(opened.WithPictures);
            clip.ViewerNumber = opened.ViewerNumber;
            if (changed)
            {
                // Out of screen captures before the first character is in the document.
                clip.Writing = true;
                UpdateCapture(st);
                try
                {
                    if (!RegionXml.IsShort(opened.WithPictures)) Reframe(st.Doc, licenseId, clip.Package);
                    foreach (var cc in Controls(st.Doc, licenseId).ToList())
                    {
                        WriteBlocks(st, cc, opened.WithPictures, clip);
                        if (IsNew(cc)) cc.Title = Title + clip.Package.Title;
                    }
                }
                catch (Exception e) // anything: what was written must not stay unprotected
                {
                    // Only count a clip as shown once its text and pictures are really in the document.
                    clip.Writing = false;
                    Revert(st, licenseId, "could not render: " + e.Message);
                    return;
                }
                clip.Writing = false;
                clip.Paragraphs = opened.WithPictures;
                ClearUndo(st.Doc);
            }
            clip.Paragraphs = opened.WithPictures;
            clip.HidePending = false;
            clip.LastError = null;
            UpdateCapture(st);

            clip.RenewTimer = new Timer { Interval = (int)Math.Max(MinRenewMs, Math.Min(int.MaxValue, opened.RenewAfterMs)) };
            clip.RenewTimer.Tick += (s, e) => OpenAsync(st, licenseId);
            clip.RenewTimer.Start();
            Changed();
        }

        /// <summary>plan.md §7: "On expiry, revocation or a failed renewal, it
        /// reverts regions to the placeholder."</summary>
        /// <param name="st">The document.</param>
        /// <param name="licenseId">The clip.</param>
        /// <param name="reason">Why, for the placeholder's text and the pane.</param>
        /// <remarks>Called by: OpenAsync(), Render(), and TryRevert().</remarks>
        private void Revert(DocState st, string licenseId, string reason)
        {
            var clip = st.Clips[licenseId];
            StopTimer(clip);
            clip.Paragraphs = null;
            clip.LastError = reason;
            // If Word refuses the writing below, HidePending stays true and CheckSettings() tries
            // again.
            clip.HidePending = true;
            UpdateCapture(st);
            DropLost(st, licenseId, clip);
            foreach (var cc in Controls(st.Doc, licenseId)) WriteRegion(st.Doc, cc, Placeholder(clip.Package, reason));
            clip.Written.Clear();
            clip.HidePending = false;
            ClearUndo(st.Doc);
            UpdateCapture(st);
            Changed();
        }

        // -------------------------------------------------------------- save

        /// <summary>DocumentBeforeSave: never let Word save plaintext.</summary>
        /// <param name="doc">The document being saved.</param>
        /// <param name="saveAsUi">Whether Word would have shown Save As.</param>
        /// <param name="cancel">Set true to cancel Word's save; ours runs right after.</param>
        /// <remarks>Called by: the DocumentBeforeSave handler in ThisAddIn.</remarks>
        public void OnBeforeSave(Word.Document doc, ref bool saveAsUi, ref bool cancel)
        {
            if (_inOwnSave || !HasClips(doc)) return;
            cancel = true;
            var showDialog = saveAsUi;
            // Saving from inside the event handler re-enters Word's save; do it
            // right after instead.
            _ui.BeginInvoke(new Action(() => SaveStripped(doc, showDialog)));
        }

        /// <summary>Strip, save (Save or the Save As dialog), restore - synchronously.</summary>
        /// <param name="doc">The document to save.</param>
        /// <param name="showDialog">Show the Save As dialog (as Word would have).</param>
        /// <remarks>Called by: OnBeforeSave() and OnBeforeClose().</remarks>
        public void SaveStripped(Word.Document doc, bool showDialog)
        {
            SaveStripped(doc, showDialog, null);
        }

        /// <summary>
        /// Strip, save, restore - synchronously. <paramref name="path"/> saves to that
        /// file (SaveAs2) instead of Save / the Save As dialog. Other code calling
        /// Document.SaveAs2 directly gets canceled by OnBeforeSave and its target path
        /// is lost (the event doesn't carry it) - that fails safe, nothing is written,
        /// but such callers need to come through here instead.
        /// </summary>
        /// <remarks>
        /// Synchronous on purpose: a posted restore could run inside a modal
        /// Save As / compatibility dialog before the save, leaving plaintext in
        /// the strip window. All three steps happen in this one call.
        /// Called by: the overload above, and TestAutomation.SaveAs().
        /// </remarks>
        /// <param name="doc">The document to save.</param>
        /// <param name="showDialog">Show the Save As dialog (ignored when <paramref name="path"/> is set).</param>
        /// <param name="path">Save to this file, or null for Save / dialog.</param>
        public void SaveStripped(Word.Document doc, bool showDialog, string path)
        {
            var st = Find(doc);
            if (st == null) return;
            var screen = _app.ScreenUpdating;
            // Stops Word from repainting, so the placeholders don't flash by.
            _app.ScreenUpdating = false;
            _inOwnSave = true;
            var savedNow = false;
            try
            {
                StripAll(st);
                if (path != null)
                {
                    doc.SaveAs2(path);
                }
                else if (showDialog)
                {
                    _app.Dialogs[Word.WdWordDialog.wdDialogFileSaveAs].Show();
                }
                else
                {
                    doc.Save();
                }
                savedNow = doc.Saved;
            }
            catch (COMException)
            {
                // User canceled the dialog, or the save failed - restore below either way.
            }
            finally
            {
                _inOwnSave = false;
                // Saving to OneDrive or SharePoint turns AutoSave on.
                try { SecureSettings(doc); }
                catch (Exception e) { HideAll(st, e.Message); }
                RestoreAll(st);
                if (savedNow) doc.Saved = true; // restoring isn't an edit
                _app.ScreenUpdating = screen;
            }
        }

        /// <summary>DocumentBeforeClose: Word's own "save changes?" prompt would
        /// route through BeforeSave after the close was already committed, so
        /// ask here instead and save the stripped way.</summary>
        /// <param name="doc">The document being closed.</param>
        /// <param name="cancel">Set true to keep the document open.</param>
        /// <remarks>Called by: the DocumentBeforeClose handler in ThisAddIn.</remarks>
        public void OnBeforeClose(Word.Document doc, ref bool cancel)
        {
            if (!HasClips(doc))
            {
                Detach(doc);
                return;
            }
            if (!doc.Saved)
            {
                var answer = ShowMessage(
                    "Save changes to \"" + doc.Name + "\"?\n\nProtected content is saved as placeholders only.",
                    MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question);
                if (answer == DialogResult.Cancel)
                {
                    cancel = true;
                    return;
                }
                if (answer == DialogResult.Yes)
                {
                    SaveStripped(doc, string.IsNullOrEmpty(doc.Path));
                    if (!doc.Saved)
                    {
                        cancel = true; // Save As was canceled
                        return;
                    }
                }
            }
            // Take the plaintext out before Word closes, and mark the document saved so that Word
            // doesn't ask again.
            var st = Find(doc);
            if (st != null) StripAll(st);
            doc.Saved = true;
            Detach(doc);
        }

        /// <summary>DocumentBeforePrint: printing anything showing plaintext is blocked.</summary>
        /// <param name="doc">The document being printed.</param>
        /// <param name="cancel">Set true to cancel the print.</param>
        /// <remarks>Called by: the DocumentBeforePrint handler in ThisAddIn.</remarks>
        public void OnBeforePrint(Word.Document doc, ref bool cancel)
        {
            if (HasVisiblePlaintext(doc))
            {
                cancel = true;
                Blocked("Printing");
            }
        }

        /// <summary>Tell the user an operation is blocked while plaintext shows.</summary>
        /// <param name="what">The blocked operation's name.</param>
        /// <remarks>Called by: OnBeforePrint(), and DrmRibbon.OnCopyCut() and OnExport().</remarks>
        public static void Blocked(string what)
        {
            ShowMessage(what + " is blocked while this document shows RUDRM protected content.",
            MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }

        /// <summary>
        /// Writes the placeholder into every region, without forgetting what the clips hold.
        /// </summary>
        /// <param name="st">The document.</param>
        /// <remarks>Called by: SaveStripped() and OnBeforeClose().</remarks>
        private void StripAll(DocState st)
        {
            RemoveLeftovers(st);
            foreach (var kv in st.Clips)
            {
                DropLost(st, kv.Key, kv.Value);
                foreach (var cc in Controls(st.Doc, kv.Key)) WriteRegion(st.Doc, cc, Placeholder(kv.Value.Package, null));
            }
        }

        /// <summary>Writes back what each clip should show, after a save.</summary>
        /// <param name="st">The document.</param>
        /// <remarks>Called by: SaveStripped().</remarks>
        private void RestoreAll(DocState st)
        {
            foreach (var kv in st.Clips)
            {
                foreach (var cc in Controls(st.Doc, kv.Key)) WriteClip(st, cc, kv.Value);
            }
            ClearUndo(st.Doc);
        }

        // ----------------------------------------------------------- helpers

        /// <summary>One pane line per clip in the document (title, copies, shown/placeholder).</summary>
        /// <param name="doc">The document to describe.</param>
        /// <returns>One entry per clip license; empty when the document has none.</returns>
        /// <remarks>Called by: PendingClipsPane.InFile() and RefreshInDoc(), and
        /// TestAutomation.Status().</remarks>
        public IEnumerable<InDocClip> Describe(Word.Document doc)
        {
            var st = Find(doc);
            // "yield return" hands out one entry at a time as the caller asks; "yield break" ends
            // the list.
            if (st == null) yield break;
            foreach (var kv in st.Clips)
            {
                var c = kv.Value;
                var copies = Controls(doc, kv.Key).Count();
                yield return new InDocClip(kv.Key, ClipPreview.Line(c.Package.Title, copies, c.Paragraphs, c.ViewerNumber, c.LastError));
            }
        }

        /// <summary>Scroll to a clip's region and select it (the pane's list of protected regions).</summary>
        /// <param name="doc">The document.</param>
        /// <param name="licenseId">The clip to go to.</param>
        /// <exception cref="InvalidOperationException">The document has no region for that
        /// clip.</exception>
        /// <remarks>Called by: PendingClipsPane.RevealSelected(), and
        /// TestAutomation.RevealClip().</remarks>
        public void Reveal(Word.Document doc, string licenseId)
        {
            var cc = Controls(doc, licenseId).FirstOrDefault();
            if (cc == null) throw new InvalidOperationException("That clip isn't in this document.");
            cc.Range.Select();
        }

        /// <summary>The text shown in place of a clip.</summary>
        /// <param name="pkg">The clip's package, for its title.</param>
        /// <param name="reason">Why it isn't shown, or null to leave that out.</param>
        /// <returns>The text.</returns>
        /// <remarks>Called by: every method that writes a placeholder.</remarks>
        private static string Placeholder(ClipPackage pkg, string reason)
        {
            var s = PlaceholderText + " " + pkg.Title;
            return reason == null ? s : s + " - " + reason;
        }

        /// <summary>
        /// The clip's blocks, or its placeholder while it isn't shown. Blocks are joined
        /// with manual line breaks (\v), not paragraph marks: the control is created inline
        /// at the cursor, and Word refuses a paragraph mark inside an inline rich-text
        /// control ("One of the values passed to this method or property is incorrect" -
        /// found in the first real run in Word). So headings and lists are formatting and
        /// a text prefix (RichLayout), not paragraph styles.
        /// </summary>
        /// <param name="doc">The document.</param>
        /// <param name="cc">The region.</param>
        /// <param name="clip">The clip it belongs to.</param>
        /// <remarks>Called by: InsertCopy() and RestoreAll().</remarks>
        private void WriteClip(DocState st, Word.ContentControl cc, LiveClip clip)
        {
            if (clip.Paragraphs == null)
            {
                WriteRegion(st.Doc, cc, Placeholder(clip.Package, clip.LastError), null);
                return;
            }
            WriteBlocks(st, cc, clip);
        }

        /// <summary>
        /// Writes a clip's content. A region of whole paragraphs gets the item's own layout; one
        /// inside a sentence (a snippet, or any clip inserted before 2026-12-28) is one run of text.
        /// </summary>
        /// <param name="doc">The document.</param>
        /// <param name="cc">The region.</param>
        /// <param name="blocks">The clip's blocks and pictures.</param>
        /// <remarks>Called by: WriteClip() and CheckRegions().</remarks>
        private void WriteBlocks(DocState st, Word.ContentControl cc, LiveClip clip)
        {
            WriteBlocks(st, cc, clip.Paragraphs, clip);
        }

        /// <summary>The same with blocks not yet the clip's, and notes how the region looks.</summary>
        /// <remarks>Called by: Render() and the overload above.</remarks>
        private void WriteBlocks(DocState st, Word.ContentControl cc, IList<ClipBlock> blocks, LiveClip clip)
        {
            KeepInside(st, cc, () => WriteBlocks(st.Doc, cc, blocks, clip.ViewerNumber));
            clip.Written[cc.ID] = new Region { Control = cc, Range = cc.Range.Duplicate, Look = Look(cc) };
        }

        /// <summary>
        /// Writes to a region and makes sure that nothing landed outside it, where it would be
        /// neither locked nor taken out before a save. If something did, or the write failed halfway
        /// and the region is gone, what was written is deleted.
        /// </summary>
        /// <param name="st">The document.</param>
        /// <param name="cc">The region.</param>
        /// <param name="write">Writes the content.</param>
        /// <exception cref="InvalidOperationException">Content landed outside the region.</exception>
        /// <remarks>Called by: WriteBlocks(), and Rudrm.Word.Live.</remarks>
        private void KeepInside(DocState st, Word.ContentControl cc, Action write)
        {
            // Everything written lies between these: so far from the start, and so far from the end.
            // The region's own start and end marks are one character each, just outside its Range.
            var story = cc.Range;
            story.WholeStory();
            var start = cc.Range.Start - 1;
            var after = story.End - (cc.Range.End + 1);
            var tag = cc.Tag;
            Exception failed = null;
            try { write(); }
            catch (Exception e) { failed = e; }

            story.WholeStory();
            var written = story.Duplicate;
            written.SetRange(start, Math.Max(start, story.End - after));
            var inside = false;
            try { inside = cc.Tag == tag && cc.Range.Start - 1 <= written.Start && cc.Range.End + 1 >= written.End; }
            catch (COMException) { } // the region is gone
            if (!inside)
            {
                st.Leftovers.Add(written);
                RemoveLeftovers(st);
                throw new InvalidOperationException("the content didn't stay in its region", failed);
            }
            if (failed != null) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(failed).Throw();
        }

        /// <summary>For Rudrm.Word.Live: KeepInside() on the first region of a clip.</summary>
        internal void KeepInside(Word.Document doc, string licenseId, Action write)
        {
            KeepInside(Find(doc), Controls(doc, licenseId).First(), write);
        }

        /// <summary>
        /// Deletes clip content outside a region. If Word refuses, this throws: the caller's clip
        /// then still counts as showing, so saving and capture stay blocked, and it is tried again.
        /// </summary>
        /// <param name="st">The document.</param>
        /// <remarks>Called by: KeepInside(), Revert() and StripAll().</remarks>
        private static void RemoveLeftovers(DocState st)
        {
            if (st.Leftovers.Count > 0) st.UndoPending = true;
            try { DeleteLeftovers(st); }
            finally { ClearPendingUndo(st); } // also after a deletion that failed partway
        }

        /// <summary>Called by: RemoveLeftovers().</summary>
        private static void DeleteLeftovers(DocState st)
        {
            foreach (var r in st.Leftovers.ToList())
            {
                var regions = r.ContentControls.Cast<Word.ContentControl>().Where(IsOurs).ToList();
                foreach (var cc in regions) { cc.LockContents = false; cc.LockContentControl = false; }
                DeleteTables(r, r.Tables);
                foreach (var cc in regions) cc.Delete(true);
                if (r.End > r.Start) r.Delete();
                if (r.Tables.Cast<Word.Table>().Any(t => t.Range.InRange(r)) || r.InlineShapes.Count > 0 || (r.Text ?? "").Trim('\r', '\a', ' ').Length > 0)
                    throw new InvalidOperationException("Word didn't delete protected content outside its region");
                st.Leftovers.Remove(r);
            }
        }

        /// <summary>
        /// Deletes the tables that are wholly in a range. One that only contains the range is the
        /// person's own, with the clip in a cell: that is only searched.
        /// </summary>
        /// <param name="within">The range.</param>
        /// <param name="tables">The tables to look at.</param>
        /// <remarks>Called by: WriteRegion() and RemoveLeftovers().</remarks>
        private static void DeleteTables(Word.Range within, Word.Tables tables)
        {
            for (var i = tables.Count; i >= 1; i--)
            {
                var table = tables[i];
                var all = table.Range;
                if (all.End <= within.Start || all.Start >= within.End) continue;
                // A table that opens a region starts on the region's own start mark, one before its range.
                if (all.Start >= within.Start - 1 && all.End <= within.End) { table.Delete(); continue; }
                foreach (Word.Cell cell in all.Cells)
                    if (cell.Range.Start <= within.Start && cell.Range.End >= within.End) DeleteTables(within, cell.Tables);
            }
        }

        /// <summary>Lays the blocks out in the region. Called by: WriteBlocks() above.</summary>
        private static void WriteBlocks(Word.Document doc, Word.ContentControl cc, IList<ClipBlock> blocks, string number)
        {
            if (cc.Level != Word.WdContentControlLevel.wdContentControlLevelParagraph)
            {
                // Nothing can frame it in a sentence. Render() moves such regions out first, so this
                // is one the add-in didn't make.
                if (!RegionXml.IsShort(blocks))
                {
                    WriteRegion(doc, cc, PlaceholderText + " - insert it again from the RUDRM pane");
                    return;
                }
                var layout = RichLayout.Build(blocks, "\v", "\v");
                WriteRegion(doc, cc, layout.Text + " [Shown to " + number + "]", layout.Runs, layout.Pictures);
                return;
            }
            var wasSaved = doc.Saved;
            // Clears the old content; its font is then that of the text around it.
            WriteRegion(doc, cc, " ");
            cc.LockContents = false;
            try
            {
                var page = cc.Range.Sections[1].PageSetup;
                var width = page.TextColumns.Count > 1 ? page.TextColumns[1].Width : page.PageWidth - page.LeftMargin - page.RightMargin;
                if ((bool)cc.Range.Information[Word.WdInformation.wdWithInTable]) width = cc.Range.Cells[1].Width - 11;
                var font = cc.Range.Font;
                cc.Range.InsertXML(RegionXml.Build(blocks, new RegionStyle
                {
                    Font = string.IsNullOrEmpty(font.Name) ? "Calibri" : font.Name,
                    Size = font.Size > 0 && font.Size < 1000 ? font.Size : 11,
                    Width = Math.Max(72, width),
                    Number = number,
                }));
                foreach (Word.InlineShape shape in cc.Range.InlineShapes)
                {
                    if (shape.Type != Word.WdInlineShapeType.wdInlineShapePicture)
                        throw new InvalidOperationException("picture was not embedded");
                }
            }
            finally
            {
                cc.LockContents = true;
                cc.LockContentControl = true;
                doc.Saved = wasSaved;
            }
        }

        /// <summary>Whether a region was made in a sentence and not yet written. Word answers null
        /// for a control that has no title.</summary>
        /// <remarks>Called by: Render().</remarks>
        private static bool IsNew(Word.ContentControl cc)
        {
            return (cc.Title ?? "").StartsWith(NewTitle, StringComparison.Ordinal);
        }

        /// <summary>How many segments a clip has. Called by: InsertAsync(), InsertCopy().</summary>
        private static int Segments(ClipPackage pkg)
        {
            object segments;
            var list = pkg.Raw.TryGetValue("segments", out segments) ? segments as System.Collections.ICollection : null;
            return list == null ? 1 : list.Count;
        }

        /// <summary>
        /// Moves a long clip's in-sentence regions out of their sentences into paragraphs of their own,
        /// also ones an older add-in saved there. Called by: Render().
        /// </summary>
        private void Reframe(Word.Document doc, string licenseId, ClipPackage pkg)
        {
            foreach (var cc in Controls(doc, licenseId).ToList())
            {
                if (cc.Level == Word.WdContentControlLevel.wdContentControlLevelParagraph) continue;
                cc.LockContentControl = false;
                cc.LockContents = false;
                var at = cc.Range.Duplicate;
                cc.Delete(true);
                at.Collapse(Word.WdCollapseDirection.wdCollapseStart);
                WriteRegion(doc, AddRegion(doc, at, pkg, true), Placeholder(pkg, "opening..."));
            }
        }

        /// <summary>
        /// Makes the region for a clip at the cursor: in the sentence, or in paragraphs of its
        /// own, which can hold the frame, columns and tables.
        /// </summary>
        /// <param name="doc">The document.</param>
        /// <param name="at">Where to put it, collapsed.</param>
        /// <param name="pkg">The clip.</param>
        /// <param name="ownParagraph">Whether it gets paragraphs of its own.</param>
        /// <returns>The new, still empty region.</returns>
        /// <remarks>Called by: InsertAsync(), InsertCopy() and Reframe().</remarks>
        private static Word.ContentControl AddRegion(Word.Document doc, Word.Range at, ClipPackage pkg, bool ownParagraph)
        {
            if (ownParagraph)
            {
                var para = at.Paragraphs[1].Range;
                if (para.Text.Length > 1)
                {
                    // Split at the cursor: what is before it, an empty paragraph, what is after it.
                    if (at.Start > para.Start) { at.InsertParagraphAfter(); at.Collapse(Word.WdCollapseDirection.wdCollapseEnd); }
                    at.InsertParagraphBefore();
                    para = at.Paragraphs[1].Range;
                }
                // Leave somewhere to type below it.
                if (para.Paragraphs[1].Next() == null) para.InsertParagraphAfter();
                para = para.Paragraphs[1].Range;
                para.ListFormat.RemoveNumbers();
                at = para;
            }
            var cc = doc.ContentControls.Add(Word.WdContentControlType.wdContentControlRichText, at);
            cc.Tag = TagPrefix + pkg.LicenseId;
            cc.Title = (ownParagraph ? Title : NewTitle) + pkg.Title;
            return cc;
        }

        /// <summary>
        /// Replaces one region's content: unlock, write, format, insert pictures, lock again.
        /// </summary>
        /// <param name="doc">The document.</param>
        /// <param name="cc">The region.</param>
        /// <param name="text">The new text.</param>
        /// <param name="runs">Character formatting for it, or null for none.</param>
        /// <param name="pictures">Pictures and their places in the text, or null for none.</param>
        /// <exception cref="InvalidOperationException">A picture ended up as a link instead of
        /// embedded.</exception>
        /// <remarks>Called by: Attach(), InsertAsync(), Render(), Revert(), StripAll(), and
        /// WriteClip().</remarks>
        private static void WriteRegion(Word.Document doc, Word.ContentControl cc, string text, IList<FormatRun> runs = null, IList<PicturePlacement> pictures = null)
        {
            var wasSaved = doc.Saved;
            cc.LockContents = false;
            try
            {
                // Tables first: Word won't replace them with text.
                DeleteTables(cc.Range, cc.Range.Tables);
                cc.Range.Text = text;
                if (cc.Level == Word.WdContentControlLevel.wdContentControlLevelParagraph) cc.Range.ParagraphFormat.Reset();
                // Start from the surrounding text's look, then format by character. Direct
                // formatting only: nothing is pasted, nothing is linked.
                cc.Range.Font.Reset();
                // Font.Reset leaves highlighting and shading, which could cover the viewer's number.
                cc.Range.HighlightColorIndex = Word.WdColorIndex.wdNoHighlight;
                cc.Range.Font.Shading.BackgroundPatternColor = Word.WdColor.wdColorAutomatic;
                if (runs != null && runs.Count > 0)
                {
                    var origin = cc.Range.Start;
                    var baseSize = cc.Range.Font.Size;
                    foreach (var r in runs)
                    {
                        var f = doc.Range(origin + r.Start, origin + r.Start + r.Length).Font;
                        if (r.Bold) f.Bold = 1;
                        if (r.Italic) f.Italic = 1;
                        if (r.Underline) f.Underline = Word.WdUnderline.wdUnderlineSingle;
                        if (r.Strike) f.StrikeThrough = 1;
                        if (r.Mono) f.Name = "Consolas";
                        if (r.SizeFactor > 0 && baseSize > 0) f.Size = baseSize * r.SizeFactor;
                        if (r.Font != null) f.Name = r.Font;
                        if (r.Subscript) f.Subscript = 1;
                        if (r.Superscript) f.Superscript = 1;
                        if (r.Color != null) f.Color = (Word.WdColor)RichLayout.OfficeColor(r.Color);
                        if (r.Highlight != null) f.Shading.BackgroundPatternColor = (Word.WdColor)RichLayout.OfficeColor(r.Highlight);
                    }
                }
                // Pictures last, last offset first so earlier offsets stay valid (a picture
                // replaces its one marker character with one inline shape). The PNG goes in
                // as a Flat OPC package: embedded in the document, no file, no link.
                if (pictures != null)
                {
                    var origin = cc.Range.Start;
                    for (var i = pictures.Count - 1; i >= 0; i--)
                    {
                        var at = origin + pictures[i].Offset;
                        doc.Range(at, at + 1).InsertXML(FlatOpc.InlinePicture(pictures[i].Picture, "RUDRM protected picture"));
                    }
                    foreach (Word.InlineShape shape in cc.Range.InlineShapes)
                    {
                        // A linked picture would load from outside the document.
                        if (shape.Type != Word.WdInlineShapeType.wdInlineShapePicture)
                            throw new InvalidOperationException("picture was not embedded");
                    }
                }
            }
            finally
            {
                cc.LockContents = true;
                cc.LockContentControl = true;
                doc.Saved = wasSaved; // rendering/reverting isn't a user edit
            }
        }

        /// <summary>
        /// Empties Word's undo list, so Ctrl+Z can't bring plaintext back. Word may refuse; then
        /// nothing happens.
        /// </summary>
        /// <param name="doc">The document.</param>
        /// <remarks>Called by: InsertCopy(), Render(), Revert(), and RestoreAll().</remarks>
        private static void ClearUndo(Word.Document doc)
        {
            try { doc.UndoClear(); } catch (COMException) { }
        }

        /// <summary>Clears the undo list after protected content was removed.</summary>
        /// <remarks>Called by: CheckSettings() and RemoveLeftovers().</remarks>
        private static void ClearPendingUndo(DocState st)
        {
            if (!st.UndoPending) return;
            // If Word refuses, the next check tries again.
            try { st.Doc.UndoClear(); st.UndoPending = false; } catch (COMException) { }
        }

        /// <summary>True when a content control is one of our regions.</summary>
        /// <param name="cc">Any content control.</param>
        /// <remarks>Called by: SelectionTouchesProtected().</remarks>
        private static bool IsOurs(Word.ContentControl cc)
        {
            return cc.Tag != null && cc.Tag.StartsWith(TagPrefix, StringComparison.Ordinal);
        }

        /// <summary>Every region of a clip in a document: one, plus one for each copy.</summary>
        /// <param name="doc">The document.</param>
        /// <param name="licenseId">The clip.</param>
        /// <remarks>Called by: every method that writes, counts or finds a clip's
        /// regions.</remarks>
        private static IEnumerable<Word.ContentControl> Controls(Word.Document doc, string licenseId)
        {
            foreach (Word.ContentControl cc in doc.SelectContentControlsByTag(TagPrefix + licenseId)) yield return cc;
        }

        /// <summary>
        /// Excludes the document's windows from screen capture while it shows plaintext, and allows
        /// it again when it doesn't.
        /// </summary>
        /// <param name="st">The document.</param>
        /// <remarks>Called by: InsertCopy(), Render(), and Revert().</remarks>
        private void UpdateCapture(DocState st)
        {
            var protect = st.Clips.Values.Any(c => c.Showing);
            foreach (Word.Window w in st.Doc.Windows)
            {
                try
                {
                    var hwnd = new IntPtr(w.Hwnd);
                    if (protect) CaptureExclusion.Protect(hwnd); else CaptureExclusion.Unprotect(hwnd);
                }
                catch (Exception e) when (e is COMException || e is System.ComponentModel.Win32Exception)
                {
                    // Recorded on the clip; content stays visible. (Describe() only shows LastError for
                    // a clip that is hidden.)
                    foreach (var c in st.Clips.Values) c.LastError = "capture exclusion failed: " + e.Message;
                }
            }
        }

        /// <summary>
        /// Turns off AutoSave, which would upload the open document every few seconds.
        /// </summary>
        /// <param name="doc">The document.</param>
        /// <exception cref="InvalidOperationException">AutoSave stays on.</exception>
        /// <remarks>Called by: SecureSettings().</remarks>
        private static void DisableAutoSave(Word.Document doc)
        {
            // AutoSaveOn is newer than the Office 15 PIA (the .NET description of Office's objects this
            // is compiled against), so late-bound: "dynamic" looks the name up at run time. An Office
            // without it has no AutoSave.
            dynamic d = doc;
            try { if (!(bool)d.AutoSaveOn) return; }
            catch (Microsoft.CSharp.RuntimeBinder.RuntimeBinderException) { return; }
            d.AutoSaveOn = false;
            if ((bool)d.AutoSaveOn) throw new InvalidOperationException("AutoSave can't be turned off for this document");
        }

        /// <summary>Stops and discards a clip's renewal timer, if it has one.</summary>
        /// <param name="clip">The clip.</param>
        /// <remarks>Called by: Detach(), OpenAsync(), and Revert().</remarks>
        private static void StopTimer(LiveClip clip)
        {
            if (clip.RenewTimer == null) return;
            clip.RenewTimer.Stop();
            clip.RenewTimer.Dispose();
            clip.RenewTimer = null;
        }

        /// <summary>What we know about an open document.</summary>
        /// <param name="doc">The document, in any wrapper.</param>
        /// <returns>Its state, or null when it holds no clips.</returns>
        /// <remarks>Called by: most methods here.</remarks>
        private DocState Find(Word.Document doc)
        {
            return _docs.FirstOrDefault(d => SameComObject(d.Doc, doc));
        }

        /// <summary>
        /// COM identity, not .NET reference identity: the Document handed to an
        /// event (DocumentOpen, BeforeSave, ...) can be a different runtime wrapper
        /// from Application.ActiveDocument for the same document - found in the
        /// first real run, where a reopened document's clips were invisible to
        /// Status(). COM guarantees one IUnknown pointer per object.
        /// </summary>
        /// <param name="a">First COM object.</param>
        /// <param name="b">Second COM object.</param>
        /// <returns>True when both wrap the same COM object.</returns>
        /// <remarks>Called by: Find(), and ThisAddIn.ShowPendingPane().</remarks>
        public static bool SameComObject(object a, object b)
        {
            if (ReferenceEquals(a, b)) return true;
            if (a == null || b == null) return false;
            // Each GetIUnknownForObject adds a reference to the object, so each needs a Release.
            var pa = Marshal.GetIUnknownForObject(a);
            var pb = Marshal.GetIUnknownForObject(b);
            try { return pa == pb; }
            finally
            {
                Marshal.Release(pa);
                Marshal.Release(pb);
            }
        }

        /// <summary>The document's state, made now if it has none.</summary>
        /// <param name="doc">The document.</param>
        /// <remarks>Called by: Attach() and InsertAsync().</remarks>
        private DocState GetOrAdd(Word.Document doc)
        {
            var st = Find(doc);
            if (st != null) return st;
            st = new DocState { Doc = doc };
            _docs.Add(st);
            return st;
        }

        /// <summary>
        /// Runs something on Word's UI thread, and shows and logs an error it throws.
        /// </summary>
        /// <param name="action">What to run.</param>
        /// <remarks>Called by: InsertAsync() and OpenAsync(), when the agent has
        /// answered.</remarks>
        private void OnUi(Action action)
        {
            _ui.BeginInvoke(new Action(() =>
            {
                try { action(); }
                catch (Exception e)
                {
                    AddInLog.Error("UI callback", e);
                    ShowMessage(e.Message, MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
            }));
        }

        /// <summary>
        /// The real error inside the AggregateException a failed Task wraps it in.
        /// </summary>
        /// <param name="e">The task's exception.</param>
        /// <remarks>Called by: InsertAsync() and OpenAsync().</remarks>
        private static Exception Unwrap(AggregateException e)
        {
            return e.Flatten().InnerExceptions.FirstOrDefault() ?? e;
        }

        /// <summary>Raises <see cref="StateChanged"/>.</summary>
        /// <remarks>Called by: every method that changes what is shown.</remarks>
        private void Changed()
        {
            var handler = StateChanged;
            if (handler != null) handler();
        }

        /// <summary>Detach every document and dispose the UI marshaller.</summary>
        /// <remarks>Called by: ThisAddIn_Shutdown().</remarks>
        public void Dispose()
        {
            _settings.Dispose();
            foreach (var st in _docs.ToList()) Detach(st.Doc);
            ReleaseSettings();
            _ui.Dispose();
        }
    }
}
