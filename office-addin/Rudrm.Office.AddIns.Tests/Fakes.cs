// Helpers for faking Office's object model. An Office collection is faked as something that can be
// enumerated; the classes under test never index one.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Moq;
using Rudrm.Office;

namespace Rudrm.Office.AddIns.Tests
{
    internal static class Fakes
    {
        /// <summary>A fake collection over a list; later changes to the list show.</summary>
        public static T Collection<T>(IList items) where T : class, IEnumerable
        {
            // An Office collection declares its own GetEnumerator as well as IEnumerable's, and
            // foreach calls that one: the provider answers it.
            var mock = new Mock<T> { DefaultValueProvider = new Enumerators(items) };
            mock.As<IEnumerable>().Setup(c => c.GetEnumerator()).Returns(() => items.GetEnumerator());
            return mock.Object;
        }

        private sealed class Enumerators : LookupOrFallbackDefaultValueProvider
        {
            public Enumerators(IList items) { Register(typeof(IEnumerator), (type, mock) => items.GetEnumerator()); }
        }

        /// <summary>A key-free package as a document stores it.</summary>
        public static ClipPackage Package(string licenseId, string title = "Plan")
        {
            return ClipPackage.FromJson("{\"licenseId\":\"" + licenseId + "\",\"title\":\"" + title + "\",\"segments\":[{},{}]}");
        }

        /// <summary>Calls a private static method, unwrapping what it throws.</summary>
        public static object Call(Type type, string name, params object[] args)
        {
            var method = type.GetMethod(name, BindingFlags.NonPublic | BindingFlags.Public | BindingFlags.Static);
            if (method == null) throw new MissingMethodException(type.FullName, name);
            return method.Invoke(null, args);
        }
    }

    /// <summary>rudrm-agent's pipe, answered by the test: it keeps what it is asked, and serves until
    /// disposed.</summary>
    internal sealed class FakeAgent : IDisposable
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
        private readonly string _name = "rudrm-test-" + Guid.NewGuid().ToString("N");
        private readonly List<string> _ops = new List<string>();
        private volatile bool _done;

        /// <summary>The paragraphs of the next opened clip.</summary>
        public string[] Text = { "the secret" };
        public string ViewerNumber = "1234567";
        /// <summary>When set, opening is refused with this.</summary>
        public string Refusal;
        /// <summary>When set, an opened clip has this picture after its text.</summary>
        public byte[] Picture;
        /// <summary>Segments of the next redeemed clip.</summary>
        public int Segments = 1;

        /// <summary>The last submit request, and the console address answered to it.</summary>
        public Dictionary<string, object> Submitted;
        public string SubmitUrl = "https://rudrm.test/content/made";

        public AgentClient Client { get; private set; }

        public FakeAgent()
        {
            // AgentClient's test constructor is internal to another assembly.
            Client = (AgentClient)Activator.CreateInstance(typeof(AgentClient), BindingFlags.NonPublic | BindingFlags.Instance,
                null, new object[] { _name, (Func<NamedPipeClientStream, bool>)(pipe => true) }, null);
            var first = NewPipe();
            Task.Factory.StartNew(() => Serve(first), TaskCreationOptions.LongRunning);
        }

        public int Count(string op) { lock (_ops) return _ops.Count(o => o == op); }

        private NamedPipeServerStream NewPipe() { return new NamedPipeServerStream(_name, PipeDirection.InOut, 1); }

        private void Serve(NamedPipeServerStream pipe)
        {
            while (!_done)
            {
                using (pipe ?? (pipe = NewPipe()))
                {
                    try
                    {
                        pipe.WaitForConnection();
                        var reader = new StreamReader(pipe, new UTF8Encoding(false), false, 4096, true);
                        for (var line = reader.ReadLine(); line != null; line = reader.ReadLine())
                        {
                            var bytes = Encoding.UTF8.GetBytes(Answer(Json.Deserialize<Dictionary<string, object>>(line)) + "\n");
                            pipe.Write(bytes, 0, bytes.Length);
                            pipe.Flush();
                        }
                    }
                    catch (IOException) { } // the client went away
                }
                pipe = null;
            }
        }

        private string Answer(Dictionary<string, object> request)
        {
            var op = (string)request["op"];
            lock (_ops) _ops.Add(op);
            object result = new Dictionary<string, object>();
            if (op == "open")
            {
                if (Refusal != null) return Json.Serialize(new { ok = false, error = Refusal });
                result = new
                {
                    paragraphs = Text.Select((t, i) => new { index = i, text = t }).ToArray(),
                    viewerNumber = ViewerNumber,
                    renewAfterMs = 3600000,
                    pictures = Picture == null ? new object[0] : new object[]
                    {
                        new { index = Text.Length, tiles = new[] { new { left = 0, top = 0, width = 8, height = 4, png = Convert.ToBase64String(Picture) } } },
                    },
                };
            }
            else if (op == "submit")
            {
                if (Refusal != null) return Json.Serialize(new { ok = false, error = Refusal });
                lock (_ops) Submitted = request;
                result = new { id = "made", url = SubmitUrl, existing = false };
            }
            else if (op == "redeem")
            {
                result = new { licenseId = "new", title = "Fresh", segments = new int[Segments] };
            }
            return Json.Serialize(new { ok = true, result });
        }

        public void Dispose()
        {
            _done = true;
            Client.Dispose();
        }
    }

    /// <summary>Runs the message loop, which is how the add-ins' answers from the agent arrive.</summary>
    internal static class Ui
    {
        public static void Until(Func<bool> done, string what)
        {
            var clock = System.Diagnostics.Stopwatch.StartNew();
            while (!done())
            {
                if (clock.ElapsedMilliseconds > 10000) Assert.Fail("timed out waiting for " + what);
                Application.DoEvents();
                System.Threading.Thread.Sleep(5);
            }
        }
    }
}
