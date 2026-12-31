// plan.md §7 "Office protection plan", PowerPoint half. The Word add-in's
// ClipManager is the model; what differs is spelled out here.
//
//   storage   Each clip is a text box tagged RUDRM=<licenseId> (found inside
//             groups too, so grouping a region can't hide it from the save
//             strip). Its key-free ClipPackage lives in a CustomXMLPart
//             (ClipStore.cs) - plan.md says presentation/shape Tags; a
//             CustomXMLPart holds the same data with no size worries and keeps
//             one store format for Word and PowerPoint.
//   render    Same as Word: agent lease -> plaintext -> region, renew at 80%.
//   revert    Same as Word.
//   lock      PowerPoint has no content-control lock. A region can be moved
//             and resized like any shape (2026-12-10; Shape.Locked used to
//             stop that), and its text shrinks to fit the box. Its *text*
//             can't be edited: text editing in a region is deselected in
//             WindowSelectionChange (plan.md: "for shapes, re-lock in
//             WindowSelectionChange"); and a 1 s guard rewrites any region
//             whose text differs from what it should show. Copy/Cut stay
//             blocked (DrmRibbon.xml). A region that ends up in a presentation
//             without its clip (dragged or duplicated into another window) is
//             blanked by the same guard.
//             PowerPoint can't clear its undo stack either, so that guard is
//             also what stops Ctrl+Z bringing back plaintext after a revert -
//             for at most one tick, while capture exclusion stays on.
//   save      PresentationBeforeSave is canceled and the add-in saves itself
//             (strip, save, restore - synchronously). The event doesn't say
//             whether the user chose Save As, so Save As (F12 / FileSaveAs) is
//             repurposed in DrmRibbon.xml and the backstage Save As tab is
//             hidden while the presentation holds clips.
//   capture   WDA_EXCLUDEFROMCAPTURE on every visible window of POWERPNT.EXE
//             while any region anywhere shows plaintext: the slide show and
//             presenter view are separate windows, so the guard re-applies it.
//
// Words used here: a "lease" is the server's short-lived permission to show a clip, taken by
// rudrm-agent and renewed while the clip shows. A "tag" is a name and value PowerPoint keeps with
// a shape, unseen by the user. PowerPoint is driven through COM, so any call it refuses throws a
// COMException, all calls are made on its UI thread, and yes/no values are "MsoTriState".
using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Rudrm.Office;
using Mso = Microsoft.Office.Core;
using PowerPoint = Microsoft.Office.Interop.PowerPoint;

namespace Rudrm.PowerPointAddIn
{
    /// <summary>
    /// Owns every protected region in every open PowerPoint presentation:
    /// tagged text boxes and picture slots, the viewer's number around them, rendering from agent leases,
    /// renewal at 80% of the lease TTL, revert, and strip-save-restore.
    /// </summary>
    /// <remarks>
    /// Each clip is a text box tagged <c>RUDRM=&lt;licenseId&gt;</c> (found inside
    /// groups too, so grouping can't hide it from the save strip); its key-free
    /// package lives in a CustomXMLPart (ClipStore). PowerPoint has no
    /// content-control lock: a region can move and resize like any shape and
    /// its text shrinks to fit, but its text can't be edited - editing in a
    /// region is deselected in WindowSelectionChange and a 1 s guard rewrites
    /// any region whose text differs (which also stops Ctrl+Z restoring
    /// plaintext after a revert, for at most one tick, while capture exclusion
    /// stays on). A region found in a presentation without its clip is blanked
    /// by the guard. Save replaces PowerPoint's own (strip, save, restore,
    /// synchronously, so no modal dialog can save plaintext); PresentationBeforeSave
    /// doesn't say whether the user chose Save As, so that command is
    /// repurposed in DrmRibbon. Capture exclusion covers every visible window
    /// of POWERPNT.EXE (slide show and presenter view included) and is
    /// re-applied by the guard as windows come and go.
    /// Called by: ThisAddIn (events), DrmRibbon, PendingClipsPane, and TestAutomation.
    /// </remarks>
    internal sealed class ClipManager : IDisposable
    {
        /// <summary>Shape tag naming the clip license on a text region.</summary>
        public const string TagName = "RUDRM";
        /// <summary>What a text region shows when its clip is not (or no longer) leased.</summary>
        public const string PlaceholderText = "[Protected content: requires RUDRM add-in]";
        // A clip's pictures are separate shapes ("slots"), one per picture, tagged with the license.
        // A slot is a picture while the clip is shown and a gray placeholder box otherwise (saved
        // files hold only the box), at the same place and size.
        /// <summary>Shape tag naming the clip license on a picture slot shape.</summary>
        public const string PicTag = "RUDRM-PIC";
        // Which of the clip's pictures the slot is for (from 0), and the hash of the picture in it
        // now (empty for the placeholder box).
        private const string PicIndexTag = "RUDRM-PICIDX";
        private const string PicHashTag = "RUDRM-PICHASH";
        private const string PicsPendingTag = "RUDRM-PICS"; // on a text region still waiting for its slots
        // The viewer's number around each shown region, as in the viewer: four thin text boxes, one a
        // side, tagged with the license, the region they belong to and the side. The guard keeps
        // them in place; a saved file holds none.
        private const string RingTag = "RUDRM-RING";
        private const string RingOfTag = "RUDRM-RINGOF";
        private const string RingSideTag = "RUDRM-RINGSIDE";
        private const float RingWidth = 14f; // points
        private const float SlideMargin = 24f;
        /// <summary>What a picture slot shows when its clip is not (or no longer) leased.</summary>
        public const string PicPlaceholderText = "[Protected picture: requires RUDRM add-in]";
        /// <summary>
        /// Never renew more often than this, in milliseconds, whatever the agent answers.
        /// </summary>
        private const int MinRenewMs = 5000;
        /// <summary>How often the guard checks the regions, in milliseconds.</summary>
        private const int GuardMs = 1000;

        /// <summary>One clip of an open presentation, and what its regions show now.</summary>
        /// <remarks>Called by: ClipManager only.</remarks>
        private sealed class LiveClip
        {
            // The key-free package as stored in the presentation.
            public ClipPackage Package;
            public List<ClipBlock> Paragraphs; // null = showing the placeholder
            // Drawn around the regions while they show; null when the text carries it (an older agent).
            public string ViewerNumber;
            // The clip's pictures in order; empty while the placeholder shows.
            public List<StitchedPicture> Pictures = new List<StitchedPicture>();
            // Fires when the lease is due for renewal; then why the clip isn't shown, for the pane.
            public Timer RenewTimer;
            public string LastError;
            public readonly OpenRetry Retry = new OpenRetry();
        }

        /// <summary>An open presentation that holds clips, and those clips by license id.</summary>
        /// <remarks>Called by: ClipManager only.</remarks>
        private sealed class PresState
        {
            public PowerPoint.Presentation Pres;
            public readonly Dictionary<string, LiveClip> Clips = new Dictionary<string, LiveClip>();
            public readonly BusyLimit Busy = new BusyLimit();
        }

        // PowerPoint, the pipe client, a hidden control that belongs to PowerPoint's UI thread, the
        // guard's timer, and the open presentations with clips. _inOwnSave is true while
        // SaveStripped() runs, so that the guard waits and the save event it causes is let through.
        private readonly PowerPoint.Application _app;
        private readonly AgentClient _agent;
        private readonly Control _ui;
        private readonly Timer _guard;
        private readonly List<PresState> _pres = new List<PresState>();
        private readonly bool _autoRecoverAtStart;
        private bool _inOwnSave;
        private string _captureError;

        /// <summary>Shows a message box, titled RUDRM. Replaced by the unit tests, which have nobody to
        /// answer one.</summary>
        internal static Func<string, MessageBoxButtons, MessageBoxIcon, DialogResult> ShowMessage =
            (text, buttons, icon) => MessageBox.Show(text, "RUDRM", buttons, icon);

