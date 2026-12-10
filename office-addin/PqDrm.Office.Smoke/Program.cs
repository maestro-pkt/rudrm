// Usage: PqDrm.Office.Smoke [word|ppt]
// hello -> pending -> redeem the newest grant -> open (lease + decrypt) ->
// round-trip the package through JSON (as the document stores it) -> open
// again (renewal) -> close.
using System;
using PqDrm.Office;

internal static class Program
{
    private static int Main(string[] args)
    {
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
