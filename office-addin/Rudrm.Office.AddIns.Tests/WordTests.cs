using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using System.Xml;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Moq;
using Rudrm.Office;
using Rudrm.WordAddIn;
using Mso = Microsoft.Office.Core;
using Word = Microsoft.Office.Interop.Word;

namespace Rudrm.Office.AddIns.Tests
{
    /// <summary>A fake Word document whose CustomXMLParts keep what is added to them.</summary>
    internal sealed class FakeDocument
    {
        public readonly Mock<Word.Document> Mock = new Mock<Word.Document> { DefaultValue = DefaultValue.Mock };
        public readonly List<Mso.CustomXMLPart> Parts = new List<Mso.CustomXMLPart>();
        public readonly List<Word.ContentControl> Regions = new List<Word.ContentControl>();

        public Word.Document Object { get { return Mock.Object; } }

        public FakeDocument()
        {
            var parts = new Mock<Mso.CustomXMLParts>();
            parts.Setup(p => p.SelectByNamespace(ClipStore.Namespace)).Returns(() => Fakes.Collection<Mso.CustomXMLParts>(Parts.ToList()));
            parts.Setup(p => p.Add(It.IsAny<string>(), It.IsAny<object>()))
                // The omitted optional argument arrives as Type.Missing, which a typed lambda can't take.
                .Returns(new InvocationFunc(call => AddPart((string)call.Arguments[0])));
            Mock.Setup(d => d.CustomXMLParts).Returns(parts.Object);
            Mock.Setup(d => d.ContentControls).Returns(Fakes.Collection<Word.ContentControls>(Regions));
        }

        public Mso.CustomXMLPart AddPart(string xml)
        {
            var part = new Mock<Mso.CustomXMLPart>();
            part.Setup(p => p.XML).Returns(xml);
            part.Setup(p => p.Delete()).Callback(() => Parts.Remove(part.Object));
            Parts.Add(part.Object);
            return part.Object;
        }

        public void AddRegion(string tag, int start, int end)
        {
            var region = new Mock<Word.ContentControl>();
            region.Setup(c => c.Tag).Returns(tag);
            var range = new Mock<Word.Range>();
            range.Setup(r => r.Start).Returns(start);
            range.Setup(r => r.End).Returns(end);
            region.Setup(c => c.Range).Returns(range.Object);
            Regions.Add(region.Object);
        }
    }

    [TestClass]
    public class WordClipStoreTests
    {
        [TestMethod]
        public void ADocumentWithNoPartHoldsNoClips()
        {
            Assert.AreEqual(0, ClipStore.Load(new FakeDocument().Object).Count);
        }

        [TestMethod]
        public void StoredClipsAreReadBackAndKeptInOnePart()
        {
            var doc = new FakeDocument();
            ClipStore.Add(doc.Object, Fakes.Package("a", "First"));
            ClipStore.Add(doc.Object, Fakes.Package("b", "Second"));
            var stored = ClipStore.Load(doc.Object);
            Assert.AreEqual(1, doc.Parts.Count);
            CollectionAssert.AreEquivalent(new[] { "a", "b" }, stored.Keys.ToArray());
            Assert.AreEqual("Second", stored["b"].Title);
        }

        [TestMethod]
        public void StoringALicenseAgainReplacesIt()
        {
            var doc = new FakeDocument();
            ClipStore.Add(doc.Object, Fakes.Package("a", "Old"));
            ClipStore.Add(doc.Object, Fakes.Package("a", "New"));
            Assert.AreEqual("New", ClipStore.Load(doc.Object).Single().Value.Title);
        }
    }

    [TestClass]
    public class WordClipManagerTests
    {
        private Mock<Word.Application> _app;
        private ClipManager _clips;
        private AgentClient _agent;

        [TestInitialize]
        public void Start()
        {
            _app = new Mock<Word.Application> { DefaultValue = DefaultValue.Mock };
            _agent = new AgentClient();
            _clips = new ClipManager(_app.Object, _agent);
        }

        [TestCleanup]
        public void Stop()
        {
            _clips.Dispose();
            _agent.Dispose();
        }

