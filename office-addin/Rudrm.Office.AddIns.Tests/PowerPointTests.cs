using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Moq;
using Rudrm.Office;
using Rudrm.PowerPointAddIn;
using Mso = Microsoft.Office.Core;
using PowerPoint = Microsoft.Office.Interop.PowerPoint;

namespace Rudrm.Office.AddIns.Tests
{
    /// <summary>A fake presentation with slides of fake shapes.</summary>
    internal sealed class FakePresentation
    {
        public readonly Mock<PowerPoint.Presentation> Mock = new Mock<PowerPoint.Presentation> { DefaultValue = DefaultValue.Mock };
        public readonly List<Mso.CustomXMLPart> Parts = new List<Mso.CustomXMLPart>();
        public readonly List<PowerPoint.Shape> Shapes = new List<PowerPoint.Shape>();

        public PowerPoint.Presentation Object { get { return Mock.Object; } }

        public FakePresentation()
        {
            var parts = new Mock<Mso.CustomXMLParts>();
            parts.Setup(p => p.SelectByNamespace(ClipStore.Namespace)).Returns(() => Fakes.Collection<Mso.CustomXMLParts>(Parts.ToList()));
            parts.Setup(p => p.Add(It.IsAny<string>(), It.IsAny<object>())).Returns(new InvocationFunc(call =>
            {
                var xml = (string)call.Arguments[0];
                var part = new Mock<Mso.CustomXMLPart>();
                part.Setup(p => p.XML).Returns(xml);
                part.Setup(p => p.Delete()).Callback(() => Parts.Remove(part.Object));
                Parts.Add(part.Object);
                return part.Object;
            }));
            Mock.Setup(p => p.CustomXMLParts).Returns(parts.Object);
            var slide = new Mock<PowerPoint.Slide>();
            slide.Setup(s => s.Shapes).Returns(Fakes.Collection<PowerPoint.Shapes>(Shapes));
            var slides = Fakes.Collection<PowerPoint.Slides>(new List<PowerPoint.Slide> { slide.Object });
            Mock.Setup(p => p.Slides).Returns(slides);
            Mock.SetupProperty(p => p.Saved);
        }

        /// <summary>A shape with the given tags and, unless a group, a text box holding text.</summary>
        public static Mock<PowerPoint.Shape> Shape(Dictionary<string, string> tags, List<PowerPoint.Shape> group = null, string text = "")
        {
            var shape = new Mock<PowerPoint.Shape> { DefaultValue = DefaultValue.Mock };
            var fakeTags = new Mock<PowerPoint.Tags>();
            fakeTags.Setup(t => t[It.IsAny<string>()]).Returns((string name) => tags.ContainsKey(name) ? tags[name] : "");
            shape.Setup(s => s.Tags).Returns(fakeTags.Object);
            shape.Setup(s => s.Type).Returns(group == null ? Mso.MsoShapeType.msoTextBox : Mso.MsoShapeType.msoGroup);
            if (group != null)
            {
                var items = Fakes.Collection<PowerPoint.GroupShapes>(group);
                shape.Setup(s => s.GroupItems).Returns(items);
            }
            shape.Setup(s => s.HasTextFrame).Returns(group == null ? Mso.MsoTriState.msoTrue : Mso.MsoTriState.msoFalse);
            var range = new Mock<PowerPoint.TextRange> { DefaultValue = DefaultValue.Mock };
            range.SetupProperty(r => r.Text, text);
            var frame = new Mock<PowerPoint.TextFrame> { DefaultValue = DefaultValue.Mock };
            frame.Setup(f => f.TextRange).Returns(range.Object);
            shape.Setup(s => s.TextFrame).Returns(frame.Object);
            return shape;
        }

        public static Mock<PowerPoint.Shape> Region(string licenseId, string text = "")
        {
            return Shape(new Dictionary<string, string> { { ClipManager.TagName, licenseId } }, null, text);
        }
    }

    [TestClass]
    public class PowerPointClipStoreTests
    {
        [TestMethod]
        public void StoredClipsAreReadBackAndReplacedByLicense()
        {
            var pres = new FakePresentation();
            Assert.AreEqual(0, ClipStore.Load(pres.Object).Count);
            ClipStore.Add(pres.Object, Fakes.Package("a", "Old"));
            ClipStore.Add(pres.Object, Fakes.Package("b"));
            ClipStore.Add(pres.Object, Fakes.Package("a", "New"));
            var stored = ClipStore.Load(pres.Object);
            Assert.AreEqual(1, pres.Parts.Count);
            Assert.AreEqual(2, stored.Count);
            Assert.AreEqual("New", stored["a"].Title);
        }
    }

    [TestClass]
    public class PowerPointClipManagerTests
    {
        private ClipManager _clips;
        private AgentClient _agent;

        [TestInitialize]
        public void Start()
        {
            var app = new Mock<PowerPoint.Application> { DefaultValue = DefaultValue.Mock };
            _agent = new AgentClient();
            _clips = new ClipManager(app.Object, _agent);
        }

        [TestCleanup]
        public void Stop()
        {
            _clips.Dispose();
            _agent.Dispose();
        }

