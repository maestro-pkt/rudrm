// Stands in for the pipe client: the same calls, answered here. Refuse = the server ended access.
//
// Rudrm.Word.Live.csproj compiles this file in place of Rudrm.Office.Core/AgentClient.cs, so the real
// ClipManager runs against it unchanged. The names and namespace must therefore stay the same.
using System;
using System.Collections.Generic;
using System.Threading.Tasks;

namespace Rudrm.Office
{
    /// <summary>What the real client throws.</summary>
    /// <remarks>Called by: this file throws it; Word's ClipManager catches it.</remarks>
    public class AgentException : Exception
    {
        /// <summary>Creates the error.</summary>
        /// <param name="message">The reason; ClipManager shows it in the placeholder.</param>
        /// <remarks>Called by: Redeem() and Open().</remarks>
        public AgentException(string message) : base(message) { }
        /// <summary>Creates the error with its cause.</summary>
        public AgentException(string message, Exception inner) : base(message, inner) { }
    }

    /// <summary>A stand-in for rudrm-agent's pipe client.</summary>
    /// <remarks>Called by: Main() makes one and hands it to Word's ClipManager.</remarks>
    public sealed class AgentClient : IDisposable
    {
        /// <summary>The clip's one paragraph.</summary>
        public string Text = "";
        /// <summary>True makes Open() fail, as after a revocation.</summary>
        public bool Refuse;
        /// <summary>The viewer's number in Open()'s default answer.</summary>
        public string Number = "5418093";

        /// <summary>What Redeem() returns; null when the test puts its clip in the document itself.</summary>
        public ClipPackage Package;
        /// <summary>A whole answer for Open(), in place of <see cref="Text"/>.</summary>
        public Dictionary<string, object> Reply;

        /// <summary>Returns <see cref="Package"/>.</summary>
        /// <param name="grantId">Not used.</param>
        /// <remarks>Called by: nothing here: ClipManager.InsertAsync() needs it to
        /// compile.</remarks>
        public ClipPackage Redeem(string grantId) { if (Package == null) throw new AgentException("not used here"); return Package; }
        /// <summary>Does nothing: there is no lease to give back.</summary>
        /// <param name="licenseId">Not used.</param>
        /// <remarks>Called by: ClipManager.Detach().</remarks>
        public void Close(string licenseId) { }
        /// <summary>Does nothing: there is no pipe.</summary>
        /// <remarks>Not called at present.</remarks>
        public void Dispose() { }

        /// <summary>Answers like the agent: the text, to be renewed in ten minutes.</summary>
        /// <param name="package">The clip to open.</param>
        /// <param name="pageMarks">Not used: this agent sends no viewer number.</param>
        /// <returns>The opened clip.</returns>
        /// <exception cref="AgentException"><see cref="Refuse"/> is set.</exception>
        /// <remarks>Called by: ClipManager.OpenAsync().</remarks>
        public OpenedClip Open(ClipPackage package, bool pageMarks = false)
        {
            Calls++;
            if (Stopped) throw new AgentNotRunningException(null);
            if (Refuse) throw new AgentException("license revoked");
            if (Reply != null) return OpenedClip.From(Reply);
            return OpenedClip.From(new Dictionary<string, object>
            {
                ["licenseId"] = package.LicenseId, ["leaseId"] = "lease", ["expiresAt"] = "", ["renewAfterMs"] = 600000, ["viewerNumber"] = Number,
                ["paragraphs"] = new object[] { new Dictionary<string, object> { ["index"] = 0, ["type"] = "p", ["text"] = Text } },
            });
        }

        /// <summary>True to act as if no agent runs.</summary>
        public bool Stopped;
        /// <summary>How often Open() was called.</summary>
        public int Calls;
        /// <summary>Whether the agent runs. Called by: ClipManager's timer.</summary>
        public bool IsRunning() { return !Stopped; }

        /// <summary>Runs a call on another thread, like the real client.</summary>
        /// <typeparam name="T">The type of the call's result.</typeparam>
        /// <param name="call">The call to make with this client.</param>
        /// <returns>A task for the call's result.</returns>
        /// <remarks>Called by: ClipManager.OpenAsync().</remarks>
        public Task<T> RunAsync<T>(Func<AgentClient, T> call) { return Task.Run(() => call(this)); }
    }
}
