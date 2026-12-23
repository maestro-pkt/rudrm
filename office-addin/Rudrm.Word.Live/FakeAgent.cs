// Stands in for the pipe client: the same calls, answered here. Refuse = the server ended access.
using System;
using System.Collections.Generic;
using System.Threading.Tasks;

namespace Rudrm.Office
{
    /// <summary>What the real client throws.</summary>
    public sealed class AgentException : Exception
    {
        public AgentException(string message) : base(message) { }
    }

    /// <summary>A stand-in for rudrm-agent's pipe client.</summary>
    public sealed class AgentClient : IDisposable
    {
        public string Text = "";
        public bool Refuse;

        public ClipPackage Redeem(string grantId) { throw new AgentException("not used here"); }
        public void Close(string licenseId) { }
        public void Dispose() { }

        public OpenedClip Open(ClipPackage package)
        {
            if (Refuse) throw new AgentException("license revoked");
            return OpenedClip.From(new Dictionary<string, object>
            {
                ["licenseId"] = package.LicenseId, ["leaseId"] = "lease", ["expiresAt"] = "", ["renewAfterMs"] = 600000,
                ["paragraphs"] = new object[] { new Dictionary<string, object> { ["index"] = 0, ["type"] = "p", ["text"] = Text } },
            });
        }

        public Task<T> RunAsync<T>(Func<AgentClient, T> call) { return Task.Run(() => call(this)); }
    }
}