        private FakeDocument Attached()
        {
            var doc = new FakeDocument();
            ClipStore.Add(doc.Object, Fakes.Package("a"));
            _clips.Attach(doc.Object);
            return doc;
        }

        private static Word.Selection Selection(Word.Document doc, int start, int end)
        {
            var range = new Mock<Word.Range>();
            range.Setup(r => r.Start).Returns(start);
            range.Setup(r => r.End).Returns(end);
            var selection = new Mock<Word.Selection>();
            selection.Setup(s => s.Document).Returns(doc);
            selection.Setup(s => s.Range).Returns(range.Object);
            return selection.Object;
        }

        [TestMethod]
        public void AttachTracksStoredClipsAsNotShowing()
        {
            var changes = 0;
            _clips.StateChanged += () => changes++;
            var doc = Attached();
            Assert.IsTrue(_clips.HasClips(doc.Object));
            Assert.IsFalse(_clips.HasVisiblePlaintext(doc.Object));
            Assert.IsTrue(changes > 0);
        }

        [TestMethod]
        public void AttachIgnoresADocumentWithoutClips()
        {
            var doc = new FakeDocument();
            _clips.Attach(doc.Object);
            Assert.IsFalse(_clips.HasClips(doc.Object));
        }

        [TestMethod]
        public void AttachIgnoresADocumentWordWontOpenUp()
        {
            var doc = new Mock<Word.Document>();
            doc.Setup(d => d.CustomXMLParts).Throws(new COMException("protected view"));
            _clips.Attach(doc.Object);
            Assert.IsFalse(_clips.HasClips(doc.Object));
        }

        [TestMethod]
        public void DetachForgetsTheDocument()
        {
            var doc = Attached();
            _clips.Detach(doc.Object);
            Assert.IsFalse(_clips.HasClips(doc.Object));
        }

        [TestMethod]
        public void CopyIsBlockedOnlyWhereASelectionMeetsARegion()
        {
            var doc = Attached();
            doc.AddRegion("someone else's", 0, 100);
            doc.AddRegion(ClipManager.TagPrefix + "a", 11, 20); // markers at 10 and 21
            Assert.IsTrue(_clips.SelectionTouchesProtected(Selection(doc.Object, 0, 11)));
            Assert.IsTrue(_clips.SelectionTouchesProtected(Selection(doc.Object, 15, 16)));
            Assert.IsTrue(_clips.SelectionTouchesProtected(Selection(doc.Object, 10, 10)), "a cursor on the start marker");
            Assert.IsTrue(_clips.SelectionTouchesProtected(Selection(doc.Object, 21, 21)), "a cursor on the end marker");
            Assert.IsFalse(_clips.SelectionTouchesProtected(Selection(doc.Object, 0, 10)));
            Assert.IsFalse(_clips.SelectionTouchesProtected(Selection(doc.Object, 21, 30)));
            Assert.IsFalse(_clips.SelectionTouchesProtected(null));
        }

        [TestMethod]
        public void CopyIsAllowedInADocumentWithoutClips()
        {
            var doc = new FakeDocument();
            doc.AddRegion(ClipManager.TagPrefix + "a", 11, 20);
            Assert.IsFalse(_clips.SelectionTouchesProtected(Selection(doc.Object, 0, 50)));
        }

        [TestMethod]
        public void WordsOwnSaveIsCancelledOnlyForADocumentWithClips()
        {
            var cancel = false;
            var saveAs = false;
            _clips.OnBeforeSave(new FakeDocument().Object, ref saveAs, ref cancel);
            Assert.IsFalse(cancel);
            _clips.OnBeforeSave(Attached().Object, ref saveAs, ref cancel);
            Assert.IsTrue(cancel);
        }

        [TestMethod]
        public void SaveStrippedSavesToTheGivenPath()
        {
            var doc = Attached();
            _clips.SaveStripped(doc.Object, false, @"C:\x\a.docx");
            // Not Verify(): SaveAs2 takes its arguments by reference, which an expression can't say.
            var save = doc.Mock.Invocations.Single(i => i.Method.Name == "SaveAs2");
            Assert.AreEqual(@"C:\x\a.docx", save.Arguments[0]);
        }

