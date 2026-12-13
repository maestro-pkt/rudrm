// Usage: Rudrm.Office.Smoke [word|ppt]
//        Rudrm.Office.Smoke --squat-test   (P9-90; no rudrm-agent running)
// hello -> pending -> redeem the newest grant -> open (lease + decrypt) ->
// round-trip the package through JSON (as the document stores it) -> open
// again (renewal) -> close.
using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using Rudrm.Office;

internal static class Program
{
    // P9-90: this program takes the agent's pipe name before it can, and
    // answers like an agent. AgentClient must send it nothing.
    private static int SquatTest()
    {
        using (var server = new NamedPipeServerStream(AgentClient.PipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous))
        {
            string received = null;
            var serving = System.Threading.Tasks.Task.Run(() =>
            {
                server.WaitForConnection();
                var reader = new StreamReader(server, new UTF8Encoding(false));
                received = reader.ReadLine();
                if (received == null) return;
                var reply = Encoding.UTF8.GetBytes("{\"id\":1,\"ok\":true,\"result\":{\"deviceId\":\"squatter\"}}\n");
                server.Write(reply, 0, reply.Length);
                server.Flush();
            });
            string outcome;
            using (var agent = new AgentClient())
            {
                try
                {
                    agent.Hello();
                    outcome = "FAIL: the squatter answered and was believed";
                }
                catch (AgentException e)
                {
                    outcome = e.GetType().Name == "AgentUnavailableException" && e.Message == "the process serving the RUDRM pipe is not rudrm-agent"
                        ? "PASS: " + e.Message
                        : "FAIL: " + e.GetType().Name + ": " + e.Message;
                }
            }
            serving.Wait(5000);
            if (received != null) outcome = "FAIL: the squatter received " + received;
            Console.WriteLine("P9-90 " + outcome);
            return outcome.StartsWith("PASS") ? 0 : 1;
        }
    }

    private static int Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--squat-test") return SquatTest();
        var app = args.Length > 0 ? args[0] : "word";
        using (var agent = new AgentClient())
        {
            try
            {
                Console.WriteLine("pipe: " + AgentClient.PipeName);
                Console.WriteLine("hello: deviceId " + agent.Hello()["deviceId"]);
                var grants = agent.Pending(app);
                Console.WriteLine("pending " + app + " grants: " + grants.Count);
                foreach (var g in grants) Console.WriteLine("  " + g.GrantId + "  " + g);
                if (grants.Count == 0) return 0;

                var pkg = agent.Redeem(grants[0].GrantId);
                Console.WriteLine("redeemed -> license " + pkg.LicenseId + ", \"" + pkg.Title + "\"");
                var stored = pkg.ToJson();
                Console.WriteLine("package JSON: " + stored.Length + " chars, contains a key: " +
                                  (stored.Contains("wrappedKey") || stored.Contains("dek")));

                var opened = agent.Open(ClipPackage.FromJson(stored));
                Console.WriteLine("lease " + opened.LeaseId + " expires " + opened.ExpiresAt + ", renew in " + opened.RenewAfterMs + " ms");
                for (var i = 0; i < opened.Paragraphs.Count; i++) Console.WriteLine("  [" + i + "] " + opened.Paragraphs[i]);

                var renewed = agent.Open(ClipPackage.FromJson(stored));
                Console.WriteLine("renewed -> lease " + renewed.LeaseId);
                agent.Close(pkg.LicenseId);
                Console.WriteLine("closed");
                return 0;
            }
            catch (AgentException e)
            {
                Console.WriteLine("agent error: " + e.Message);
                return 1;
            }
        }
    }
}
