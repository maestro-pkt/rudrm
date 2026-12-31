// AgentClient against a pipe the test serves itself: what goes over the wire, errors, reconnecting,
// and that nothing is sent to a server that fails the check. The check itself (AgentServer) is
// covered by Rudrm.Office.Smoke --squat-test.
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Rudrm.Office;

namespace Rudrm.Office.Tests
{
    [TestClass]
    public class AgentClientTests
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        /// <summary>Serves a pipe: one connection for each entry, answering its requests in turn and
        /// then closing. A null reply closes without answering.</summary>
        private sealed class FakeAgent
        {
            public readonly string Name = "rudrm-test-" + Guid.NewGuid().ToString("N");
            public readonly List<Dictionary<string, object>> Requests = new List<Dictionary<string, object>>();
            public readonly Task Served;

            public FakeAgent(params string[][] connections)
            {
                var first = NewPipe();
                Served = Task.Run(() =>
                {
                    var pipe = first;
                    for (var i = 0; i < connections.Length; i++)
                    {
                        if (pipe == null) pipe = NewPipe();
                        using (pipe)
                        {
                            pipe.WaitForConnection();
                            var reader = new StreamReader(pipe, new UTF8Encoding(false), false, 4096, true);
                            foreach (var reply in connections[i])
                            {
                                var line = reader.ReadLine();
                                if (line == null) break;
                                lock (Requests) Requests.Add(Json.Deserialize<Dictionary<string, object>>(line));
                                if (reply == null) break;
                                var bytes = Encoding.UTF8.GetBytes(reply + "\n");
                                pipe.Write(bytes, 0, bytes.Length);
                                pipe.Flush();
                            }
                        }
                        pipe = null;
                    }
                });
            }

            private NamedPipeServerStream NewPipe()
            {
                return new NamedPipeServerStream(Name, PipeDirection.InOut, 1);
            }
        }

        private static string Ok(string result) { return "{\"ok\":true,\"result\":" + result + "}"; }

        [TestMethod]
        public void RequestsAreNumberedLinesOfJsonAndShareOneConnection()
        {
            var agent = new FakeAgent(new[] { Ok("{\"user\":\"bob@rudrm.test\"}"), Ok("{}") });
            using (var client = new AgentClient(agent.Name, pipe => true))
            {
                Assert.AreEqual("bob@rudrm.test", client.Hello()["user"]);
                client.Close("lic-1");
            }
            Assert.IsTrue(agent.Served.Wait(5000));
            Assert.AreEqual("hello", agent.Requests[0]["op"]);
            Assert.AreEqual("close", agent.Requests[1]["op"]);
            Assert.AreEqual("lic-1", agent.Requests[1]["licenseId"]);
            Assert.AreEqual(1, agent.Requests[0]["id"]);
            Assert.AreEqual(2, agent.Requests[1]["id"]);
        }

        [TestMethod]
        public void GrantsAndPackagesAreReadFromTheReplies()
        {
            var agent = new FakeAgent(new[]
            {
                Ok("{\"grants\":[{\"grantId\":\"g1\",\"title\":\"Plan\",\"tier\":\"D\",\"rangeKind\":\"whole\"}]}"),
                Ok("{\"licenseId\":\"lic-1\",\"title\":\"Plan\"}"),
                Ok("{\"licenseId\":\"lic-2\",\"title\":\"Mail\"}"),
                Ok("{\"licenseId\":\"lic-1\",\"leaseId\":\"l\",\"paragraphs\":[{\"index\":0,\"text\":\"hi\"}],\"viewerNumber\":\"1234567\"}"),
            });
            using (var client = new AgentClient(agent.Name, pipe => true))
            {
                var grants = client.Pending("word");
                Assert.AreEqual("g1", grants[0].GrantId);
                var package = client.Redeem("g1");
                Assert.AreEqual("lic-1", package.LicenseId);
                Assert.AreEqual("lic-2", client.Read("ref-1").LicenseId);
                var opened = client.RunAsync(c => c.Open(package, true)).Result;
                Assert.AreEqual("hi", opened.Paragraphs[0]);
                Assert.AreEqual("1234567", opened.ViewerNumber);
            }
            Assert.IsTrue(agent.Served.Wait(5000));
            Assert.AreEqual("word", agent.Requests[0]["targetApp"]);
            Assert.AreEqual("g1", agent.Requests[1]["grantId"]);
            Assert.AreEqual("ref-1", agent.Requests[2]["ref"]);
            Assert.AreEqual(true, agent.Requests[3]["pageMarks"]);
            Assert.AreEqual("lic-1", ((Dictionary<string, object>)agent.Requests[3]["package"])["licenseId"]);
        }

        [TestMethod]
        public void AnErrorReplyIsThrownWithItsMessage()
        {
            var agent = new FakeAgent(new[] { "{\"ok\":false,\"error\":\"access revoked\"}", "{\"ok\":false}" });
            using (var client = new AgentClient(agent.Name, pipe => true))
            {
                Assert.AreEqual("access revoked", Assert.ThrowsException<AgentException>(() => client.Hello()).Message);
                Assert.AreEqual("rudrm-agent returned an error", Assert.ThrowsException<AgentException>(() => client.Hello()).Message);
            }
        }

        [TestMethod]
        public void ADroppedConnectionIsRetriedOnce()
        {
            var agent = new FakeAgent(new string[] { null }, new[] { Ok("{\"user\":\"bob\"}") });
            using (var client = new AgentClient(agent.Name, pipe => true))
            {
                Assert.AreEqual("bob", client.Hello()["user"]);
            }
            Assert.AreEqual(2, agent.Requests.Count);
        }

        [TestMethod]
        public void ASecondDropIsReportedAsNoAgent()
        {
            var agent = new FakeAgent(new string[] { null }, new string[] { null });
            using (var client = new AgentClient(agent.Name, pipe => true))
            {
                Assert.ThrowsException<AgentNotRunningException>(() => client.Hello());
            }
        }

        [TestMethod]
        public void NothingIsSentToAServerThatFailsTheCheck()
        {
            var agent = new FakeAgent(new[] { Ok("{}") });
            using (var client = new AgentClient(agent.Name, pipe => false))
            {
                Assert.ThrowsException<AgentUnavailableException>(() => client.Hello());
            }
            Assert.IsTrue(agent.Served.Wait(5000));
            Assert.AreEqual(0, agent.Requests.Count);
        }

        [TestMethod]
        public void NoServerIsReportedAsNoAgent()
        {
            using (var client = new AgentClient("rudrm-test-nobody-" + Guid.NewGuid().ToString("N"), pipe => true))
            {
                Assert.ThrowsException<AgentNotRunningException>(() => client.Hello());
            }
        }
    }
}