        [TestMethod]
        public void ACancelledSaveStillGivesTheScreenBack()
        {
            var doc = Attached();
            _app.SetupProperty(a => a.ScreenUpdating, true);
            doc.Mock.Setup(d => d.Save()).Throws(new COMException("cancelled"));
            _clips.SaveStripped(doc.Object, false);
            Assert.IsTrue(_app.Object.ScreenUpdating);
        }

        [TestMethod]
        public void PrintingPlaceholdersIsAllowed()
        {
            var cancel = false;
            _clips.OnBeforePrint(Attached().Object, ref cancel);
            Assert.IsFalse(cancel);
        }

        [TestMethod]
        public void ClosingASavedDocumentDetachesItWithoutAsking()
        {
            var doc = Attached();
            doc.Mock.SetupProperty(d => d.Saved, true);
            var cancel = false;
            _clips.OnBeforeClose(doc.Object, ref cancel);
            Assert.IsFalse(cancel);
            Assert.IsFalse(_clips.HasClips(doc.Object));
        }

        [TestMethod]
        public void HelpersReadPackagesAndTaskErrors()
        {
            Assert.AreEqual(2, Fakes.Call(typeof(ClipManager), "Segments", Fakes.Package("a")));
            Assert.AreEqual(1, Fakes.Call(typeof(ClipManager), "Segments", ClipPackage.FromJson("{\"licenseId\":\"a\",\"title\":\"t\"}")));
            var real = new InvalidOperationException("x");
            Assert.AreSame(real, Fakes.Call(typeof(ClipManager), "Unwrap", new AggregateException(new AggregateException(real))));
        }
    }

    /// <summary>A content control that holds text, and remembers everything written into it.</summary>
    internal sealed class FakeRegion
    {
        public readonly Mock<Word.ContentControl> Control = new Mock<Word.ContentControl>();
        public readonly Mock<Word.Range> Range = new Mock<Word.Range> { DefaultValue = DefaultValue.Mock };
        public readonly List<string> Writes = new List<string>();
        public readonly List<string> Inserted = new List<string>();
        public string Text = "";
        public int Deleted;
        public bool Selected;

        public string Tag { get { return Control.Object.Tag; } }
        public bool Locked { get { return Control.Object.LockContents && Control.Object.LockContentControl; } }

        public FakeRegion(string id, string tag, List<FakeRegion> all,
            Word.WdContentControlLevel level = Word.WdContentControlLevel.wdContentControlLevelInline)
        {
            Range.SetupGet(r => r.Text).Returns(() => Text);
            Range.SetupSet(r => r.Text = It.IsAny<string>()).Callback<string>(t => { Text = t; Writes.Add(t); });
            Range.SetupGet(r => r.Start).Returns(11);
            Range.SetupGet(r => r.End).Returns(20);
            Range.SetupGet(r => r.Duplicate).Returns(Range.Object);
            Range.SetupGet(r => r.WordOpenXML).Returns(() => "<w:body>" + Text + "</w:body>");
            Range.Setup(r => r.Delete(ref It.Ref<object>.IsAny, ref It.Ref<object>.IsAny))
                .Returns(new InvocationFunc(c => { Text = ""; Deleted++; return 0; }));
            Range.Setup(r => r.Select()).Callback(() => Selected = true);
            Range.Setup(r => r.InlineShapes).Returns(Fakes.Collection<Word.InlineShapes>(new List<Word.InlineShape>()));
            Range.Setup(r => r.InsertXML(It.IsAny<string>(), ref It.Ref<object>.IsAny))
                .Callback(new InvocationAction(c => Inserted.Add((string)c.Arguments[0])));

            Control.SetupProperty(c => c.Tag, tag);
            Control.SetupProperty(c => c.Title, "");
            Control.SetupProperty(c => c.LockContents, true);
            Control.SetupProperty(c => c.LockContentControl, true);
            Control.Setup(c => c.ID).Returns(id);
            Control.Setup(c => c.Level).Returns(level);
            Control.Setup(c => c.Range).Returns(Range.Object);
            Control.Setup(c => c.Delete(It.IsAny<bool>())).Callback(() => all.Remove(this));
        }
    }

