using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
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

    /// <summary>A slide whose shapes can be added, written, moved and deleted.</summary>
    internal sealed class LiveSlide
    {
        public readonly FakePresentation Pres = new FakePresentation();
        public readonly List<FakeShape> Shapes = new List<FakeShape>();
        public readonly Mock<PowerPoint.Slide> Slide = new Mock<PowerPoint.Slide> { DefaultValue = DefaultValue.Mock };
        /// <summary>The bytes of every file a picture was inserted from, and the files.</summary>
        public readonly List<byte[]> PictureBytes = new List<byte[]>();
        public readonly List<string> PictureFiles = new List<string>();
        /// <summary>What an inserted picture turns out to be.</summary>
        public Mso.MsoShapeType Inserted = Mso.MsoShapeType.msoPicture;
        /// <summary>Set to make inserting a picture fail.</summary>
        public Exception PictureFailure;
        /// <summary>The shapes last asked for by number, to be selected.</summary>
        public readonly Mock<PowerPoint.ShapeRange> Chosen = new Mock<PowerPoint.ShapeRange>();
        private int _ids;

        public PowerPoint.Presentation Object { get { return Pres.Object; } }

        public LiveSlide()
        {
            var shapes = Fakes.Collection<PowerPoint.Shapes>(Pres.Shapes);
            var add = Mock.Get(shapes);
            add.Setup(s => s.AddTextbox(It.IsAny<Mso.MsoTextOrientation>(), It.IsAny<float>(), It.IsAny<float>(), It.IsAny<float>(), It.IsAny<float>()))
                .Returns((Mso.MsoTextOrientation o, float l, float t, float w, float h) => Add(Mso.MsoShapeType.msoTextBox, l, t, w, h).Object);
            add.Setup(s => s.AddShape(It.IsAny<Mso.MsoAutoShapeType>(), It.IsAny<float>(), It.IsAny<float>(), It.IsAny<float>(), It.IsAny<float>()))
                .Returns((Mso.MsoAutoShapeType a, float l, float t, float w, float h) => Add(Mso.MsoShapeType.msoAutoShape, l, t, w, h).Object);
            add.Setup(s => s.AddPicture(It.IsAny<string>(), It.IsAny<Mso.MsoTriState>(), It.IsAny<Mso.MsoTriState>(),
                    It.IsAny<float>(), It.IsAny<float>(), It.IsAny<float>(), It.IsAny<float>()))
                .Returns((string path, Mso.MsoTriState link, Mso.MsoTriState save, float l, float t, float w, float h) =>
                {
                    if (PictureFailure != null) throw PictureFailure;
                    PictureFiles.Add(path);
                    PictureBytes.Add(File.ReadAllBytes(path));
                    return Add(Inserted, l, t, w, h).Object;
                });
            add.Setup(s => s.Range(It.IsAny<object>())).Returns(Chosen.Object);
            Slide.Setup(s => s.Shapes).Returns(shapes);
            var slides = Fakes.Collection<PowerPoint.Slides>(new List<PowerPoint.Slide> { Slide.Object });
            Pres.Mock.Setup(p => p.Slides).Returns(slides);
            Pres.Mock.Setup(p => p.PageSetup.SlideWidth).Returns(960f);
            Pres.Mock.Setup(p => p.PageSetup.SlideHeight).Returns(540f);
            Pres.Mock.Setup(p => p.Name).Returns("deck.pptx");
            Pres.Mock.Setup(p => p.Path).Returns(@"C:\x");
            Pres.Object.Saved = Mso.MsoTriState.msoTrue;
        }

        public FakeShape Add(Mso.MsoShapeType type, float left = 0, float top = 0, float width = 100, float height = 50)
        {
            var shape = new FakeShape(++_ids, type, this);
            shape.Object.Left = left;
            shape.Object.Top = top;
            shape.Object.Width = width;
            shape.Object.Height = height;
            Shapes.Add(shape);
            Pres.Shapes.Add(shape.Object);
            return shape;
        }

        public FakeShape Region(string licenseId)
        {
            var shape = Add(Mso.MsoShapeType.msoTextBox, 80, 100, 700, 100);
            shape.Tags[ClipManager.TagName] = licenseId;
            return shape;
        }

        public List<FakeShape> Tagged(string tag) { return Shapes.Where(s => s.Tags.ContainsKey(tag)).ToList(); }
        public List<FakeShape> Rings { get { return Tagged("RUDRM-RING"); } }
        public List<FakeShape> Pictures { get { return Shapes.Where(s => s.Object.Type == Mso.MsoShapeType.msoPicture).ToList(); } }
    }

    internal sealed class FakeShape
    {
        public readonly Mock<PowerPoint.Shape> Mock = new Mock<PowerPoint.Shape> { DefaultValue = DefaultValue.Mock };
        public readonly Dictionary<string, string> Tags = new Dictionary<string, string>();
        public PowerPoint.Shape Object { get { return Mock.Object; } }
        public string Text { get { return Object.TextFrame.TextRange.Text; } set { Object.TextFrame.TextRange.Text = value; } }

        public FakeShape(int id, Mso.MsoShapeType type, LiveSlide on)
        {
            var tags = new Mock<PowerPoint.Tags>();
            tags.Setup(t => t[It.IsAny<string>()]).Returns((string name) => Tags.ContainsKey(name) ? Tags[name] : "");
            tags.Setup(t => t.Add(It.IsAny<string>(), It.IsAny<string>())).Callback((string name, string value) => Tags[name] = value);
            tags.Setup(t => t.Delete(It.IsAny<string>())).Callback((string name) => Tags.Remove(name));
            var range = new Mock<PowerPoint.TextRange> { DefaultValue = DefaultValue.Mock };
            range.SetupProperty(r => r.Text, "");
            var frame = new Mock<PowerPoint.TextFrame> { DefaultValue = DefaultValue.Mock };
            frame.Setup(f => f.TextRange).Returns(range.Object);
            Mock.Setup(s => s.Tags).Returns(tags.Object);
            Mock.Setup(s => s.TextFrame).Returns(frame.Object);
            Mock.Setup(s => s.Type).Returns(type);
            Mock.Setup(s => s.Id).Returns(id);
            Mock.Setup(s => s.Parent).Returns(() => on.Slide.Object);
            Mock.Setup(s => s.HasTextFrame).Returns(type == Mso.MsoShapeType.msoPicture ? Mso.MsoTriState.msoFalse : Mso.MsoTriState.msoTrue);
            Mock.SetupProperty(s => s.Left);
            Mock.SetupProperty(s => s.Top);
            Mock.SetupProperty(s => s.Width);
            Mock.SetupProperty(s => s.Height);
            Mock.Setup(s => s.Delete()).Callback(() => { on.Shapes.Remove(this); on.Pres.Shapes.Remove(Object); });
        }
    }

    [TestClass]
    public class PowerPointOpenClipTests
    {
        private const string Shown = "the secret";
        private Mock<PowerPoint.Application> _app;
        private FakeAgent _agent;
        private ClipManager _clips;
        private LiveSlide _slide;
        private readonly List<PowerPoint.Presentation> _open = new List<PowerPoint.Presentation>();
        private readonly List<string> _messages = new List<string>();
        private DialogResult _answer;
        private Func<string, MessageBoxButtons, MessageBoxIcon, DialogResult> _ask;
        /// <summary>The slide as it was when PowerPoint was asked to save it.</summary>
        private string _savedText;
        private int _savedPictures, _savedRings;

        [TestInitialize]
        public void Start()
        {
            _ask = ClipManager.ShowMessage;
            ClipManager.ShowMessage = (text, buttons, icon) => { _messages.Add(text); return _answer; };
            _slide = new LiveSlide();
            _slide.Pres.Mock.Setup(p => p.Save()).Callback(() =>
            {
                _savedText = string.Join("|", _slide.Tagged(ClipManager.TagName).Select(s => s.Text));
                _savedPictures = _slide.Pictures.Count;
                _savedRings = _slide.Rings.Count;
                _slide.Object.Saved = Mso.MsoTriState.msoTrue;
            });
            _app = new Mock<PowerPoint.Application> { DefaultValue = DefaultValue.Mock };
            _open.Add(_slide.Object);
            var all = Fakes.Collection<PowerPoint.Presentations>(_open);
            _app.Setup(a => a.Presentations).Returns(all);
            _app.Setup(a => a.ActiveWindow.Presentation).Returns(_slide.Object);
            _app.Setup(a => a.ActiveWindow.View.Slide).Returns(_slide.Slide.Object);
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

        private static byte[] Png()
        {
            using (var bitmap = new System.Drawing.Bitmap(8, 4))
            using (var bytes = new System.IO.MemoryStream())
            {
                bitmap.Save(bytes, System.Drawing.Imaging.ImageFormat.Png);
                return bytes.ToArray();
            }
        }

        /// <summary>A stored clip with its region, opened.</summary>
        private FakeShape Open()
        {
            ClipStore.Add(_slide.Object, Fakes.Package("a"));
            var region = _slide.Region("a");
            _clips.Attach(_slide.Object);
            Ui.Until(() => _clips.HasVisiblePlaintext(_slide.Object), "the clip to show");
            return region;
        }

        /// <summary>Picture files are locked to the user with Windows' permissions, which Mono lacks.</summary>
        private static void NeedsWindows()
        {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT) Assert.Inconclusive("pictures need Windows");
        }

        /// <summary>A grant redeemed into a new region, with or without a picture.</summary>
        private FakeShape Insert(bool picture = false)
        {
            if (picture) NeedsWindows();
            _agent.Picture = picture ? Png() : null;
            var from = typeof(PendingGrant).GetMethod("From", BindingFlags.NonPublic | BindingFlags.Static);
            _clips.InsertAsync((PendingGrant)from.Invoke(null, new object[] { new Dictionary<string, object> { { "grantId", "g1" } } }));
            Ui.Until(() => _clips.HasVisiblePlaintext(_slide.Object), "the new clip");
            return _slide.Tagged(ClipManager.TagName).Single();
        }

        /// <summary>The timer's guard, run at once.</summary>
        private void Guard() { typeof(ClipManager).GetMethod("Guard", BindingFlags.NonPublic | BindingFlags.Instance).Invoke(_clips, null); }

        [TestMethod]
        public void AStoredClipOpensWithTheViewerNumberOnAllFourSides()
        {
            var region = Open();
            Assert.AreEqual(Shown, region.Text);
            Assert.AreEqual(4, _slide.Rings.Count);
            Assert.IsTrue(_slide.Rings.All(r => r.Text.Contains("1234567")));
            Assert.AreEqual(Mso.MsoTriState.msoTrue, _slide.Object.Saved, "rendering isn't an edit");
            Assert.AreEqual("\"the secret\" - Plan", _clips.Describe(_slide.Object).First().ToString());
        }

        [TestMethod]
        public void ARedeemedClipIsStoredAndShown()
        {
            var region = Insert();
            Assert.AreEqual(Shown, region.Text);
            Assert.IsTrue(ClipStore.Load(_slide.Object).ContainsKey("new"));
            Assert.AreEqual(4, _slide.Rings.Count);
        }

        [TestMethod]
        public void ARedeemedClipGetsItsPictureAndLeavesNoFileBehind()
        {
            var region = Insert(true);
            var picture = _slide.Pictures.Single();
            Assert.AreEqual("new", picture.Tags[ClipManager.PicTag]);
            Assert.IsTrue(picture.Object.Top > region.Object.Top + region.Object.Height - 1, "under the text");
            Assert.IsTrue(_slide.PictureBytes.Single().Length > 0);
            Assert.IsFalse(System.IO.File.Exists(_slide.PictureFiles.Single()), "the plaintext file is gone");
        }

        [TestMethod]
        public void APictureThatWasOnlyLinkedIsNotShown()
        {
            NeedsWindows();
            _slide.Inserted = Mso.MsoShapeType.msoLinkedPicture;
            _agent.Picture = Png();
            ClipStore.Add(_slide.Object, Fakes.Package("a"));
            var region = _slide.Region("a");
            region.Tags["RUDRM-PICS"] = "1";
            _clips.Attach(_slide.Object);
            Ui.Until(() => region.Text.Contains("not embedded"), "the refusal");
            Assert.IsFalse(_clips.HasVisiblePlaintext(_slide.Object));
            Assert.AreEqual(0, _slide.Shapes.Count(x => x.Object.Type == Mso.MsoShapeType.msoLinkedPicture));
        }

        [TestMethod]
        public void NoTextStaysWhenAPictureCannotBeWritten()
        {
            NeedsWindows();
            _slide.PictureFailure = new IOException("disk full");
            _agent.Picture = Png();
            ClipStore.Add(_slide.Object, Fakes.Package("a"));
            var region = _slide.Region("a");
            region.Tags["RUDRM-PICS"] = "1";
            _clips.Attach(_slide.Object);
            Ui.Until(() => region.Text.Contains("disk full") || _messages.Count > 0, "the refusal");
            Assert.AreEqual(ClipManager.PlaceholderText + " Plan - could not render: disk full", region.Text);
            Assert.AreEqual(0, _slide.Rings.Count);
        }

        [TestMethod]
        public void ARefusedRenewalTakesTheTextAndNumbersBack()
        {
            var region = Insert();
            _agent.Refusal = "access revoked";
            _clips.Revalidate(_slide.Object);
            Ui.Until(() => !_clips.HasVisiblePlaintext(_slide.Object), "the revert");
            Assert.AreEqual(ClipManager.PlaceholderText + " Fresh - access revoked", region.Text);
            Assert.AreEqual(0, _slide.Rings.Count);
        }

        [TestMethod]
        public void ARefusedRenewalTakesPicturesBackToo()
        {
            Insert(true);
            _agent.Refusal = "access revoked";
            _clips.Revalidate(_slide.Object);
            Ui.Until(() => !_clips.HasVisiblePlaintext(_slide.Object), "the revert");
            Assert.AreEqual(0, _slide.Pictures.Count);
            Assert.AreEqual(1, _slide.Tagged(ClipManager.PicTag).Count, "a grey box keeps the picture's place");
        }

        [TestMethod]
        public void TheSavedFileHoldsNoTextOrNumber()
        {
            var region = Insert();
            Assert.IsTrue(_clips.SaveStripped(_slide.Object, false, null));
            Assert.AreEqual(ClipManager.PlaceholderText + " Fresh", _savedText);
            Assert.AreEqual(0, _savedRings);
            Assert.AreEqual(Shown, region.Text);
            Assert.AreEqual(4, _slide.Rings.Count);
            Assert.AreEqual(Mso.MsoTriState.msoTrue, _slide.Object.Saved);
        }

        [TestMethod]
        public void TheSavedFileHoldsNoPicture()
        {
            Insert(true);
            Assert.IsTrue(_clips.SaveStripped(_slide.Object, false, null));
            Assert.AreEqual(0, _savedPictures);
            Assert.AreEqual(1, _slide.Pictures.Count, "back on the slide afterwards");
        }

        [TestMethod]
        public void AFailedSaveSaysSoAndKeepsTheClip()
        {
            var region = Open();
            _slide.Pres.Mock.Setup(p => p.Save()).Throws(new COMException("disk full"));
            Assert.IsFalse(_clips.SaveStripped(_slide.Object, false, null));
            StringAssert.Contains(_messages.Single(), "disk full");
            Assert.AreEqual(Shown, region.Text);
        }

        [TestMethod]
        public void ClosingWithChangesAsksAndNeverSavesTheText()
        {
            var region = Open();
            _slide.Object.Saved = Mso.MsoTriState.msoFalse;
            _answer = DialogResult.Cancel;
            var cancel = false;
            _clips.OnBeforeClose(_slide.Object, ref cancel);
            Assert.IsTrue(cancel);
            Assert.AreEqual(Shown, region.Text);

            cancel = false;
            _answer = DialogResult.Yes;
            _clips.OnBeforeClose(_slide.Object, ref cancel);
            Assert.IsFalse(cancel);
            Assert.AreEqual(ClipManager.PlaceholderText + " Plan", _savedText);
            Assert.AreEqual(ClipManager.PlaceholderText + " Plan", region.Text);
            Assert.IsFalse(_clips.HasClips(_slide.Object));
            Ui.Until(() => _agent.Count("close") == 1, "the agent to be told");
        }

        [TestMethod]
        public void ClosingWithoutSavingStillStripsTheText()
        {
            var region = Open();
            _slide.Object.Saved = Mso.MsoTriState.msoFalse;
            _answer = DialogResult.No;
            var cancel = false;
            _clips.OnBeforeClose(_slide.Object, ref cancel);
            Assert.IsFalse(cancel);
            Assert.IsNull(_savedText);
            Assert.AreEqual(ClipManager.PlaceholderText + " Plan", region.Text);
            Assert.AreEqual(0, _slide.Rings.Count);
        }

        [TestMethod]
        public void TheGuardPutsBackWhatWasEditedOrRemoved()
        {
            var region = Insert();
            region.Text = "typed over";
            _slide.Rings[0].Object.Delete();
            Guard();
            Assert.AreEqual(Shown, region.Text);
            Assert.AreEqual(4, _slide.Rings.Count);
        }

        [TestMethod]
        public void TheGuardBlanksARegionPastedIntoAnotherPresentation()
        {
            Open();
            var other = new LiveSlide();
            var text = other.Region("a");
            text.Text = Shown;
            var picture = other.Add(Mso.MsoShapeType.msoPicture);
            picture.Tags[ClipManager.PicTag] = "a";
            picture.Tags["RUDRM-PICHASH"] = "abc";
            _open.Add(other.Object);
            Guard();
            Assert.AreEqual(ClipManager.PlaceholderText, text.Text);
            Assert.AreEqual(0, other.Pictures.Count);
        }

        [TestMethod]
        public void ACopyNeedsNoNewGrantAndCanBeRevealed()
        {
            Insert();
            _clips.InsertCopy("new");
            var regions = _slide.Tagged(ClipManager.TagName);
            Assert.AreEqual(2, regions.Count);
            Assert.IsTrue(regions.All(r => r.Text == Shown));
            Assert.AreEqual(8, _slide.Rings.Count);
            Assert.AreEqual(1, _agent.Count("redeem"));
            StringAssert.Contains(_clips.Describe(_slide.Object).First().ToString(), "(2 copies)");
            _clips.Reveal(_slide.Object, "new");
            _app.Verify(a => a.ActiveWindow.View.GotoSlide(It.IsAny<int>()));
            _slide.Chosen.Verify(r => r.Select(It.IsAny<Mso.MsoTriState>()));
            Assert.ThrowsException<InvalidOperationException>(() => _clips.InsertCopy("unknown"));
            Assert.ThrowsException<InvalidOperationException>(() => _clips.Reveal(_slide.Object, "unknown"));
        }

        [TestMethod]
        public void NothingIsInsertedWithoutASlideInView()
        {
            _app.Setup(a => a.ActiveWindow).Throws(new COMException("no window"));
            Assert.ThrowsException<InvalidOperationException>(() => { _clips.InsertAsync(null); });
            Assert.ThrowsException<InvalidOperationException>(() => _clips.InsertCopy("a"));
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
        public void CopyingAndPrintingProtectedContentAreBlockedAndSaySo()
        {
            var messages = new List<string>();
            var ask = ClipManager.ShowMessage;
            ClipManager.ShowMessage = (text, buttons, icon) => { messages.Add(text); return DialogResult.OK; };
            try
            {
                var shapes = Fakes.Collection<PowerPoint.ShapeRange>(new List<PowerPoint.Shape> { FakePresentation.Region("a").Object });
                var selection = new Mock<PowerPoint.Selection>();
                selection.Setup(s => s.Type).Returns(PowerPoint.PpSelectionType.ppSelectionShapes);
                selection.Setup(s => s.ShapeRange).Returns(shapes);
                _app.Setup(a => a.ActiveWindow.Selection).Returns(selection.Object);
                var control = new Mock<Mso.IRibbonControl>();
                control.Setup(c => c.Id).Returns("Cut");
                var cancel = false;
                new DrmRibbon().OnCopyCut(control.Object, ref cancel);
                Assert.IsTrue(cancel);
                StringAssert.StartsWith(messages.Single(), "Cut is blocked");
            }
            finally { ClipManager.ShowMessage = ask; }
        }

        [TestMethod]
        public void EveryCallbackTheRibbonNamesExists()
        {
            RibbonXml.Check(new DrmRibbon().GetCustomUI("Microsoft.PowerPoint.Presentation"), typeof(DrmRibbon),
                "Copy", "Cut", "FileSave", "FileSaveAs", "FilePrint", "ScreenClipping");
        }
    }
}