        /// <summary>Raised whenever clip state changes, so the ribbon and panes can refresh.</summary>
        /// <remarks>Called by: Changed() raises it; ThisAddIn and PendingClipsPane
        /// listen.</remarks>
        public event Action StateChanged;

        /// <summary>Creates the manager, its UI marshaller, and the 1 s text guard.</summary>
        /// <param name="app">The PowerPoint application (POWERPNT.EXE).</param>
        /// <param name="agent">The named-pipe client to rudrm-agent.</param>
        /// <remarks>Called by: ThisAddIn_Startup().</remarks>
        public ClipManager(PowerPoint.Application app, AgentClient agent)
        {
            _app = app;
            _agent = agent;
            // Agent calls run on other threads; their results come back through this control.
            _ui = new Control();
            _ui.CreateControl();
            _autoRecoverAtStart = AutoRecoverOn();
            _guard = new Timer { Interval = GuardMs };
            _guard.Tick += (s, e) => AddInLog.Guard("guard", Guard);
            _guard.Tick += (s, e) => AddInLog.Guard("retry", RetryOpen);
            _guard.Start();
        }

        /// <summary>The agent client (used by the pane to refresh grants).</summary>
        /// <remarks>Called by: PendingClipsPane.RefreshPending().</remarks>
        public AgentClient Agent { get { return _agent; } }

        // ------------------------------------------------------------ queries

        /// <summary>True when any region in the presentation currently shows plaintext.</summary>
        /// <param name="pres">The presentation to check.</param>
        /// <returns>True if at least one clip is rendered (not a placeholder).</returns>
        /// <remarks>Called by: DrmRibbon.OnExport() and GetExportVisible().</remarks>
        public bool HasVisiblePlaintext(PowerPoint.Presentation pres)
        {
            var st = Find(pres);
            return st != null && st.Clips.Values.Any(c => c.Paragraphs != null);
        }

        /// <summary>True when the presentation holds any clip, shown or placeholder.</summary>
        /// <param name="pres">The presentation to check.</param>
        /// <remarks>Called by: OnBeforeSave(), OnBeforeClose(), DrmRibbon.OnSaveAs() and
        /// GetSaveAsVisible(), and the save handler in ThisAddIn.</remarks>
        public bool HasClips(PowerPoint.Presentation pres)
        {
            var st = Find(pres);
            return st != null && st.Clips.Count > 0;
        }

        /// <summary>True when any open presentation shows plaintext.</summary>
        /// <remarks>Called by: UpdateCapture().</remarks>
        private bool AnyPlaintextAnywhere()
        {
            return _pres.Any(p => p.Clips.Values.Any(c => c.Paragraphs != null));
        }

        /// <summary>Selected shapes, text inside one, or whole slides that hold a region.</summary>
        /// <param name="sel">The current selection, or null.</param>
        /// <returns>True when copy/cut etc. must be blocked for this selection.</returns>
        /// <remarks>Called by: DrmRibbon.OnCopyCut().</remarks>
        public bool SelectionTouchesProtected(PowerPoint.Selection sel)
        {
            if (sel == null) return false;
            try
            {
                switch (sel.Type)
                {
                    case PowerPoint.PpSelectionType.ppSelectionShapes:
                    case PowerPoint.PpSelectionType.ppSelectionText:
                        foreach (PowerPoint.Shape sh in sel.ShapeRange)
                        {
                            if (ContainsOurs(sh)) return true;
                        }
                        return false;
                    case PowerPoint.PpSelectionType.ppSelectionSlides:
                        foreach (PowerPoint.Slide slide in sel.SlideRange)
                        {
                            foreach (PowerPoint.Shape sh in slide.Shapes)
                            {
                                if (ContainsOurs(sh)) return true;
                            }
                        }
                        return false;
                    default:
                        return false;
                }
            }
            catch (COMException)
            {
                return false;
            }
        }

        /// <summary>plan.md §7: regions are read-only. Typing into one is stopped by turning a
        /// text selection there into a selection of the shape, which can still be moved and
        /// resized.</summary>
        /// <param name="sel">The new selection (WindowSelectionChange).</param>
        /// <remarks>Called by: the WindowSelectionChange handler in ThisAddIn.</remarks>
        public void OnSelectionChange(PowerPoint.Selection sel)
        {
            if (sel == null || sel.Type != PowerPoint.PpSelectionType.ppSelectionText) return;
            foreach (PowerPoint.Shape sh in sel.ShapeRange)
            {
                if (IsOurs(sh))
                {
                    var shape = sh;
                    // Not inside the event: PowerPoint is still finishing the click.
                    _ui.BeginInvoke(new Action(() => AddInLog.Guard("select shape", () => shape.Select())));
                    return;
                }
            }
        }

        // --------------------------------------------------------- lifecycle

        /// <summary>Pick up clips stored in a presentation (on open / at startup).</summary>
        /// <param name="pres">The presentation that just opened.</param>
        /// <remarks>Called by: ThisAddIn, for presentations that are opened, new, or already open
        /// at startup.</remarks>
        public void Attach(PowerPoint.Presentation pres)
        {
            Dictionary<string, ClipPackage> stored;
            try { stored = ClipStore.Load(pres); }
            catch (COMException) { return; } // Protected View etc.
            if (stored.Count == 0) return;

            var st = GetOrAdd(pres);
            foreach (var kv in stored)
            {
                if (st.Clips.ContainsKey(kv.Key)) continue;
                st.Clips[kv.Key] = new LiveClip { Package = kv.Value };
                foreach (var sh in Regions(pres, kv.Key)) WriteRegion(pres, sh, Placeholder(kv.Value, null));
                OpenAsync(st, kv.Key);
            }
            Changed();
        }

        /// <summary>Forget a presentation's clips and close their leases in the agent.</summary>
        /// <param name="pres">The presentation being closed.</param>
        /// <remarks>Called by: OnBeforeClose() and Dispose().</remarks>
        public void Detach(PowerPoint.Presentation pres)
        {
            var st = Find(pres);
            if (st == null) return;
            foreach (var kv in st.Clips)
            {
                StopTimer(kv.Value);
                // Not awaited: PowerPoint shouldn't wait for the agent, and a lease that isn't
                // closed runs out.
                var licenseId = kv.Key;
                Task.Run(() => { try { _agent.Close(licenseId); } catch (AgentException) { } });
            }
            _pres.Remove(st);
            UpdateCapture();
            Changed();
        }

        /// <summary>Redeem a pending grant and put it on the current slide.</summary>
        /// <param name="grant">The viewer's pending grant to spend.</param>
        /// <returns>Completes once the placeholder region is inserted and opening.</returns>
        /// <exception cref="InvalidOperationException">No slide is open.</exception>
        /// <remarks>Called by: PendingClipsPane.InsertSelected(), and
        /// TestAutomation.InsertGrant().</remarks>
        public Task InsertAsync(PendingGrant grant)
        {
            PowerPoint.Presentation pres;
            PowerPoint.Slide slide;
            try
            {
                var window = _app.ActiveWindow;
                pres = window.Presentation;
                slide = (PowerPoint.Slide)window.View.Slide;
            }
            catch (Exception e) when (e is COMException || e is InvalidCastException)
            {
                throw new InvalidOperationException("Open a slide in Normal view first.");
            }

            return _agent.RunAsync(a => a.Redeem(grant.GrantId)).ContinueWith(t => OnUi(() =>
            {
                if (t.IsFaulted) throw Unwrap(t.Exception);
                var pkg = t.Result;
                ClipStore.Add(pres, pkg);
                // A box across most of the slide, a quarter of the way down. Its picture slots are
                // added by the first Render(), when the pictures are known; PicsPendingTag marks it
                // as waiting.
                var w = pres.PageSetup.SlideWidth;
                var sh = slide.Shapes.AddTextbox(Mso.MsoTextOrientation.msoTextOrientationHorizontal,
                    w * 0.08f, pres.PageSetup.SlideHeight * 0.25f, w * 0.84f, 100f);
                sh.Tags.Add(TagName, pkg.LicenseId);
                sh.Name = "RUDRM: " + pkg.Title;
                sh.Tags.Add(PicsPendingTag, "1");
                FormatRegion(sh);
                WriteRegion(pres, sh, Placeholder(pkg, "opening..."));
                var st = GetOrAdd(pres);
                st.Clips[pkg.LicenseId] = new LiveClip { Package = pkg };
                OpenAsync(st, pkg.LicenseId);
                Changed();
            }));
        }