    /// <summary>A document whose content controls can be written to, added and lost.</summary>
    internal sealed class LiveDocument
    {
        public readonly FakeDocument Doc = new FakeDocument();
        public readonly List<FakeRegion> Regions = new List<FakeRegion>();
        /// <summary>The text of each region at the moment Word was asked to save.</summary>
        public List<string> Saved;

        public Word.Document Object { get { return Doc.Object; } }

        public LiveDocument()
        {
            Doc.Mock.SetupProperty(d => d.Saved, true);
            Doc.Mock.Setup(d => d.Name).Returns("letter.docx");
            Doc.Mock.Setup(d => d.Path).Returns(@"C:\x");
            Doc.Mock.Setup(d => d.Windows).Returns(Fakes.Collection<Word.Windows>(new List<Word.Window>()));
            Doc.Mock.Setup(d => d.SelectContentControlsByTag(It.IsAny<string>())).Returns((string tag) =>
                Fakes.Collection<Word.ContentControls>(Regions.Where(r => r.Tag == tag).Select(r => r.Control.Object).ToList()));
            var controls = Fakes.Collection<Word.ContentControls>(Doc.Regions);
            Mock.Get(controls).Setup(c => c.Add(It.IsAny<Word.WdContentControlType>(), ref It.Ref<object>.IsAny))
                .Returns(new InvocationFunc(call => Add("").Control.Object));
            Doc.Mock.Setup(d => d.ContentControls).Returns(controls);
            Doc.Mock.Setup(d => d.Save()).Callback(() =>
            {
                Saved = Regions.Select(r => r.Text).ToList();
                Doc.Object.Saved = true;
            });
        }

        public FakeRegion Add(string licenseId, Word.WdContentControlLevel level = Word.WdContentControlLevel.wdContentControlLevelInline)
        {
            var region = new FakeRegion("cc" + Regions.Count, licenseId == "" ? "" : ClipManager.TagPrefix + licenseId, Regions, level);
            Regions.Add(region);
            return region;
        }
    }

    [TestClass]
    public class WordOpenClipTests
    {
        private const string Shown = "the secret [Shown to 1234567]";
        private Mock<Word.Application> _app;
        private Mock<Word.Selection> _selection;
        private FakeAgent _agent;
        private ClipManager _clips;
        private LiveDocument _doc;
        private readonly List<string> _messages = new List<string>();
        private DialogResult _answer;
        private Func<string, MessageBoxButtons, MessageBoxIcon, DialogResult> _ask;

        [TestInitialize]
        public void Start()
        {
            _ask = ClipManager.ShowMessage;
            ClipManager.ShowMessage = (text, buttons, icon) => { _messages.Add(text); return _answer; };
            _app = new Mock<Word.Application> { DefaultValue = DefaultValue.Mock };
            _doc = new LiveDocument();
            _selection = new Mock<Word.Selection> { DefaultValue = DefaultValue.Mock };
            _selection.Setup(s => s.Document).Returns(_doc.Object);
            _app.Setup(a => a.Selection).Returns(_selection.Object);
            _app.Setup(a => a.ActiveDocument).Returns(_doc.Object);
            _agent = new FakeAgent();
            _clips = new ClipManager(_app.Object, _agent.Client);
        }

        [TestCleanup]
        public void Stop()
        {
            _clips.Dispose();
            _agent.Dispose();
            ClipManager.ShowMessage = _ask;
        }

        /// <summary>A stored clip with its region, opened.</summary>
        private FakeRegion Open()
        {
            ClipStore.Add(_doc.Object, Fakes.Package("a"));
            var region = _doc.Add("a");
            _clips.Attach(_doc.Object);
            Ui.Until(() => region.Text == Shown, "the clip to show");
            return region;
        }

