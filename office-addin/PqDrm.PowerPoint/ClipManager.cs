// plan.md §7 "Office protection plan", PowerPoint half. The Word add-in's
// ClipManager is the model; what differs is spelled out here.
//
//   storage   Each clip is a text box tagged PQDRM=<licenseId> (found inside
//             groups too, so grouping a region can't hide it from the save
//             strip). Its key-free ClipPackage lives in a CustomXMLPart
//             (ClipStore.cs) - plan.md says presentation/shape Tags; a
//             CustomXMLPart holds the same data with no size worries and keeps
//             one store format for Word and PowerPoint.
//   render    Same as Word: agent lease -> plaintext -> region, renew at 80%.
//   revert    Same as Word.
//   lock      PowerPoint has no content-control lock. Shape.Locked is set
//             where the PowerPoint build has it (late-bound); text editing in
//             a region is deselected in WindowSelectionChange (plan.md: "for
//             shapes, re-lock in WindowSelectionChange"); and a 1 s guard
//             rewrites any region whose text differs from what it should show.
//             PowerPoint can't clear its undo stack either, so that guard is
//             also what stops Ctrl+Z bringing back plaintext after a revert -
//             for at most one tick, while capture exclusion stays on.
//   save      PresentationBeforeSave is cancelled and the add-in saves itself
//             (strip, save, restore - synchronously). The event doesn't say
//             whether the user chose Save As, so Save As (F12 / FileSaveAs) is
//             repurposed in DrmRibbon.xml and the backstage Save As tab is
//             hidden while the presentation holds clips.
//   capture   WDA_EXCLUDEFROMCAPTURE on every visible window of POWERPNT.EXE
//             while any region anywhere shows plaintext: the slide show and
//             presenter view are separate windows, so the guard re-applies it.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using PqDrm.Office;
using Mso = Microsoft.Office.Core;
using PowerPoint = Microsoft.Office.Interop.PowerPoint;

namespace PqDrm.PowerPointAddIn
{
    internal sealed class ClipManager : IDisposable
    {
        public const string TagName = "PQDRM";
        public const string PlaceholderText = "[Protected content: requires PQ-DRM add-in]";
        private const int MinRenewMs = 5000;
        private const int GuardMs = 1000;

        private sealed class LiveClip
        {
            public ClipPackage Package;
            public List<string> Paragraphs; // null = showing the placeholder
            public Timer RenewTimer;
            public string LastError;
        }

        private sealed class PresState
        {
            public PowerPoint.Presentation Pres;
            public readonly Dictionary<string, LiveClip> Clips = new Dictionary<string, LiveClip>();
        }

        private readonly PowerPoint.Application _app;
        private readonly AgentClient _agent;
        private readonly Control _ui;
        private readonly Timer _guard;
        private readonly List<PresState> _pres = new List<PresState>();
        private bool _inOwnSave;
        private string _captureError;

        public event Action StateChanged;

        public ClipManager(PowerPoint.Application app, AgentClient agent)
        {
            _app = app;
            _agent = agent;
            _ui = new Control();
            _ui.CreateControl();
            _guard = new Timer { Interval = GuardMs };
            _guard.Tick += (s, e) => AddInLog.Guard("guard", Guard);
            _guard.Start();
        }

        public AgentClient Agent { get { return _agent; } }

        // ------------------------------------------------------------ queries

        public bool HasVisiblePlaintext(PowerPoint.Presentation pres)
        {
            var st = Find(pres);
            return st != null && st.Clips.Values.Any(c => c.Paragraphs != null);
        }

        public bool HasClips(PowerPoint.Presentation pres)
        {
            var st = Find(pres);
            return st != null && st.Clips.Count > 0;
        }

        private bool AnyPlaintextAnywhere()
        {
            return _pres.Any(p => p.Clips.Values.Any(c => c.Paragraphs != null));
        }

        /// <summary>Selected shapes, text inside one, or whole slides that hold a region.</summary>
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