        /// <summary>Re-run the lease (and so every server-side check) now.</summary>
        /// <param name="pres">The presentation whose clips to revalidate.</param>
        /// <remarks>Called by: DrmRibbon.OnRevalidate(), and TestAutomation.Revalidate().</remarks>
        public void Revalidate(PowerPoint.Presentation pres)
        {
            var st = Find(pres);
            if (st == null) return;
            foreach (var id in st.Clips.Keys.ToList()) OpenAsync(st, id);
        }

        /// <summary>Tries every hidden clip again, in all open presentations.</summary>
        /// <remarks>Called by: the pane's Refresh button, and Rudrm.Word.Live.</remarks>
        public void OpenHidden()
        {
            foreach (var st in _pres.ToList())
                foreach (var id in st.Clips.Where(c => c.Value.Paragraphs == null && !c.Value.Retry.Opening).Select(c => c.Key).ToList()) OpenAsync(st, id);
        }

        /// <summary>Tries the clips again that no agent answered for, once it runs.</summary>
        /// <remarks>Called by: the timer.</remarks>
        private void RetryOpen()
        {
            if (_inOwnSave) return;
            var due = _pres.SelectMany(st => st.Clips.Where(c => c.Value.Retry.Due(DateTime.UtcNow)).Select(c => new { st, c.Key })).ToList();
            if (due.Count == 0 || !_agent.IsRunning()) return;
            foreach (var d in due) OpenAsync(d.st, d.Key);
        }

        // ------------------------------------------------- lease + rendering

        /// <summary>
        /// Asks the agent for a lease and the plaintext, then shows the clip, or hides it when
        /// refused.
        /// </summary>
        /// <param name="st">The presentation.</param>
        /// <param name="licenseId">The clip.</param>
        /// <remarks>Called by: Attach(), InsertAsync(), Revalidate(), and the clip's renewal
        /// timer.</remarks>
        private void OpenAsync(PresState st, string licenseId)
        {
            LiveClip clip;
            if (!st.Clips.TryGetValue(licenseId, out clip)) return;
            StopTimer(clip);
            var pkg = clip.Package;
            clip.Retry.Started();
            _agent.RunAsync(a => a.Open(pkg, true)).ContinueWith(t => OnUi(() =>
            {
                if (!_pres.Contains(st) || !st.Clips.ContainsKey(licenseId)) return;
                if (t.IsFaulted)
                {
                    var error = Unwrap(t.Exception);
                    clip.Retry.Failed(error, DateTime.UtcNow);
                    // The placeholder says so already: writing it again would only clear the undo list.
                    if (clip.Paragraphs == null && clip.LastError == error.Message) return;
                    Revert(st, licenseId, error.Message);
                    return;
                }
                clip.Retry.Succeeded();
                Render(st, licenseId, t.Result);
            }));
        }

        /// <summary>
        /// Writes an opened clip into its regions and picture slots, and sets the timer for the
        /// next renewal.
        /// </summary>
        /// <param name="st">The presentation.</param>
        /// <param name="licenseId">The clip.</param>
        /// <param name="opened">What the agent returned.</param>
        /// <remarks>Called by: OpenAsync().</remarks>
        private void Render(PresState st, string licenseId, OpenedClip opened)
        {
            var clip = st.Clips[licenseId];
            try
            {
                DisableAutoSave(st.Pres);
                // The text box holds the text blocks; each picture is its own slot shape below it.
                var layout = RichLayout.Build(opened.Blocks, "\r", "\v");
                foreach (var sh in Regions(st.Pres, licenseId)) WriteRegion(st.Pres, sh, layout.Text, layout.Runs);
                clip.Pictures = opened.WithPictures.Where(b => b.Type == "picture" && b.Picture != null).Select(b => b.Picture).ToList();
                // A new region is one line tall until here: make it the size of its text.
                foreach (var sh in Regions(st.Pres, licenseId))
                    if (Tag(sh, PicsPendingTag) == "1") FitHeight(st.Pres, sh);
                AddPendingSlots(st.Pres, licenseId, clip.Pictures);
                WritePictures(st.Pres, licenseId, clip.Pictures);
                clip.ViewerNumber = opened.ViewerNumber;
                WriteRings(st.Pres, licenseId, clip.ViewerNumber);
            }
            catch (Exception e) when (e is COMException || e is InvalidOperationException)
            {
                Revert(st, licenseId, "could not render: " + e.Message);
                return;
            }
            clip.Paragraphs = opened.Blocks;
            clip.LastError = null;
            UpdateCapture();

            clip.RenewTimer = new Timer { Interval = (int)Math.Max(MinRenewMs, Math.Min(int.MaxValue, opened.RenewAfterMs)) };
            clip.RenewTimer.Tick += (s, e) => OpenAsync(st, licenseId);
            clip.RenewTimer.Start();
            Changed();
        }

        /// <summary>
        /// Hides a clip: placeholders in its regions and picture slots, no more renewals.
        /// </summary>
        /// <param name="st">The presentation.</param>
        /// <param name="licenseId">The clip.</param>
        /// <param name="reason">Why, for the placeholder's text and the pane.</param>
        /// <remarks>Called by: OpenAsync(), Render(), and HideAll().</remarks>
        private void Revert(PresState st, string licenseId, string reason)
        {
            var clip = st.Clips[licenseId];
            StopTimer(clip);
            clip.Paragraphs = null;
            clip.LastError = reason;
            foreach (var sh in Regions(st.Pres, licenseId)) WriteRegion(st.Pres, sh, Placeholder(clip.Package, reason));
            WritePictures(st.Pres, licenseId, null);
            WriteRings(st.Pres, licenseId, null);
            clip.Pictures = new List<StitchedPicture>();
            UpdateCapture();
            Changed();
        }

        /// <summary>Hides every clip of a presentation that shows.</summary>
        /// <param name="st">The presentation.</param>
        /// <param name="reason">Why, for the placeholder's text.</param>
        /// <remarks>Called by: Guard() and SaveStripped(), when AutoSave can't be kept
        /// off.</remarks>
        private void HideAll(PresState st, string reason)
        {
            foreach (var id in st.Clips.Where(c => c.Value.Paragraphs != null).Select(c => c.Key).ToList())
            {
                AddInLog.Guard("hide", () => Revert(st, id, reason)); // the guard rewrites what this misses
            }
        }

        /// <summary>
        /// PowerPoint has no way for an add-in to turn AutoRecover off: it reads the setting only when it
        /// starts. So say so, unless it was off at start (site/install/office-addins.md has the policy).
        /// </summary>
        /// <remarks>Called by: PendingClipsPane.RefreshInDoc().</remarks>
        public string Notice
        {
            get
            {
                return _autoRecoverAtStart
                    ? "PowerPoint's AutoRecover can keep a copy of protected content on this PC while it shows. To stop that, turn AutoRecover off in File > Options > Save and restart PowerPoint."
                    : null;
            }
        }