        private string Listed() { return _clips.Describe(_doc.Object).Single().ToString(); }

        /// <summary>The timer's check, run at once.</summary>
        private void Check() { typeof(ClipManager).GetMethod("CheckSettings", BindingFlags.NonPublic | BindingFlags.Instance).Invoke(_clips, null); }

        [TestMethod]
        public void AStoredClipOpensIntoItsLockedRegionWithTheViewerNumber()
        {
            var region = Open();
            Assert.AreEqual(ClipManager.PlaceholderText + " Plan", region.Writes[0], "the placeholder comes first");
            Assert.IsTrue(region.Locked);
            Assert.IsTrue(_clips.HasVisiblePlaintext(_doc.Object));
            Assert.IsTrue(_doc.Object.Saved, "rendering isn't an edit");
            Assert.AreEqual("\"the secret [Shown to 1234567]\" - Plan".Replace(" [Shown to 1234567]", ""), Listed());
        }

        [TestMethod]
        public void ARefusedClipStaysAPlaceholderThatSaysWhy()
        {
            _agent.Refusal = "access revoked";
            ClipStore.Add(_doc.Object, Fakes.Package("a"));
            var region = _doc.Add("a");
            _clips.Attach(_doc.Object);
            Ui.Until(() => region.Text.EndsWith("access revoked"), "the refusal");
            Assert.IsFalse(_clips.HasVisiblePlaintext(_doc.Object));
            Assert.AreEqual("Plan - hidden: access revoked", Listed());
            Assert.IsTrue(region.Writes.All(w => !w.Contains("secret")));
        }

        [TestMethod]
        public void ARefusedRenewalTakesTheTextBack()
        {
            var region = Open();
            _agent.Refusal = "lease expired";
            _clips.Revalidate(_doc.Object);
            Ui.Until(() => !_clips.HasVisiblePlaintext(_doc.Object), "the revert");
            Assert.AreEqual(ClipManager.PlaceholderText + " Plan - lease expired", region.Text);
            Assert.IsTrue(region.Locked);
        }

        [TestMethod]
        public void NothingIsShownWithoutAViewerNumber()
        {
            _agent.ViewerNumber = null;
            ClipStore.Add(_doc.Object, Fakes.Package("a"));
            var region = _doc.Add("a");
            _clips.Attach(_doc.Object);
            Ui.Until(() => region.Text.Contains("no viewer number"), "the refusal");
            Assert.IsTrue(region.Writes.All(w => !w.Contains("secret")));
        }

        [TestMethod]
        public void NothingIsShownIfAutoRecoverCannotBeHeld()
        {
            _app.Setup(a => a.Options).Throws(new COMException("busy elsewhere"));
            ClipStore.Add(_doc.Object, Fakes.Package("a"));
            var region = _doc.Add("a");
            _clips.Attach(_doc.Object);
            Ui.Until(() => region.Text.Contains("busy elsewhere"), "the refusal");
            Assert.IsTrue(region.Writes.All(w => !w.Contains("secret")));
        }

        [TestMethod]
        public void WordSavesPlaceholdersAndTheScreenShowsTheClipAgain()
        {
            var region = Open();
            _clips.SaveStripped(_doc.Object, false);
            CollectionAssert.AreEqual(new[] { ClipManager.PlaceholderText + " Plan" }, _doc.Saved);
            Assert.AreEqual(Shown, region.Text);
            Assert.IsTrue(_doc.Object.Saved);
        }

        [TestMethod]
        public void PrintingIsBlockedWhileTheTextShows()
        {
            Open();
            var cancel = false;
            _clips.OnBeforePrint(_doc.Object, ref cancel);
            Assert.IsTrue(cancel);
            StringAssert.StartsWith(_messages.Single(), "Printing is blocked");
        }

