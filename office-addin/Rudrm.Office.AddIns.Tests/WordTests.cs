using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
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