        private FakePresentation Attached(params PowerPoint.Shape[] shapes)
        {
            var pres = new FakePresentation();
            pres.Shapes.AddRange(shapes);
            ClipStore.Add(pres.Object, Fakes.Package("a"));
            _clips.Attach(pres.Object);
            return pres;
        }

        private static PowerPoint.Selection Shapes(PowerPoint.PpSelectionType type, params PowerPoint.Shape[] shapes)
        {
            var range = Fakes.Collection<PowerPoint.ShapeRange>(shapes.ToList());
            var selection = new Mock<PowerPoint.Selection>();
            selection.Setup(s => s.Type).Returns(type);
            selection.Setup(s => s.ShapeRange).Returns(range);
            return selection.Object;
        }

        [TestMethod]
        public void AttachWritesThePlaceholderAndLeavesThePresentationUnchanged()
        {
            var region = FakePresentation.Region("a", "whatever was saved");
            var pres = new FakePresentation();
            pres.Shapes.Add(region.Object);
            pres.Object.Saved = Mso.MsoTriState.msoTrue;
            ClipStore.Add(pres.Object, Fakes.Package("a", "Plan"));
            _clips.Attach(pres.Object);
            Assert.AreEqual(ClipManager.PlaceholderText + " Plan", region.Object.TextFrame.TextRange.Text);
            Assert.AreEqual(Mso.MsoTriState.msoTrue, pres.Object.Saved);
            Assert.IsTrue(_clips.HasClips(pres.Object));
            Assert.IsFalse(_clips.HasVisiblePlaintext(pres.Object));
        }

        [TestMethod]
        public void CopyIsBlockedForARegionEvenInsideAGroup()
        {
            var region = FakePresentation.Region("a").Object;
            var group = FakePresentation.Shape(new Dictionary<string, string>(), new List<PowerPoint.Shape> { region }).Object;
            var other = FakePresentation.Shape(new Dictionary<string, string>()).Object;
            var shapes = PowerPoint.PpSelectionType.ppSelectionShapes;
            Assert.IsTrue(_clips.SelectionTouchesProtected(Shapes(shapes, other, group)));
            Assert.IsTrue(_clips.SelectionTouchesProtected(Shapes(PowerPoint.PpSelectionType.ppSelectionText, region)));
            Assert.IsFalse(_clips.SelectionTouchesProtected(Shapes(shapes, other)));
            Assert.IsFalse(_clips.SelectionTouchesProtected(Shapes(PowerPoint.PpSelectionType.ppSelectionNone, region)));
            Assert.IsFalse(_clips.SelectionTouchesProtected(null));
        }

        [TestMethod]
        public void CopyIsBlockedForASlideThatHoldsARegion()
        {
            var shapes = new List<PowerPoint.Shape> { FakePresentation.Region("a").Object };
            var slide = new Mock<PowerPoint.Slide>();
            slide.Setup(s => s.Shapes).Returns(Fakes.Collection<PowerPoint.Shapes>(shapes));
            var range = Fakes.Collection<PowerPoint.SlideRange>(new List<PowerPoint.Slide> { slide.Object });
            var selection = new Mock<PowerPoint.Selection>();
            selection.Setup(s => s.Type).Returns(PowerPoint.PpSelectionType.ppSelectionSlides);
            selection.Setup(s => s.SlideRange).Returns(range);
            Assert.IsTrue(_clips.SelectionTouchesProtected(selection.Object));
            shapes.Clear();
            Assert.IsFalse(_clips.SelectionTouchesProtected(selection.Object));
        }

        [TestMethod]
        public void PowerPointsOwnSaveIsCancelledOnlyWithClips()
        {
            var cancel = false;
            _clips.OnBeforeSave(new FakePresentation().Object, ref cancel);
            Assert.IsFalse(cancel);
            _clips.OnBeforeSave(Attached().Object, ref cancel);
            Assert.IsTrue(cancel);
        }

        [TestMethod]
        public void SaveStrippedSavesAPlaceholderToTheGivenPath()
        {
            var region = FakePresentation.Region("a");
            var pres = Attached(region.Object);
            region.Object.TextFrame.TextRange.Text = "typed over";
            string saved = null;
            pres.Mock.Setup(p => p.SaveAs(It.IsAny<string>(), It.IsAny<PowerPoint.PpSaveAsFileType>(), It.IsAny<Mso.MsoTriState>()))
                .Callback(() => saved = region.Object.TextFrame.TextRange.Text);
            _clips.SaveStripped(pres.Object, false, @"C:\x\a.pptx");
            Assert.IsNotNull(saved, "SaveAs was called");
            StringAssert.StartsWith(saved, ClipManager.PlaceholderText);
        }

        [TestMethod]
        public void DetachForgetsThePresentation()
        {
            var pres = Attached();
            _clips.Detach(pres.Object);
            Assert.IsFalse(_clips.HasClips(pres.Object));
        }