        [TestMethod]
        public void ClosingWithChangesAsksAndNeverSavesTheText()
        {
            var region = Open();
            _doc.Object.Saved = false;
            var cancel = false;
            _answer = DialogResult.Cancel;
            _clips.OnBeforeClose(_doc.Object, ref cancel);
            Assert.IsTrue(cancel);
            Assert.AreEqual(Shown, region.Text);

            cancel = false;
            _answer = DialogResult.Yes;
            _clips.OnBeforeClose(_doc.Object, ref cancel);
            Assert.IsFalse(cancel);
            CollectionAssert.AreEqual(new[] { ClipManager.PlaceholderText + " Plan" }, _doc.Saved);
            Assert.AreEqual(ClipManager.PlaceholderText + " Plan", region.Text);
            Assert.IsFalse(_clips.HasClips(_doc.Object));
            Ui.Until(() => _agent.Count("close") == 1, "the agent to be told");
        }

        [TestMethod]
        public void ClosingWithoutSavingStillStripsTheText()
        {
            var region = Open();
            _doc.Object.Saved = false;
            _answer = DialogResult.No;
            var cancel = false;
            _clips.OnBeforeClose(_doc.Object, ref cancel);
            Assert.IsFalse(cancel);
            Assert.IsNull(_doc.Saved);
            Assert.AreEqual(ClipManager.PlaceholderText + " Plan", region.Text);
            Assert.IsTrue(_doc.Object.Saved);
        }

        [TestMethod]
        public void ASaveAsThatIsCanceledKeepsTheDocumentOpen()
        {
            Open();
            _doc.Object.Saved = false;
            _doc.Doc.Mock.Setup(d => d.Save()).Throws(new COMException("canceled"));
            _answer = DialogResult.Yes;
            var cancel = false;
            _clips.OnBeforeClose(_doc.Object, ref cancel);
            Assert.IsTrue(cancel);
            Assert.IsTrue(_clips.HasVisiblePlaintext(_doc.Object));
        }

        [TestMethod]
        public void AnAlteredRegionIsWrittenAgain()
        {
            var region = Open();
            region.Text = "tampered";
            Check();
            Assert.AreEqual(Shown, region.Text);
        }

        [TestMethod]
        public void ContentLeftBehindByARemovedRegionIsDeleted()
        {
            var region = Open();
            _doc.Regions.Remove(region); // the box is taken away; its text stays in the document
            region.Control.SetupSet(c => c.Tag = It.IsAny<string>()).Throws(new COMException("gone"));
            region.Range.Setup(r => r.ContentControls).Returns(Fakes.Collection<Word.ContentControls>(new List<Word.ContentControl>()));
            Check();
            Assert.AreEqual(1, region.Deleted);
            Assert.AreEqual("", region.Text);
        }

        [TestMethod]
        public void TextWrittenOutsideItsRegionIsDeletedAndReported()
        {
            var region = Open();
            region.Range.Setup(r => r.ContentControls).Returns(Fakes.Collection<Word.ContentControls>(new List<Word.ContentControl>()));
            var e = Assert.ThrowsException<InvalidOperationException>(() =>
                _clips.KeepInside(_doc.Object, "a", () => region.Control.Object.Tag = "moved"));
            StringAssert.Contains(e.Message, "didn't stay");
            Assert.AreEqual(1, region.Deleted);
        }

        [TestMethod]
        public void AGrantIsRedeemedIntoANewRegion()
        {
            var task = _clips.InsertAsync(Grant());
            Ui.Until(() => _doc.Regions.Count == 1 && _doc.Regions[0].Text == Shown, "the new clip");
            Assert.AreEqual(ClipManager.TagPrefix + "new", _doc.Regions[0].Tag);
            Assert.IsTrue(_doc.Regions[0].Locked);
            Assert.IsTrue(ClipStore.Load(_doc.Object).ContainsKey("new"));
            Assert.IsNotNull(task);

            _clips.InsertCopy("new");
            Assert.AreEqual(2, _doc.Regions.Count);
            Assert.AreEqual(Shown, _doc.Regions[1].Text);
            StringAssert.Contains(Listed(), "(2 copies)");
            Assert.AreEqual(1, _agent.Count("redeem"), "a copy needs no new grant");
            Assert.ThrowsException<InvalidOperationException>(() => _clips.InsertCopy("unknown"));
        }