        /// <summary>
        /// Reads from the registry whether PowerPoint's AutoRecover is on. A policy (set by an
        /// administrator) comes before the person's own choice.
        /// </summary>
        /// <remarks>Called by: the constructor.</remarks>
        private static bool AutoRecoverOn()
        {
            foreach (var root in new[] { @"Software\Policies\Microsoft\Office\", @"Software\Microsoft\Office\" })
            {
                using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(root + @"16.0\PowerPoint\Options"))
                {
                    var v = k == null ? null : k.GetValue("SaveAutoRecoveryInfo") as int?;
                    if (v != null) return v != 0;
                }
            }
            return true; // PowerPoint's default
        }

        /// <summary>Every GuardMs: put back any region whose text was edited or
        /// undone, and keep capture exclusion on new windows (slide show,
        /// presenter view, dialogs).</summary>
        /// <remarks>Called by: the guard timer, every GuardMs.</remarks>
        private void Guard()
        {
            if (_inOwnSave) return;
            foreach (var st in _pres.ToList())
            {
                if (st.Clips.Values.Any(c => c.Paragraphs != null))
                {
                    try
                    {
                        DisableAutoSave(st.Pres); // someone may have turned it back on
                        st.Busy.Reset();
                    }
                    catch (Exception e) { if (!st.Busy.Tolerates(e)) HideAll(st, e.Message); }
                }
                // Each clip on its own: one that fails must not stop the checks after it.
                foreach (var kv in st.Clips.ToList()) AddInLog.Guard("guard", () =>
                {
                    var expected = Expected(kv.Value);
                    foreach (var sh in Regions(st.Pres, kv.Key))
                    {
                        if (Normalize(sh.TextFrame.TextRange.Text) == Normalize(expected.Text)) continue;
                        AddInLog.Write("region " + kv.Key + " changed outside the add-in (edit or undo); rewritten");
                        WriteRegion(st.Pres, sh, expected.Text, expected.Runs);
                    }
                    // Undo can bring a deleted picture back, or a deleted slot; put each slot right.
                    WritePictures(st.Pres, kv.Key, kv.Value.Paragraphs != null ? kv.Value.Pictures : null);
                    WriteRings(st.Pres, kv.Key, kv.Value.Paragraphs != null ? kv.Value.ViewerNumber : null);
                });
            }
            AddInLog.Guard("guard", BlankStrays);
            UpdateCapture();
        }

        /// <summary>A tagged region in a presentation that doesn't hold its clip
        /// (dragged or duplicated into another window) gets the placeholder, so
        /// plaintext never sits where no save strip or lease covers it.</summary>
        /// <remarks>Called by: Guard().</remarks>
        private void BlankStrays()
        {
            PowerPoint.Presentations all;
            try { all = _app.Presentations; } catch (COMException) { return; }
            foreach (PowerPoint.Presentation pres in all)
            {
                var st = Find(pres);
                foreach (var sh in AllRegions(pres))
                {
                    string tag;
                    try { tag = sh.Tags[TagName]; } catch (COMException) { continue; }
                    if (st != null && st.Clips.ContainsKey(tag)) continue;
                    if (sh.TextFrame.TextRange.Text.StartsWith(PlaceholderText)) continue;
                    AddInLog.Write("region " + tag + " found outside its presentation; blanked");
                    WriteRegion(pres, sh, PlaceholderText);
                }
                // A picture slot whose clip isn't in this presentation (dragged or pasted in).
                foreach (var sh in PicSlots(pres, null))
                {
                    if (st != null && st.Clips.ContainsKey(SlotLicense(sh))) continue;
                    if (SlotHash(sh) == "") continue;
                    AddInLog.Write("picture " + SlotLicense(sh) + " found outside its presentation; blanked");
                    PutPlaceholder(pres, sh, SlotLicense(sh), SlotIndex(sh));
                }
            }
        }

        /// <summary>
        /// Another copy of a clip already in this presentation, on the current
        /// slide. No new grant: it's a second shape tagged with the same clip
        /// license, so it shows, renews, reverts and is stripped on save together
        /// with the first.
        /// </summary>
        /// <param name="licenseId">The clip to repeat.</param>
        /// <exception cref="InvalidOperationException">No slide is open, or the clip isn't in this
        /// presentation.</exception>
        /// <remarks>Called by: PendingClipsPane.InsertSelected().</remarks>
        public void InsertCopy(string licenseId)
        {
            PowerPoint.Presentation pres;
            PowerPoint.Slide slide;
            try
            {
                var window = _app.ActiveWindow;
                pres = window.Presentation;
                slide = (PowerPoint.Slide)window.View.Slide;
            }
            catch (Exception e) when (e is COMException || e is InvalidCastException)
            {
                throw new InvalidOperationException("Open a slide in Normal view first.");
            }
            var st = Find(pres);
            LiveClip clip;
            if (st == null || !st.Clips.TryGetValue(licenseId, out clip))
            {
                throw new InvalidOperationException("That clip isn't in this presentation.");
            }
            var w = pres.PageSetup.SlideWidth;
            var sh = slide.Shapes.AddTextbox(Mso.MsoTextOrientation.msoTextOrientationHorizontal,
                w * 0.08f, pres.PageSetup.SlideHeight * 0.25f, w * 0.84f, 100f);
            sh.Tags.Add(TagName, licenseId);
            sh.Name = "RUDRM: " + clip.Package.Title;
            sh.Tags.Add(PicsPendingTag, "1");
            FormatRegion(sh);
            var expected = Expected(clip);
            WriteRegion(pres, sh, expected.Text, expected.Runs);
            if (clip.Paragraphs != null)
            {
                FitHeight(pres, sh);
                AddPendingSlots(pres, licenseId, clip.Pictures);
                WritePictures(pres, licenseId, clip.Pictures);
                WriteRings(pres, licenseId, clip.ViewerNumber);
            } // else the next render adds the slots
            UpdateCapture();
            Changed();
        }

        // -------------------------------------------------------------- save

        /// <summary>PresentationBeforeSave: never let PowerPoint save plaintext.</summary>
        /// <param name="pres">The presentation being saved.</param>
        /// <param name="cancel">Set true to cancel PowerPoint's save; ours runs right after.</param>
        /// <remarks>Called by: the PresentationBeforeSave handler in ThisAddIn.</remarks>
        public void OnBeforeSave(PowerPoint.Presentation pres, ref bool cancel)
        {
            if (_inOwnSave || !HasClips(pres)) return;
            cancel = true;
            var showDialog = string.IsNullOrEmpty(pres.Path);
            // Right after the event, not inside it: the save being canceled hasn't ended yet.
            _ui.BeginInvoke(new Action(() => AddInLog.Guard("save", () => SaveStripped(pres, showDialog, null))));
        }

        /// <summary>Asks where to save, given the presentation's name; null when canceled. A field so
        /// that the unit tests can answer in place of the dialog.</summary>
        internal Func<string, string> PickSaveFile = name =>
        {
            using (var dlg = new SaveFileDialog
            {
                Filter = "PowerPoint Presentation (*.pptx)|*.pptx",
                FileName = name,
                OverwritePrompt = true,
            })
            {
                return dlg.ShowDialog() == DialogResult.OK ? dlg.FileName : null;
            }
        };

        /// <summary>
        /// Strip, save, restore - synchronously. <paramref name="path"/> saves to
        /// that file; otherwise Save, or (showDialog) a Save As dialog. Returns
        /// whether the presentation was saved.
        /// </summary>
        /// <remarks>
        /// Synchronous on purpose, and the Save As dialog is shown before
        /// stripping: nothing is ever left stripped behind a modal dialog that
        /// could save plaintext mid-window.
        /// Called by: OnBeforeSave(), OnBeforeClose(), DrmRibbon.OnSaveAs(), and
        /// TestAutomation.SaveAs().
        /// </remarks>
        /// <param name="pres">The presentation to save.</param>
        /// <param name="showDialog">Pick the file with a dialog first (ignored when <paramref name="path"/> is set).</param>
        /// <param name="path">Save to this file, or null for Save / dialog.</param>
        /// <returns>True when the stripped presentation was actually saved.</returns>
        public bool SaveStripped(PowerPoint.Presentation pres, bool showDialog, string path)
        {
            var st = Find(pres);
            if (st == null) return false;
            if (path == null && showDialog)
            {
                // Pick the file before stripping, so nothing is ever left
                // stripped behind a dialog.
                path = PickSaveFile(pres.Name);
                if (path == null) return false;
            }
            _inOwnSave = true;
            var savedNow = false;
            try
            {
                StripAll(st);
                if (path != null) pres.SaveAs(path, PowerPoint.PpSaveAsFileType.ppSaveAsOpenXMLPresentation);
                else pres.Save();
                savedNow = pres.Saved == Mso.MsoTriState.msoTrue;
            }
            catch (COMException e)
            {
                AddInLog.Error("SaveStripped", e);
                ShowMessage("Save failed: " + e.Message, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally
            {
                _inOwnSave = false;
                // Saving to OneDrive or SharePoint turns AutoSave on.
                try { DisableAutoSave(pres); }
                catch (Exception e) { HideAll(st, e.Message); }
                RestoreAll(st);
                if (savedNow) pres.Saved = Mso.MsoTriState.msoTrue;
            }
            return savedNow;
        }

        /// <summary>PresentationBeforeClose: ask first, save the stripped way.</summary>
        /// <param name="pres">The presentation being closed.</param>
        /// <param name="cancel">Set true to keep the presentation open.</param>
        /// <remarks>Called by: the PresentationBeforeClose handler in ThisAddIn.</remarks>
        public void OnBeforeClose(PowerPoint.Presentation pres, ref bool cancel)
        {
            if (!HasClips(pres))
            {
                Detach(pres);
                return;
            }
            if (pres.Saved != Mso.MsoTriState.msoTrue)
            {
                var answer = ShowMessage(
                    "Save changes to \"" + pres.Name + "\"?\n\nProtected content is saved as placeholders only.",
                    MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question);
                if (answer == DialogResult.Cancel)
                {
                    cancel = true;
                    return;
                }
                if (answer == DialogResult.Yes && !SaveStripped(pres, string.IsNullOrEmpty(pres.Path), null))
                {
                    cancel = true;
                    return;
                }
            }
            var st = Find(pres);
            if (st != null) StripAll(st);
            pres.Saved = Mso.MsoTriState.msoTrue;
            Detach(pres);
        }

        /// <summary>Tell the user an operation is blocked while plaintext shows.</summary>
        /// <param name="what">The blocked operation's name.</param>
        /// <remarks>Called by: DrmRibbon.OnCopyCut() and OnExport().</remarks>
        public static void Blocked(string what)
        {
            ShowMessage(what + " is blocked while this presentation shows RUDRM protected content.",
                MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }

        /// <summary>
        /// Writes the placeholder into every region and slot, without forgetting what the clips
        /// hold.
        /// </summary>
        /// <param name="st">The presentation.</param>
        /// <remarks>Called by: SaveStripped() and OnBeforeClose().</remarks>
        private void StripAll(PresState st)
        {
            foreach (var kv in st.Clips)
            {
                foreach (var sh in Regions(st.Pres, kv.Key)) WriteRegion(st.Pres, sh, Placeholder(kv.Value.Package, null));
                WritePictures(st.Pres, kv.Key, null);
                WriteRings(st.Pres, kv.Key, null);
            }
        }

        /// <summary>Writes back what each clip should show, after a save.</summary>
        /// <param name="st">The presentation.</param>
        /// <remarks>Called by: SaveStripped().</remarks>
        private void RestoreAll(PresState st)
        {
            foreach (var kv in st.Clips)
            {
            {
                var expected = Expected(kv.Value);
                foreach (var sh in Regions(st.Pres, kv.Key)) WriteRegion(st.Pres, sh, expected.Text, expected.Runs);
                WritePictures(st.Pres, kv.Key, kv.Value.Paragraphs != null ? kv.Value.Pictures : null);
                WriteRings(st.Pres, kv.Key, kv.Value.Paragraphs != null ? kv.Value.ViewerNumber : null);
            }
            }
        }

        // ----------------------------------------------------------- helpers

        /// <summary>One pane line per clip in the presentation (plus any capture error).</summary>
        /// <param name="pres">The presentation to describe.</param>
        /// <returns>One entry per clip license; empty when it has none.</returns>
        /// <remarks>Called by: PendingClipsPane.InFile() and RefreshInDoc(), and
        /// TestAutomation.Status().</remarks>
        public IEnumerable<InDocClip> Describe(PowerPoint.Presentation pres)
        {
            var st = Find(pres);
            // "yield return" hands out one entry at a time as the caller asks; "yield break" ends
            // the list.
            if (st == null) yield break;
            foreach (var kv in st.Clips)
            {
                var c = kv.Value;
                var copies = Regions(pres, kv.Key).Count;
                yield return new InDocClip(kv.Key, ClipPreview.Line(c.Package.Title, copies, c.Paragraphs, c.ViewerNumber, c.LastError));
            }
            if (_captureError != null) yield return new InDocClip(null, "capture exclusion: " + _captureError);
        }

        /// <summary>Go to the slide holding a clip's regions and select them (the pane's list).</summary>
        /// <param name="pres">The presentation.</param>
        /// <param name="licenseId">The clip to go to.</param>
        /// <exception cref="InvalidOperationException">The presentation has no region for that
        /// clip.</exception>
        /// <remarks>Called by: PendingClipsPane.RevealSelected(), and
        /// TestAutomation.RevealClip().</remarks>
        public void Reveal(PowerPoint.Presentation pres, string licenseId)
        {
            foreach (PowerPoint.Slide slide in pres.Slides)
            {
                var indices = new List<int>();
                var i = 0;
                // A shape inside a group can't be selected by itself here, so the whole group is.
                foreach (PowerPoint.Shape top in slide.Shapes)
                {
                    i++;
                    if (Flatten(top).Any(sh => Tag(sh, TagName) == licenseId || SlotLicense(sh) == licenseId))
                        indices.Add(i);
                }
                if (indices.Count == 0) continue;
                _app.ActiveWindow.View.GotoSlide(slide.SlideIndex);
                slide.Shapes.Range(indices.ToArray()).Select();
                return;
            }
            throw new InvalidOperationException("That clip isn't in this presentation.");
        }

        /// <summary>What a region should hold now: the clip's blocks laid out, or its placeholder.
        /// Blocks are separated by \r (a slide paragraph); a newline inside a block is \v.</summary>
        /// <param name="clip">The clip.</param>
        /// <returns>The text, with its formatting.</returns>
        /// <remarks>Called by: Guard(), InsertCopy(), and RestoreAll().</remarks>
        private static LaidOut Expected(LiveClip clip)
        {
            return clip.Paragraphs != null
                ? RichLayout.Build(clip.Paragraphs, "\r", "\v")
                : new LaidOut { Text = Placeholder(clip.Package, clip.LastError) };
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
        /// Makes two texts comparable: one kind of line ending, and none at the end, which
        /// PowerPoint may add or drop.
        /// </summary>
        /// <param name="s">The text; null counts as empty.</param>
        /// <remarks>Called by: Guard().</remarks>
        private static string Normalize(string s)
        {
            return (s ?? "").Replace("\r\n", "\r").Replace("\n", "\r").TrimEnd('\r');
        }

        // Regions start from this size and the theme's body font every write; the text then
        // shrinks to fit (FormatRegion), so a heading's size is relative to this, not to
        // whatever an earlier render left behind.
        private const float BaseFontSize = 18f;

        /// <summary>Replaces one region's text and formatting.</summary>
        /// <param name="pres">The presentation.</param>
        /// <param name="sh">The region.</param>
        /// <param name="text">The new text.</param>
        /// <param name="runs">Character formatting for it, or null for none.</param>
        /// <remarks>Called by: Attach(), InsertAsync(), InsertCopy(), Render(), Revert(),
        /// StripAll(), RestoreAll(), Guard(), and BlankStrays().</remarks>
        private static void WriteRegion(PowerPoint.Presentation pres, PowerPoint.Shape sh, string text, IList<FormatRun> runs = null)
        {
            var wasSaved = pres.Saved;
            try
            {
                var tr = sh.TextFrame.TextRange;
                tr.Text = text;
                // Reset, then format by character. Direct formatting only: no markup is pasted.
                tr.Font.Bold = Mso.MsoTriState.msoFalse;
                tr.Font.Italic = Mso.MsoTriState.msoFalse;
                tr.Font.Underline = Mso.MsoTriState.msoFalse;
                // "+mn-lt" means the theme's body font, whatever that is.
                tr.Font.Name = "+mn-lt";
                tr.Font.Size = BaseFontSize;
                tr.Font.Subscript = Mso.MsoTriState.msoFalse;
                tr.Font.Superscript = Mso.MsoTriState.msoFalse;
                tr.Font.Color.ObjectThemeColor = Mso.MsoThemeColorIndex.msoThemeColorText1;
                if (runs != null)
                {
                    foreach (var r in runs)
                    {
                        var f = tr.Characters(r.Start + 1, r.Length).Font; // 1-based
                        if (r.Bold) f.Bold = Mso.MsoTriState.msoTrue;
                        if (r.Italic) f.Italic = Mso.MsoTriState.msoTrue;
                        if (r.Underline) f.Underline = Mso.MsoTriState.msoTrue;
                        if (r.Mono) f.Name = "Consolas";
                        if (r.SizeFactor > 0) f.Size = BaseFontSize * r.SizeFactor;
                        if (r.Font != null) f.Name = r.Font;
                        if (r.Subscript) f.Subscript = Mso.MsoTriState.msoTrue;
                        if (r.Superscript) f.Superscript = Mso.MsoTriState.msoTrue;
                        // PowerPoint's object model here has no text highlight; it is left out.
                        if (r.Color != null) f.Color.RGB = RichLayout.OfficeColor(r.Color);
                        // Strike-through isn't on the classic Font object; TextFrame2 has it.
                        if (r.Strike) sh.TextFrame2.TextRange.Characters[r.Start + 1, r.Length].Font.Strike = Mso.MsoTextStrike.msoSingleStrike;
                    }
                }
            }
            finally { pres.Saved = wasSaved; } // rendering/reverting isn't a user edit
        }

        /// <summary>A region moves and resizes like any text box; its text wraps
        /// and shrinks to fit whatever size the user gives it.</summary>
        /// <param name="sh">The region.</param>
        /// <remarks>Called by: InsertAsync() and InsertCopy().</remarks>
        private static void FormatRegion(PowerPoint.Shape sh)
        {
            sh.TextFrame.WordWrap = Mso.MsoTriState.msoTrue;
            try { sh.TextFrame2.AutoSize = Mso.MsoAutoSize.msoAutoSizeTextToFitShape; }
            catch (COMException) { sh.TextFrame.AutoSize = PowerPoint.PpAutoSize.ppAutoSizeNone; }
            // Regions saved by earlier versions were locked; unlock them.
            try { ((dynamic)sh).Locked = Mso.MsoTriState.msoFalse; } catch (Exception) { }
        }

        /// <summary>True when a shape is one of our text regions, picture slots or ring sides.</summary>
        /// <param name="sh">Any shape.</param>
        /// <remarks>Called by: OnSelectionChange(), ContainsOurs(), and AllRegions().</remarks>
        private static bool IsOurs(PowerPoint.Shape sh)
        {
            try { return !string.IsNullOrEmpty(sh.Tags[TagName]) || !string.IsNullOrEmpty(sh.Tags[PicTag]) || !string.IsNullOrEmpty(sh.Tags[RingTag]); }
            catch (COMException) { return false; }
        }

        /// <summary>
        /// Makes a region as tall as its text, within the slide; text that still doesn't fit
        /// shrinks. After this the region keeps whatever size the person gives it.
        /// </summary>
        /// <remarks>Called by: Render() and InsertCopy().</remarks>
        private static void FitHeight(PowerPoint.Presentation pres, PowerPoint.Shape sh)
        {
            var wasSaved = pres.Saved;
            try
            {
                var slide = pres.PageSetup.SlideHeight;
                sh.TextFrame2.AutoSize = Mso.MsoAutoSize.msoAutoSizeShapeToFitText;
                var height = Math.Min(sh.Height, slide - 2 * SlideMargin);
                sh.TextFrame2.AutoSize = Mso.MsoAutoSize.msoAutoSizeNone;
                sh.Height = height;
                if (sh.Top + height > slide - SlideMargin) sh.Top = slide - SlideMargin - height;
                sh.TextFrame2.AutoSize = Mso.MsoAutoSize.msoAutoSizeTextToFitShape;
            }
            catch (COMException e) { AddInLog.Error("FitHeight", e); } // it stays small; the text shrinks
            finally { pres.Saved = wasSaved; }
        }

        /// <summary>
        /// Puts the number around every region of a clip, or takes it away when
        /// <paramref name="number"/> is null. Only touches what is wrong, so the guard can call it.
        /// </summary>
        /// <remarks>Called by: Guard(), InsertCopy(), Render(), Revert(), StripAll() and
        /// RestoreAll().</remarks>
        private static void WriteRings(PowerPoint.Presentation pres, string licenseId, string number)
        {
            var wasSaved = pres.Saved;
            try
            {
                foreach (PowerPoint.Slide slide in pres.Slides)
                {
                    var regions = new List<PowerPoint.Shape>();
                    var strips = new Dictionary<string, PowerPoint.Shape>();
                    var extra = new List<PowerPoint.Shape>();
                    foreach (PowerPoint.Shape top in slide.Shapes)
                    {
                        foreach (var sh in Flatten(top))
                        {
                            if (Tag(sh, TagName) == licenseId) regions.Add(sh);
                            if (Tag(sh, RingTag) != licenseId) continue;
                            var key = Tag(sh, RingOfTag) + "/" + Tag(sh, RingSideTag);
                            if (strips.ContainsKey(key)) extra.Add(sh);
                            else strips.Add(key, sh);
                        }
                    }
                    if (number != null)
                    {
                        foreach (var region in regions)
                        {
                            for (var side = 0; side < 4; side++)
                            {
                                var key = region.Id + "/" + side;
                                PowerPoint.Shape strip;
                                strips.TryGetValue(key, out strip);
                                strips.Remove(key);
                                WriteRingSide(slide, strip, region, licenseId, side, number);
                            }
                        }
                    }
                    foreach (var sh in strips.Values.Concat(extra)) sh.Delete();
                }
            }
            finally { pres.Saved = wasSaved; }
        }

        /// <summary>Adds one side of a region's ring, or puts it right. Sides: 0 top, 1 bottom,
        /// 2 left, 3 right. Called by: WriteRings().</summary>
        private static void WriteRingSide(PowerPoint.Slide slide, PowerPoint.Shape strip, PowerPoint.Shape region,
            string licenseId, int side, string number)
        {
            var upright = side >= 2;
            float l = region.Left, t = region.Top, w = region.Width, h = region.Height;
            var left = side == 3 ? l + w : l - RingWidth;
            var top = side == 0 ? t - RingWidth : side == 1 ? t + h : t;
            var width = upright ? RingWidth : w + 2 * RingWidth;
            var height = upright ? h : RingWidth;
            // As many repeats as fit on one line at this size; at least one.
            var repeats = Math.Max(1, (int)((upright ? height : width) / 52f));
            var text = string.Join(" \u00b7 ", Enumerable.Repeat(number, repeats));
            if (strip == null)
            {
                strip = slide.Shapes.AddTextbox(
                    side == 2 ? Mso.MsoTextOrientation.msoTextOrientationUpward
                    : side == 3 ? Mso.MsoTextOrientation.msoTextOrientationDownward
                    : Mso.MsoTextOrientation.msoTextOrientationHorizontal, left, top, width, height);
                strip.Tags.Add(RingTag, licenseId);
                strip.Tags.Add(RingOfTag, region.Id.ToString());
                strip.Tags.Add(RingSideTag, side.ToString());
                strip.Name = "RUDRM mark " + region.Id + "." + side;
                var frame = strip.TextFrame;
                frame.AutoSize = PowerPoint.PpAutoSize.ppAutoSizeNone;
                frame.WordWrap = Mso.MsoTriState.msoTrue;
                frame.MarginLeft = frame.MarginRight = frame.MarginTop = frame.MarginBottom = 0;
            }
            var range = strip.TextFrame.TextRange;
            if (range.Text != text || range.Font.Size != 9)
            {
                range.Text = text;
                range.Font.Size = 9;
                range.Font.Color.RGB = 0x808080;
                range.ParagraphFormat.Alignment = PowerPoint.PpParagraphAlignment.ppAlignCenter;
            }
            strip.Visible = Mso.MsoTriState.msoTrue;
            if (Math.Abs(strip.Left - left) > 0.5f) strip.Left = left;
            if (Math.Abs(strip.Top - top) > 0.5f) strip.Top = top;
            if (Math.Abs(strip.Width - width) > 0.5f) strip.Width = width;
            if (Math.Abs(strip.Height - height) > 0.5f) strip.Height = height;
        }

        // ------------------------------------------------------------ pictures

        /// <summary>Reads one tag.</summary>
        /// <param name="sh">Any shape.</param>
        /// <param name="name">The tag's name.</param>
        /// <returns>Its value; empty when the shape doesn't have it.</returns>
        /// <remarks>Called by: the three helpers below, Reveal(), and AddPendingSlots().</remarks>
        private static string Tag(PowerPoint.Shape sh, string name)
        {
            try { return sh.Tags[name] ?? ""; }
            catch (COMException) { return ""; }
        }

        /// <summary>A picture slot's license id; empty for any other shape.</summary>
        /// <remarks>Called by: Reveal(), BlankStrays(), and PicSlots().</remarks>
        private static string SlotLicense(PowerPoint.Shape sh) { return Tag(sh, PicTag); }
        /// <summary>The hash of the picture in a slot; empty for the placeholder box.</summary>
        /// <remarks>Called by: BlankStrays() and WritePictures().</remarks>
        private static string SlotHash(PowerPoint.Shape sh) { return Tag(sh, PicHashTag); }
        /// <summary>Which of the clip's pictures a slot is for, from 0.</summary>
        /// <remarks>Called by: BlankStrays() and WritePictures().</remarks>
        private static int SlotIndex(PowerPoint.Shape sh)
        {
            int i;
            return int.TryParse(Tag(sh, PicIndexTag), out i) ? i : 0;
        }

        /// <summary>Every picture slot (picture or placeholder) of this license, or of any when null.</summary>
        /// <param name="pres">The presentation.</param>
        /// <param name="licenseId">The clip, or null for every clip.</param>
        /// <remarks>Called by: BlankStrays() and WritePictures().</remarks>
        private static List<PowerPoint.Shape> PicSlots(PowerPoint.Presentation pres, string licenseId)
        {
            var found = new List<PowerPoint.Shape>();
            try
            {
                foreach (PowerPoint.Slide slide in pres.Slides)
                    foreach (PowerPoint.Shape top in slide.Shapes)
                        foreach (var sh in Flatten(top))
                        {
                            var lic = SlotLicense(sh);
                            if (lic != "" && (licenseId == null || lic == licenseId)) found.Add(sh);
                        }
            }
            catch (COMException) { }
            return found;
        }

        /// <summary>
        /// The slide a shape is on. A shape in a group has the group as its parent, so look up to
        /// three levels up.
        /// </summary>
        /// <param name="sh">The shape.</param>
        /// <exception cref="InvalidOperationException">No slide found.</exception>
        /// <remarks>Called by: WritePictures(), AddPendingSlots(), and PutPlaceholder().</remarks>
        private static PowerPoint.Slide SlideOf(PowerPoint.Shape sh)
        {
            object p = sh.Parent;
            for (var i = 0; i < 3 && p != null; i++)
            {
                var slide = p as PowerPoint.Slide;
                if (slide != null) return slide;
                p = ((dynamic)p).Parent;
            }
            throw new InvalidOperationException("picture's slide not found");
        }

        /// <summary>Make every slot of the license show picture i (or its placeholder when
        /// <paramref name="pics"/> is null or has no picture i). Only touches slots that are wrong.</summary>
        /// <param name="pres">The presentation.</param>
        /// <param name="licenseId">The clip.</param>
        /// <remarks>Called by: Guard(), InsertCopy(), Render(), Revert(), StripAll(), and
        /// RestoreAll().</remarks>
        private static void WritePictures(PowerPoint.Presentation pres, string licenseId, IList<StitchedPicture> pics)
        {
            var wasSaved = pres.Saved;
            try
            {
                foreach (var sh in PicSlots(pres, licenseId))
                {
                    var idx = SlotIndex(sh);
                    var pic = pics != null && idx < pics.Count ? pics[idx] : null;
                    var hash = SlotHash(sh);
                    if (pic == null)
                    {
                        if (hash != "") PutPlaceholder(pres, sh, licenseId, idx);
                    }
                    else if (hash != pic.Hash)
                    {
                        PutPicture(pres, SlideOf(sh), sh, licenseId, idx, pic, sh.Left, sh.Top, sh.Width, sh.Height);
                    }
                }
            }
            finally { pres.Saved = wasSaved; }
        }

        /// <summary>For each text region still marked as waiting, add its picture slots below it.</summary>
        /// <param name="pres">The presentation.</param>
        /// <param name="licenseId">The clip.</param>
        /// <param name="pics">The clip's pictures, in order.</param>
        /// <remarks>Called by: InsertCopy() and Render().</remarks>
        private static void AddPendingSlots(PowerPoint.Presentation pres, string licenseId, IList<StitchedPicture> pics)
        {
            var wasSaved = pres.Saved;
            try
            {
                foreach (var sh in Regions(pres, licenseId))
                {
                    if (Tag(sh, PicsPendingTag) != "1") continue;
                    sh.Tags.Delete(PicsPendingTag);
                    var slide = SlideOf(sh);
                    var maxW = sh.Width;
                    var maxH = pres.PageSetup.SlideHeight * 0.5f;
                    var top = sh.Top + sh.Height + RingWidth + 6f; // clear of the ring
                    for (var i = 0; i < pics.Count; i++)
                    {
                        // 96 dpi pixels to points, shrunk to fit; never enlarged.
                        var scale = Math.Min(0.75f, Math.Min(maxW / pics[i].Width, maxH / pics[i].Height));
                        var w = pics[i].Width * scale;
                        var h = pics[i].Height * scale;
                        PutPicture(pres, slide, null, licenseId, i, pics[i], sh.Left, top, w, h);
                        top += h + 10f;
                    }
                }
            }
            finally { pres.Saved = wasSaved; }
        }

        /// <summary>Replace <paramref name="old"/> (or add, when null) with the picture, embedded.
        /// The PNG touches the disk for an instant (PictureTempFile).</summary>
        /// <returns>The new shape, tagged as a slot.</returns>
        /// <exception cref="InvalidOperationException">PowerPoint linked the picture instead of
        /// embedding it.</exception>
        /// <remarks>Called by: WritePictures() and AddPendingSlots().</remarks>
        private static PowerPoint.Shape PutPicture(PowerPoint.Presentation pres, PowerPoint.Slide slide, PowerPoint.Shape old,
            string licenseId, int index, StitchedPicture pic, float left, float top, float width, float height)
        {
            if (old != null) old.Delete();
            // The two values after the path mean: don't link to the file, do save with the
            // document.
            var sh = PictureTempFile.Use(pic.Png, path => slide.Shapes.AddPicture(path,
                Mso.MsoTriState.msoFalse, Mso.MsoTriState.msoTrue, left, top, width, height));
            if (sh.Type != Mso.MsoShapeType.msoPicture)
            {
                sh.Delete(); // a linked picture would leave the image outside the file
                throw new InvalidOperationException("the picture was not embedded");
            }
            TagSlot(sh, licenseId, index, pic.Hash);
            sh.AlternativeText = "Protected picture";
            return sh;
        }

        /// <summary>Replaces a picture slot with a gray box of the same place and size.</summary>
        /// <param name="pres">Not used.</param>
        /// <param name="old">The slot to replace.</param>
        /// <param name="licenseId">The clip.</param>
        /// <param name="index">Which of the clip's pictures the slot is for.</param>
        /// <returns>The box, tagged as a slot.</returns>
        /// <remarks>Called by: BlankStrays() and WritePictures().</remarks>
        private static PowerPoint.Shape PutPlaceholder(PowerPoint.Presentation pres, PowerPoint.Shape old, string licenseId, int index)
        {
            var slide = SlideOf(old);
            float l = old.Left, t = old.Top, w = old.Width, h = old.Height;
            old.Delete();
            var sh = slide.Shapes.AddShape(Mso.MsoAutoShapeType.msoShapeRectangle, l, t, w, h);
            sh.Fill.ForeColor.RGB = 0xE0E0E0;
            sh.Line.ForeColor.RGB = 0x808080;
            sh.TextFrame.TextRange.Text = PicPlaceholderText;
            sh.TextFrame.TextRange.Font.Size = 12;
            sh.TextFrame.TextRange.Font.Color.RGB = 0x404040;
            TagSlot(sh, licenseId, index, "");
            return sh;
        }

        /// <summary>
        /// Marks a shape as a picture slot, so it is found again, also after a save.
        /// </summary>
        /// <param name="sh">The shape.</param>
        /// <param name="licenseId">The clip.</param>
        /// <param name="index">Which of the clip's pictures it is for, from 0.</param>
        /// <param name="hash">The hash of the picture in it, or empty for the placeholder.</param>
        /// <remarks>Called by: PutPicture() and PutPlaceholder().</remarks>
        private static void TagSlot(PowerPoint.Shape sh, string licenseId, int index, string hash)
        {
            sh.Tags.Add(PicTag, licenseId);
            sh.Tags.Add(PicIndexTag, index.ToString());
            sh.Tags.Add(PicHashTag, hash);
            sh.Name = "RUDRM picture " + (index + 1);
        }

        /// <summary>True when a shape, or any shape grouped in it, is ours.</summary>
        /// <param name="sh">Any shape.</param>
        /// <remarks>Called by: SelectionTouchesProtected().</remarks>
        private static bool ContainsOurs(PowerPoint.Shape sh)
        {
            return Flatten(sh).Any(IsOurs);
        }

        /// <summary>A shape, followed by the shapes in it when it is a group.</summary>
        /// <param name="sh">Any shape.</param>
        /// <remarks>Called by: every method that searches the slides.</remarks>
        private static IEnumerable<PowerPoint.Shape> Flatten(PowerPoint.Shape sh)
        {
            yield return sh;
            if (sh.Type != Mso.MsoShapeType.msoGroup) yield break;
            foreach (PowerPoint.Shape child in sh.GroupItems) yield return child;
        }

        /// <summary>Every tagged shape with a text frame, any license.</summary>
        /// <param name="pres">The presentation.</param>
        /// <remarks>Called by: BlankStrays().</remarks>
        private static List<PowerPoint.Shape> AllRegions(PowerPoint.Presentation pres)
        {
            var found = new List<PowerPoint.Shape>();
            try
            {
                foreach (PowerPoint.Slide slide in pres.Slides)
                    foreach (PowerPoint.Shape top in slide.Shapes)
                        foreach (var sh in Flatten(top))
                            // Text regions only: a picture's box and a ring side keep their own text.
                            if (Tag(sh, TagName) != "" && sh.HasTextFrame == Mso.MsoTriState.msoTrue) found.Add(sh);
            }
            catch (COMException) { }
            return found;
        }

        /// <summary>Every shape tagged with this license, on every slide, inside groups too.</summary>
        /// <param name="pres">The presentation.</param>
        /// <param name="licenseId">The clip.</param>
        /// <remarks>Called by: every method that writes, checks or counts a clip's
        /// regions.</remarks>
        private static List<PowerPoint.Shape> Regions(PowerPoint.Presentation pres, string licenseId)
        {
            var found = new List<PowerPoint.Shape>();
            foreach (PowerPoint.Slide slide in pres.Slides)
            {
                foreach (PowerPoint.Shape top in slide.Shapes)
                {
                    foreach (var sh in Flatten(top))
                    {
                        string tag;
                        try { tag = sh.Tags[TagName]; } catch (COMException) { continue; }
                        if (tag == licenseId && sh.HasTextFrame == Mso.MsoTriState.msoTrue) found.Add(sh);
                    }
                }
            }
            return found;
        }

        /// <summary>
        /// Excludes PowerPoint's windows from screen capture while any clip shows, allows it again
        /// when none does, and remembers a failure for the pane.
        /// </summary>
        /// <remarks>Called by: Guard(), Detach(), InsertCopy(), Render(), and Revert().</remarks>
        private void UpdateCapture()
        {
            var failures = CaptureExclusion.SetProcessWindows(AnyPlaintextAnywhere());
            var error = failures == 0 ? null : failures + " window(s) could not be excluded from capture";
            if (error != _captureError)
            {
                _captureError = error;
                if (error != null) AddInLog.Write(error);
                Changed();
            }
        }

        /// <summary>
        /// Turns off AutoSave, which would upload the open presentation every few seconds.
        /// </summary>
        /// <param name="pres">The presentation.</param>
        /// <exception cref="InvalidOperationException">AutoSave stays on.</exception>
        /// <remarks>Called by: Render(), Guard(), and SaveStripped().</remarks>
        private static void DisableAutoSave(PowerPoint.Presentation pres)
        {
            // AutoSaveOn is newer than the Office 15 PIA (the .NET description of Office's objects this
            // is compiled against), so late-bound: "dynamic" looks the name up at run time. An Office
            // without it has no AutoSave.
            dynamic d = pres;
            try { if (!(bool)d.AutoSaveOn) return; }
            catch (Microsoft.CSharp.RuntimeBinder.RuntimeBinderException) { return; }
            d.AutoSaveOn = false;
            if ((bool)d.AutoSaveOn) throw new InvalidOperationException("AutoSave can't be turned off for this presentation");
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

        /// <summary>What we know about an open presentation.</summary>
        /// <param name="pres">The presentation, in any wrapper.</param>
        /// <returns>Its state, or null when it holds no clips.</returns>
        /// <remarks>Called by: most methods here.</remarks>
        private PresState Find(PowerPoint.Presentation pres)
        {
            return _pres.FirstOrDefault(p => SameComObject(p.Pres, pres));
        }

        /// <summary>
        /// COM identity, not .NET reference identity: event arguments and
        /// Application.ActivePresentation can be different runtime wrappers for
        /// one presentation (found in Word; same COM guarantee).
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

        /// <summary>The presentation's state, made now if it has none.</summary>
        /// <param name="pres">The presentation.</param>
        /// <remarks>Called by: Attach() and InsertAsync().</remarks>
        private PresState GetOrAdd(PowerPoint.Presentation pres)
        {
            var st = Find(pres);
            if (st != null) return st;
            st = new PresState { Pres = pres };
            _pres.Add(st);
            return st;
        }

        /// <summary>
        /// Runs something on PowerPoint's UI thread, and shows and logs an error it throws.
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

        /// <summary>Stop the guard, detach every presentation, clear capture exclusion.</summary>
        /// <remarks>Called by: ThisAddIn_Shutdown().</remarks>
        public void Dispose()
        {
            _guard.Stop();
            _guard.Dispose();
            foreach (var st in _pres.ToList()) Detach(st.Pres);
            CaptureExclusion.SetProcessWindows(false);
            _ui.Dispose();
        }
    }
}