        /// <summary>plan.md §7: regions are read-only. Typing into one is stopped
        /// by dropping the text selection as soon as it lands there.</summary>
        public void OnSelectionChange(PowerPoint.Selection sel)
        {
            if (sel == null || sel.Type != PowerPoint.PpSelectionType.ppSelectionText) return;
            foreach (PowerPoint.Shape sh in sel.ShapeRange)
            {
                if (IsOurs(sh))
                {
                    sel.Unselect();
                    return;
                }
            }
        }

        // --------------------------------------------------------- lifecycle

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

        public void Detach(PowerPoint.Presentation pres)
        {
            var st = Find(pres);
            if (st == null) return;
            foreach (var kv in st.Clips)
            {
                StopTimer(kv.Value);
                var licenseId = kv.Key;
                Task.Run(() => { try { _agent.Close(licenseId); } catch (AgentException) { } });
            }
            _pres.Remove(st);
            UpdateCapture();
            Changed();
        }

        /// <summary>Redeem a pending grant and put it on the current slide.</summary>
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
                var w = pres.PageSetup.SlideWidth;
                var sh = slide.Shapes.AddTextbox(Mso.MsoTextOrientation.msoTextOrientationHorizontal,
                    w * 0.08f, pres.PageSetup.SlideHeight * 0.25f, w * 0.84f, 100f);
                sh.Tags.Add(TagName, pkg.LicenseId);
                sh.Name = "PQ-DRM: " + pkg.Title;
                sh.TextFrame.WordWrap = Mso.MsoTriState.msoTrue;
                sh.TextFrame.AutoSize = PowerPoint.PpAutoSize.ppAutoSizeShapeToFitText;
                TryLock(sh);
                WriteRegion(pres, sh, Placeholder(pkg, "opening..."));
                var st = GetOrAdd(pres);
                st.Clips[pkg.LicenseId] = new LiveClip { Package = pkg };
                OpenAsync(st, pkg.LicenseId);
                Changed();
            }));
        }

        public void Revalidate(PowerPoint.Presentation pres)
        {
            var st = Find(pres);
            if (st == null) return;
            foreach (var id in st.Clips.Keys.ToList()) OpenAsync(st, id);
        }

        // ------------------------------------------------- lease + rendering

        private void OpenAsync(PresState st, string licenseId)
        {
            LiveClip clip;
            if (!st.Clips.TryGetValue(licenseId, out clip)) return;
            StopTimer(clip);
            var pkg = clip.Package;
            _agent.RunAsync(a => a.Open(pkg)).ContinueWith(t => OnUi(() =>
            {
                if (!_pres.Contains(st) || !st.Clips.ContainsKey(licenseId)) return;
                if (t.IsFaulted)
                {
                    Revert(st, licenseId, Unwrap(t.Exception).Message);
                    return;
                }
                Render(st, licenseId, t.Result);
            }));
        }

        private void Render(PresState st, string licenseId, OpenedClip opened)
        {
            var clip = st.Clips[licenseId];
            try
            {
                foreach (var sh in Regions(st.Pres, licenseId)) WriteRegion(st.Pres, sh, RegionText(opened.Paragraphs));
            }
            catch (COMException e)
            {
                Revert(st, licenseId, "could not render: " + e.Message);
                return;
            }
            clip.Paragraphs = opened.Paragraphs;
            clip.LastError = null;
            UpdateCapture();

            clip.RenewTimer = new Timer { Interval = (int)Math.Max(MinRenewMs, Math.Min(int.MaxValue, opened.RenewAfterMs)) };
            clip.RenewTimer.Tick += (s, e) => OpenAsync(st, licenseId);
            clip.RenewTimer.Start();
            Changed();
        }

        private void Revert(PresState st, string licenseId, string reason)
        {
            var clip = st.Clips[licenseId];
            StopTimer(clip);
            clip.Paragraphs = null;
            clip.LastError = reason;
            foreach (var sh in Regions(st.Pres, licenseId)) WriteRegion(st.Pres, sh, Placeholder(clip.Package, reason));
            UpdateCapture();
            Changed();
        }

        /// <summary>Every GuardMs: put back any region whose text was edited or
        /// undone, and keep capture exclusion on new windows (slide show,
        /// presenter view, dialogs).</summary>
        private void Guard()
        {
            if (_inOwnSave) return;
            foreach (var st in _pres.ToList())
            {
                foreach (var kv in st.Clips)
                {
                    var expected = Expected(kv.Value);
                    foreach (var sh in Regions(st.Pres, kv.Key))
                    {
                        if (Normalize(sh.TextFrame.TextRange.Text) == Normalize(expected)) continue;
                        AddInLog.Write("region " + kv.Key + " changed outside the add-in (edit or undo); rewritten");
                        WriteRegion(st.Pres, sh, expected);
                        TryLock(sh);
                    }
                }
            }
            UpdateCapture();
        }

        // -------------------------------------------------------------- save

        public void OnBeforeSave(PowerPoint.Presentation pres, ref bool cancel)
        {
            if (_inOwnSave || !HasClips(pres)) return;
            cancel = true;
            var showDialog = string.IsNullOrEmpty(pres.Path);
            _ui.BeginInvoke(new Action(() => AddInLog.Guard("save", () => SaveStripped(pres, showDialog, null))));
        }

        /// <summary>
        /// Strip, save, restore - synchronously. <paramref name="path"/> saves to
        /// that file; otherwise Save, or (showDialog) a Save As dialog. Returns
        /// whether the presentation was saved.
        /// </summary>
        public bool SaveStripped(PowerPoint.Presentation pres, bool showDialog, string path)
        {
            var st = Find(pres);
            if (st == null) return false;
            DisableAutoSave(pres);
            if (path == null && showDialog)
            {
                // Pick the file before stripping, so nothing is ever left
                // stripped behind a dialog.
                using (var dlg = new SaveFileDialog
                {
                    Filter = "PowerPoint Presentation (*.pptx)|*.pptx",
                    FileName = pres.Name,
                    OverwritePrompt = true,
                })
                {
                    if (dlg.ShowDialog() != DialogResult.OK) return false;
                    path = dlg.FileName;
                }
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
                MessageBox.Show("Save failed: " + e.Message, "PQ-DRM", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally
            {
                _inOwnSave = false;
                RestoreAll(st);
                if (savedNow) pres.Saved = Mso.MsoTriState.msoTrue;
            }
            return savedNow;
        }

        public void OnBeforeClose(PowerPoint.Presentation pres, ref bool cancel)
        {
            if (!HasClips(pres))
            {
                Detach(pres);
                return;
            }
            if (pres.Saved != Mso.MsoTriState.msoTrue)
            {
                var answer = MessageBox.Show(
                    "Save changes to \"" + pres.Name + "\"?\n\nProtected content is saved as placeholders only.",
                    "PQ-DRM", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question);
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

        public static void Blocked(string what)
        {
            MessageBox.Show(what + " is blocked while this presentation shows PQ-DRM protected content.",
                "PQ-DRM", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }

        private void StripAll(PresState st)
        {
            foreach (var kv in st.Clips)
            {
                foreach (var sh in Regions(st.Pres, kv.Key)) WriteRegion(st.Pres, sh, Placeholder(kv.Value.Package, null));
            }
        }

        private void RestoreAll(PresState st)
        {
            foreach (var kv in st.Clips)
            {
                foreach (var sh in Regions(st.Pres, kv.Key)) WriteRegion(st.Pres, sh, Expected(kv.Value));
            }
        }

        // ----------------------------------------------------------- helpers

        public IEnumerable<string> Describe(PowerPoint.Presentation pres)
        {
            var st = Find(pres);
            if (st == null) yield break;
            foreach (var c in st.Clips.Values)
            {
                yield return string.Format("{0}: {1}", c.Package.Title,
                    c.Paragraphs != null ? "shown, lease renewing" : "placeholder" + (c.LastError != null ? " (" + c.LastError + ")" : ""));
            }
            if (_captureError != null) yield return "capture exclusion: " + _captureError;
        }

        private static string Expected(LiveClip clip)
        {
            return clip.Paragraphs != null ? RegionText(clip.Paragraphs) : Placeholder(clip.Package, clip.LastError);
        }

        private static string Placeholder(ClipPackage pkg, string reason)
        {
            var s = PlaceholderText + " " + pkg.Title;
            return reason == null ? s : s + " - " + reason;
        }

        private static string RegionText(IEnumerable<string> paragraphs)
        {
            return string.Join("\r", paragraphs);
        }

        private static string Normalize(string s)
        {
            return (s ?? "").Replace("\r\n", "\r").Replace("\n", "\r").TrimEnd('\r');
        }

        private static void WriteRegion(PowerPoint.Presentation pres, PowerPoint.Shape sh, string text)
        {
            var wasSaved = pres.Saved;
            try { sh.TextFrame.TextRange.Text = text; }
            finally { pres.Saved = wasSaved; } // rendering/reverting isn't a user edit
        }

        private static void TryLock(PowerPoint.Shape sh)
        {
            // Shape.Locked is newer than the Office 15 PIA; absent on older builds.
            try { ((dynamic)sh).Locked = Mso.MsoTriState.msoTrue; } catch (Exception) { }
        }

        private static bool IsOurs(PowerPoint.Shape sh)
        {
            try { return !string.IsNullOrEmpty(sh.Tags[TagName]); }
            catch (COMException) { return false; }
        }

        private static bool ContainsOurs(PowerPoint.Shape sh)
        {
            return Flatten(sh).Any(IsOurs);
        }

        private static IEnumerable<PowerPoint.Shape> Flatten(PowerPoint.Shape sh)
        {
            yield return sh;
            if (sh.Type != Mso.MsoShapeType.msoGroup) yield break;
            foreach (PowerPoint.Shape child in sh.GroupItems) yield return child;
        }

        /// <summary>Every shape tagged with this license, on every slide, inside groups too.</summary>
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

        private static void DisableAutoSave(PowerPoint.Presentation pres)
        {
            try { ((dynamic)pres).AutoSaveOn = false; } catch (Exception) { }
        }

        private static void StopTimer(LiveClip clip)
        {
            if (clip.RenewTimer == null) return;
            clip.RenewTimer.Stop();
            clip.RenewTimer.Dispose();
            clip.RenewTimer = null;
        }

        private PresState Find(PowerPoint.Presentation pres)
        {
            return _pres.FirstOrDefault(p => SameComObject(p.Pres, pres));
        }

        /// <summary>COM identity: event arguments and Application.ActivePresentation
        /// can be different runtime wrappers for one presentation (found in Word).</summary>
        public static bool SameComObject(object a, object b)
        {
            if (ReferenceEquals(a, b)) return true;
            if (a == null || b == null) return false;
            var pa = Marshal.GetIUnknownForObject(a);
            var pb = Marshal.GetIUnknownForObject(b);
            try { return pa == pb; }
            finally
            {
                Marshal.Release(pa);
                Marshal.Release(pb);
            }
        }

        private PresState GetOrAdd(PowerPoint.Presentation pres)
        {
            var st = Find(pres);
            if (st != null) return st;
            st = new PresState { Pres = pres };
            _pres.Add(st);
            DisableAutoSave(pres);
            return st;
        }

        private void OnUi(Action action)
        {
            _ui.BeginInvoke(new Action(() =>
            {
                try { action(); }
                catch (Exception e)
                {
                    AddInLog.Error("UI callback", e);
                    MessageBox.Show(e.Message, "PQ-DRM", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
            }));
        }

        private static Exception Unwrap(AggregateException e)
        {
            return e.Flatten().InnerExceptions.FirstOrDefault() ?? e;
        }

        private void Changed()
        {
            var handler = StateChanged;
            if (handler != null) handler();
        }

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