        [TestMethod]
        public void NothingIsInsertedInsideProtectedContent()
        {
            Open();
            var range = new Mock<Word.Range>();
            range.Setup(r => r.Start).Returns(12);
            range.Setup(r => r.End).Returns(12);
            _selection.Setup(s => s.Range).Returns(range.Object);
            _doc.Doc.Regions.Add(_doc.Regions[0].Control.Object);
            Assert.ThrowsException<InvalidOperationException>(() => { _clips.InsertAsync(Grant()); });
            Assert.ThrowsException<InvalidOperationException>(() => _clips.InsertCopy("a"));
            Assert.AreEqual(0, _agent.Count("redeem"));
        }

        [TestMethod]
        public void RevealSelectsTheClip()
        {
            var region = Open();
            _clips.Reveal(_doc.Object, "a");
            Assert.IsTrue(region.Selected);
            Assert.ThrowsException<InvalidOperationException>(() => _clips.Reveal(_doc.Object, "unknown"));
        }

        [TestMethod]
        public void ALongerClipIsInsertedAsParagraphsOfItsOwn()
        {
            _agent.Text = new[] { "first paragraph", "second paragraph" };
            ClipStore.Add(_doc.Object, Fakes.Package("a"));
            var region = _doc.Add("a", Word.WdContentControlLevel.wdContentControlLevelParagraph);
            // Information is an indexed property, which a setup can't name: every object it asks for is "no".
            region.Range.DefaultValueProvider = new NoObjects();
            _clips.Attach(_doc.Object);
            Ui.Until(() => region.Inserted.Count == 1, "the paragraphs");
            StringAssert.Contains(region.Inserted[0], "second paragraph");
            StringAssert.Contains(region.Inserted[0], "1234567");
            Assert.IsTrue(region.Locked);
        }

        private sealed class NoObjects : LookupOrFallbackDefaultValueProvider
        {
            public NoObjects()
            {
                Register(typeof(object), (type, mock) => false);
            }

            protected override object GetFallbackDefaultValue(Type type, Mock mock)
            {
                return DefaultValueProvider.Mock.GetType().GetMethod("GetDefaultValue", BindingFlags.NonPublic | BindingFlags.Instance)
                    .Invoke(DefaultValueProvider.Mock, new object[] { type, mock });
            }
        }

        private static PendingGrant Grant()
        {
            var from = typeof(PendingGrant).GetMethod("From", BindingFlags.NonPublic | BindingFlags.Static);
            return (PendingGrant)from.Invoke(null, new object[] { new Dictionary<string, object> { { "grantId", "g1" } } });
        }
    }

    [TestClass]
    public class WordRibbonTests
    {
        private Mock<Word.Application> _app;
        private ClipManager _clips;
        private AgentClient _agent;

        [TestInitialize]
        public void Start()
        {
            _app = new Mock<Word.Application> { DefaultValue = DefaultValue.Mock };
            _agent = new AgentClient();
            _clips = new ClipManager(_app.Object, _agent);
            Globals.ThisAddIn = new ThisAddIn { Application = _app.Object, Clips = _clips };
        }

        [TestCleanup]
        public void Stop()
        {
            _clips.Dispose();
            _agent.Dispose();
        }

        private FakeDocument Active(bool withClip, string path)
        {
            var doc = new FakeDocument();
            doc.Mock.Setup(d => d.Path).Returns(path);
            if (withClip) ClipStore.Add(doc.Object, Fakes.Package("a"));
            _clips.Attach(doc.Object);
            _app.Setup(a => a.ActiveDocument).Returns(doc.Object);
            return doc;
        }

        [TestMethod]
        public void SaveIsTakenOverOnlyForAClipDocumentWithNoFile()
        {
            var ribbon = new DrmRibbon();
            var cancel = false;
            Active(false, "");
            ribbon.OnSave(null, ref cancel);
            Assert.IsFalse(cancel);
            Active(true, @"C:\x");
            ribbon.OnSave(null, ref cancel);
            Assert.IsFalse(cancel, "a saved file goes through DocumentBeforeSave");
            var doc = Active(true, "");
            ribbon.OnSave(null, ref cancel);
            Assert.IsTrue(cancel);
            doc.Mock.Verify(d => d.Path);
        }