        [TestMethod]
        public void TextsCompareWhateverTheirLineEndings()
        {
            var normal = typeof(ClipManager);
            Assert.AreEqual("a\rb", Fakes.Call(normal, "Normalize", "a\r\nb\n"));
            Assert.AreEqual("a\rb", Fakes.Call(normal, "Normalize", "a\nb\r\r"));
            Assert.AreEqual("", Fakes.Call(normal, "Normalize", new object[] { null }));
            Assert.AreEqual(ClipManager.PlaceholderText + " Plan", Fakes.Call(normal, "Placeholder", Fakes.Package("a"), null));
            Assert.AreEqual(ClipManager.PlaceholderText + " Plan - revoked", Fakes.Call(normal, "Placeholder", Fakes.Package("a"), "revoked"));
        }

        [TestMethod]
        public void RegionsAreTheTaggedTextShapesOfTheLicense()
        {
            var mine = FakePresentation.Region("a").Object;
            var theirs = FakePresentation.Region("b").Object;
            var picture = FakePresentation.Shape(new Dictionary<string, string> { { ClipManager.PicTag, "a" }, { "RUDRM-PICIDX", "1" } }).Object;
            var pres = new FakePresentation();
            pres.Shapes.AddRange(new[] { mine, theirs, picture });
            var regions = (List<PowerPoint.Shape>)Fakes.Call(typeof(ClipManager), "Regions", pres.Object, "a");
            CollectionAssert.AreEqual(new[] { mine }, regions);
            var all = (List<PowerPoint.Shape>)Fakes.Call(typeof(ClipManager), "AllRegions", pres.Object);
            CollectionAssert.AreEqual(new[] { mine, theirs }, all);
            var slots = (List<PowerPoint.Shape>)Fakes.Call(typeof(ClipManager), "PicSlots", pres.Object, null);
            CollectionAssert.AreEqual(new[] { picture }, slots);
            Assert.AreEqual(1, Fakes.Call(typeof(ClipManager), "SlotIndex", picture));
        }

        [TestMethod]
        public void TakingTheNumberAwayDeletesItsRing()
        {
            var side = FakePresentation.Shape(new Dictionary<string, string> { { "RUDRM-RING", "a" } });
            var pres = new FakePresentation();
            pres.Shapes.Add(side.Object);
            Fakes.Call(typeof(ClipManager), "WriteRings", pres.Object, "a", null);
            side.Verify(s => s.Delete(), Times.Once());
        }
    }

    [TestClass]
    public class PowerPointRibbonTests
    {
        private int _asked;
        private Mock<PowerPoint.Application> _app;
        private ClipManager _clips;
        private AgentClient _agent;

        [TestInitialize]
        public void Start()
        {
            _app = new Mock<PowerPoint.Application> { DefaultValue = DefaultValue.Mock };
            _agent = new AgentClient();
            _clips = new ClipManager(_app.Object, _agent);
            _clips.PickSaveFile = name => { _asked++; return null; }; // as if the dialog was canceled
            Globals.ThisAddIn = new ThisAddIn { Application = _app.Object, Clips = _clips };
        }

        [TestCleanup]
        public void Stop()
        {
            _clips.Dispose();
            _agent.Dispose();
        }

        private void Active(bool withClip, string path)
        {
            var pres = new FakePresentation();
            pres.Mock.Setup(p => p.Path).Returns(path);
            if (withClip) ClipStore.Add(pres.Object, Fakes.Package("a"));
            _clips.Attach(pres.Object);
            _app.Setup(a => a.ActivePresentation).Returns(pres.Object);
        }

        [TestMethod]
        public void SavingFollowsWhetherThereAreClipsAndAFile()
        {
            var ribbon = new DrmRibbon();
            var cancel = false;
            Active(true, @"C:\x");
            ribbon.OnSave(null, ref cancel);
            Assert.IsFalse(cancel);
            ribbon.OnSaveAs(null, ref cancel);
            Assert.IsTrue(cancel);
            Assert.IsFalse(ribbon.GetSaveAsVisible(null));
            Assert.IsTrue(ribbon.GetExportVisible(null));
            Active(true, "");
            ribbon.OnSave(null, ref cancel);
            Assert.IsTrue(cancel);
            Active(false, "");
            ribbon.OnSave(null, ref cancel);
            Assert.IsFalse(cancel);
            Assert.AreEqual(2, _asked, "one dialog for Save As, one for saving a new file");
        }

        [TestMethod]
        public void WithNoPresentationNothingIsBlocked()
        {
            _app.Setup(a => a.ActivePresentation).Throws(new COMException("none"));
            var ribbon = new DrmRibbon();
            var cancel = true;
            ribbon.OnExport(null, ref cancel);
            Assert.IsFalse(cancel);
            Assert.IsTrue(ribbon.GetExportVisible(null));
            Assert.IsTrue(ribbon.GetSaveAsVisible(null));
        }

        [TestMethod]
        public void EveryCallbackTheRibbonNamesExists()
        {
            RibbonXml.Check(new DrmRibbon().GetCustomUI("Microsoft.PowerPoint.Presentation"), typeof(DrmRibbon),
                "Copy", "Cut", "FileSave", "FileSaveAs", "FilePrint", "ScreenClipping");
        }
    }
}
