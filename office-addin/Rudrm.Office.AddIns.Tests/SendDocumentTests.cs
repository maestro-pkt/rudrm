// "Send to RUDRM" (Rudrm.Word/SendDocument.cs) with Word mocked and the agent faked.
using System.Collections.Generic;
using System.Windows.Forms;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Moq;
using Rudrm.WordAddIn;
using Word = Microsoft.Office.Interop.Word;

namespace Rudrm.Office.AddIns.Tests
{
    [TestClass]
    public class SendDocumentTests
    {
        private FakeAgent _agent;
        private Control _ui;
        private readonly List<string> _asked = new List<string>();
        private readonly List<string> _told = new List<string>();
        private readonly List<string> _opened = new List<string>();
        private bool _agree = true;

        [TestInitialize]
        public void Start()
        {
            _agent = new FakeAgent();
            _ui = new Control();
            _ui.CreateControl();
        }

        [TestCleanup]
        public void Stop()
        {
            _agent.Dispose();
            _ui.Dispose();
        }

        private static Word.Document Document(string body, string name = "Quarterly plan.docx")
        {
            var content = new Mock<Word.Range>();
            content.Setup(r => r.WordOpenXML).Returns(
                "<pkg:package xmlns:pkg=\"http://schemas.microsoft.com/office/2006/xmlPackage\"><pkg:part pkg:name=\"/word/document.xml\"><pkg:xmlData>" +
                "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>" + body + "</w:body></w:document>" +
                "</pkg:xmlData></pkg:part></pkg:package>");
            var doc = new Mock<Word.Document> { DefaultValue = DefaultValue.Mock };
            doc.Setup(d => d.Content).Returns(content.Object);
            doc.Setup(d => d.Name).Returns(name);
            return doc.Object;
        }

        private const string Hello = "<w:p><w:r><w:t>Hello</w:t></w:r></w:p>";

        private void Send(Word.Document doc)
        {
            var task = new SendDocument(_agent.Client, _ui, q => { _asked.Add(q); return _agree; }, _told.Add, _opened.Add).Run(doc);
            Ui.Until(() => task.IsCompleted, "the send");
            task.GetAwaiter().GetResult();
        }

        [TestMethod]
        public void ItAsksSendsAndOpensTheConsolePage()
        {
            Send(Document(Hello + "<w:p><w:r><w:sym w:char=\"F0FC\"/></w:r></w:p>"));
            Assert.AreEqual(1, _asked.Count);
            foreach (var part in new[] { "Quarterly plan", "held", "symbols (1)", "This Word file stays unprotected." })
                StringAssert.Contains(_asked[0], part);
            Assert.AreEqual("Quarterly plan", _agent.Submitted["title"]);
            Assert.AreEqual("<p>Hello</p>", _agent.Submitted["html"]);
            StringAssert.StartsWith((string)_agent.Submitted["externalRef"], "word:");
            Assert.IsFalse(_agent.Submitted.ContainsKey("hold") || _agent.Submitted.ContainsKey("recipients"));
            CollectionAssert.AreEqual(new[] { "https://rudrm.test/content/made" }, _opened);
        }

        [TestMethod]
        public void EachSendHasItsOwnReference()
        {
            Send(Document(Hello));
            var first = _agent.Submitted["externalRef"];
            Send(Document(Hello));
            Assert.AreNotEqual(first, _agent.Submitted["externalRef"]);
        }

        [TestMethod]
        public void SayingNoSendsNothing()
        {
            _agree = false;
            Send(Document(Hello));
            Assert.AreEqual(0, _agent.Count("submit"));
        }

        [TestMethod]
        public void NothingToSendOrARefusalIsSaidAndNothingIsSent()
        {
            Send(null);
            Send(Document("<w:p/>"));
            Send(Document("<w:p><w:ins w:id=\"1\"><w:r><w:t>x</w:t></w:r></w:ins></w:p>"));
            Assert.AreEqual(3, _told.Count);
            StringAssert.Contains(_told[2], "tracked changes");
            Assert.AreEqual(0, _asked.Count);
            Assert.AreEqual(0, _agent.Count("submit"));
        }

        [TestMethod]
        public void TheAgentsRefusalIsShown()
        {
            _agent.Refusal = "you already have 1000 items";
            Send(Document(Hello));
            StringAssert.Contains(_told[0], "you already have 1000 items");
            Assert.AreEqual(0, _opened.Count);
        }

        [TestMethod]
        public void OnlyAnHttpsAddressIsOpened()
        {
            foreach (var url in new[] { "http://rudrm.test/content/made", "file:///c:/windows/system32/calc.exe", "calc.exe" })
            {
                _agent.SubmitUrl = url;
                Send(Document(Hello));
            }
            Assert.AreEqual(0, _opened.Count);
        }
    }
}