        [TestMethod]
        public void SaveAsAndItsTabFollowWhetherThereAreClips()
        {
            var ribbon = new DrmRibbon();
            Active(false, @"C:\x");
            var cancel = false;
            ribbon.OnSaveAs(null, ref cancel);
            Assert.IsFalse(cancel);
            Assert.IsTrue(ribbon.GetSaveAsVisible(null));
            Active(true, @"C:\x");
            ribbon.OnSaveAs(null, ref cancel);
            Assert.IsTrue(cancel);
            Assert.IsFalse(ribbon.GetSaveAsVisible(null));
            Assert.IsTrue(ribbon.GetExportVisible(null), "placeholders may be printed");
        }

        [TestMethod]
        public void WithNoDocumentNothingIsBlocked()
        {
            _app.Setup(a => a.ActiveDocument).Throws(new COMException("none"));
            var ribbon = new DrmRibbon();
            var cancel = true;
            ribbon.OnExport(null, ref cancel);
            Assert.IsFalse(cancel);
            Assert.IsTrue(ribbon.GetExportVisible(null));
            Assert.IsTrue(ribbon.GetSaveAsVisible(null));
            ribbon.OnRevalidate(null);
        }

        [TestMethod]
        public void ThePaneButtonShowsThePane()
        {
            new DrmRibbon().OnShowPending(null);
            Assert.AreEqual(1, Globals.ThisAddIn.PaneShown);
        }

        [TestMethod]
        public void CopyingProtectedContentIsBlockedAndSaysSo()
        {
            var messages = new List<string>();
            var ask = ClipManager.ShowMessage;
            ClipManager.ShowMessage = (text, buttons, icon) => { messages.Add(text); return DialogResult.OK; };
            try
            {
                var doc = Active(true, @"C:\x");
                doc.AddRegion(ClipManager.TagPrefix + "a", 11, 20);
                var range = new Mock<Word.Range>();
                range.Setup(r => r.Start).Returns(12);
                range.Setup(r => r.End).Returns(15);
                var selection = new Mock<Word.Selection>();
                selection.Setup(s => s.Document).Returns(doc.Object);
                selection.Setup(s => s.Range).Returns(range.Object);
                _app.Setup(a => a.Selection).Returns(selection.Object);
                var control = new Mock<Mso.IRibbonControl>();
                control.Setup(c => c.Id).Returns("Copy");
                var cancel = false;
                new DrmRibbon().OnCopyCut(control.Object, ref cancel);
                Assert.IsTrue(cancel);
                StringAssert.StartsWith(messages.Single(), "Copy is blocked");
            }
            finally { ClipManager.ShowMessage = ask; }
        }

        [TestMethod]
        public void EveryCallbackTheRibbonNamesExists()
        {
            RibbonXml.Check(new DrmRibbon().GetCustomUI("Microsoft.Word.Document"), typeof(DrmRibbon),
                "Copy", "Cut", "FileSave", "FileSaveAs", "FilePrint", "ScreenClipping");
        }
    }

    /// <summary>Checks ribbon XML against the class that answers it.</summary>
    internal static class RibbonXml
    {
        public static void Check(string xml, Type ribbon, params string[] repurposed)
        {
            var doc = new XmlDocument();
            doc.LoadXml(xml);
            var names = doc.SelectNodes("//@*").Cast<XmlAttribute>()
                .Where(a => a.Name == "onAction" || a.Name == "onLoad" || a.Name == "getVisible");
            foreach (var a in names) Assert.IsNotNull(ribbon.GetMethod(a.Value), a.Value);
            var commands = doc.SelectNodes("//*[local-name()='command']/@idMso").Cast<XmlAttribute>().Select(a => a.Value).ToList();
            foreach (var id in repurposed) CollectionAssert.Contains(commands, id);
        }
    }
}
