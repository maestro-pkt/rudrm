// Client for rudrm-agent's named-pipe API (agent/src/pipe.rs). The add-in
// never talks to the server and never holds a key: every server call -
// pending grants, redeem, lease - goes through the agent, which signs it
// with the device key and does the ML-KEM/HKDF/AES-GCM work. What comes
// back is either a key-free ClipPackage (to store in the document) or the
// plaintext paragraphs to render.
//
// Protocol: newline-delimited JSON over \\.\pipe\rudrm-agent.<USERNAME>,
// request {"id", "op", ...}, response {"id", "ok", "result" | "error"}.
//
// Anyone running as this user can create a pipe of that name first, so right
// after connecting the client checks that the process serving it is the
// installed rudrm-agent.exe, and sends nothing to any other (AgentServer).
//
// A named pipe is a Windows channel between two programs on one computer: it has a
// name like a file, one program serves it and others connect and read or write bytes.
// "Lease" below means a short-lived permission from the server to show a clip; it has
// to be renewed, so access that is withdrawn stops working within minutes.
//
// Used by the Word, PowerPoint and Outlook add-ins (one client each, made at start-up)
// and by the Rudrm.Office.Smoke console program.
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Rudrm.Office
{
    /// <summary>Any failure talking to rudrm-agent (pipe error, agent-side error reply, timeout).</summary>
    /// <remarks>Called by: AgentClient, which throws it; the add-ins and the smoke
    /// program catch it.</remarks>
    public class AgentException : Exception
    {
        /// <summary>Creates an agent error with an agent-supplied or transport message.</summary>
        /// <param name="message">What went wrong; shown to the person as it is.</param>
        /// <remarks>Called by: Exchange() for an error reply from the agent, and
        /// AgentUnavailableException.</remarks>
        public AgentException(string message) : base(message) { }
        /// <summary>Creates an agent error wrapping the underlying transport failure.</summary>
        /// <param name="message">What went wrong; shown to the person as it is.</param>
        /// <param name="inner">The pipe error that caused this one, kept for the log.</param>
        /// <remarks>Called by: Call().</remarks>
        public AgentException(string message, Exception inner) : base(message, inner) { }
    }

    /// <summary>No rudrm-agent to talk to: nothing was sent.</summary>
    /// <remarks>Called by: EnsureConnected(), which throws it.</remarks>
    public sealed class AgentUnavailableException : AgentException
    {
        /// <summary>Creates the "pipe is not served by the installed agent" error.</summary>
        /// <param name="message">Why there is no agent to talk to.</param>
        /// <remarks>Called by: EnsureConnected().</remarks>
        public AgentUnavailableException(string message) : base(message) { }
    }

    /// <summary>
    /// Client for rudrm-agent's named-pipe API. The add-in sends only requests
    /// here; keys and server calls never pass through Office.
    /// </summary>
    /// <remarks>
    /// One pipe, one request at a time (serialized by a gate): replies are
    /// matched by position, not by id. The connection is checked at connect
    /// time to be served by the installed <c>rudrm-agent.exe</c> (AgentServer);
    /// anything else is refused before a byte is sent.
    /// </remarks>
    public sealed class AgentClient : IDisposable
    {
        /// <summary>
        /// How long to wait for the pipe to accept a connection, in milliseconds.
        /// </summary>
        private const int ConnectTimeoutMs = 2000;

        [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
        [return: System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.Bool)]
        private static extern bool WaitNamedPipe(string name, uint timeoutMs);

        /// <summary>Which pipe to connect to, and whether its server may be spoken to.</summary>
        private readonly string _pipeName;
        private readonly Func<NamedPipeClientStream, bool> _isAgent;

        /// <summary>A client for this user's agent.</summary>
        /// <remarks>Called by: the add-ins and Rudrm.Office.Smoke.</remarks>
        public AgentClient() : this(PipeName, AgentServer.IsRudrmAgent) { }

        /// <summary>For the unit tests, which serve a pipe of their own. Internal, so that no add-in
        /// can leave out the check on the server.</summary>
        internal AgentClient(string pipeName, Func<NamedPipeClientStream, bool> isAgent)
        {
            _pipeName = pipeName;
            _isAgent = isAgent;
        }

        /// <summary>Whether the agent's pipe is there to connect to. Answers at once, unlike a call.</summary>
        /// <remarks>Called by: the timers of both ClipManager classes.</remarks>
        public bool IsRunning() { return WaitNamedPipe(@"\\.\pipe\" + _pipeName, 1); }

        /// <summary>The lock that lets only one request use the pipe at a time.</summary>
        private readonly object _gate = new object();
        /// <summary>
        /// Turns requests into JSON and replies back into dictionaries. The default size limit is
        /// lifted because a clip with pictures makes a large reply.
        /// </summary>
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        // The open connection and the text reader and writer on top of it; all null while
        // disconnected.
        private NamedPipeClientStream _pipe;
        private StreamReader _reader;
        private StreamWriter _writer;
        /// <summary>Number of the last request sent; each request carries the next one.</summary>
        private long _nextId;

        /// <summary>
        /// Pipe name under <c>\\.\pipe\</c>. Must match the agent's own name
        /// for this Windows user.
        /// </summary>
        /// <remarks>Called by: EnsureConnected(), Call() for its error text, and
        /// Rudrm.Office.Smoke.</remarks>
        public static string PipeName
        {
            // Must match pipe::pipe_name() in the agent. The "\\.\pipe\" prefix
            // is implied by NamedPipeClientStream.
            get { return "rudrm-agent." + Environment.UserName; }
        }

        /// <summary>Ask the agent who it is: device, and the signed-in person it acts for.</summary>
        /// <returns>The agent's raw <c>hello</c> result dictionary.</returns>
        /// <remarks>Called by: RefreshPending() in the Word and PowerPoint panes, and
        /// Rudrm.Office.Smoke.</remarks>
        public Dictionary<string, object> Hello()
        {
            return Call(new Dictionary<string, object> { { "op", "hello" } });
        }

        /// <summary>
        /// The signed-in person's unredeemed grants for one Office app
        /// (<c>"word"</c> or <c>"ppt"</c>), newest first as the agent sends them.
        /// </summary>
        /// <param name="targetApp">Which add-in the grants were made for.</param>
        /// <returns>The grants; empty when there are none.</returns>
        /// <remarks>Called by: RefreshPending() in the Word and PowerPoint panes, the test
        /// automation classes, and Rudrm.Office.Smoke.</remarks>
        public List<PendingGrant> Pending(string targetApp)
        {
            var result = Call(new Dictionary<string, object> { { "op", "pending" }, { "targetApp", targetApp } });
            var grants = new List<PendingGrant>();
            foreach (var g in (System.Collections.IEnumerable)result["grants"])
            {
                grants.Add(PendingGrant.From((Dictionary<string, object>)g));
            }
            return grants;
        }

        /// <summary>
        /// Redeem a pending grant: the agent claims it, gets a clip license bound
        /// to this device and the segment ciphertext, and returns a key-free
        /// package safe to store in the document.
        /// </summary>
        /// <param name="grantId">The single-use grant from the viewer.</param>
        /// <returns>The package to store in the document and give to <see cref="Open"/>.</returns>
        /// <remarks>Called by: ClipManager.InsertAsync() in the Word and PowerPoint add-ins, and
        /// Rudrm.Office.Smoke.</remarks>
        public ClipPackage Redeem(string grantId)
        {
            var result = Call(new Dictionary<string, object> { { "op", "redeem" }, { "grantId", grantId } });
            return ClipPackage.FromRaw(result);
        }

        /// <summary>Ask the server, as this person, for a clip an email refers to.</summary>
        /// <param name="reference">From <see cref="ClipReference.Find"/>.</param>
        /// <returns>The key-free package to <see cref="Open"/>.</returns>
        /// <remarks>Called by: ProtectedClipForm.Fetch(), for the Outlook add-in.</remarks>
        /// <summary>Sends a document to RUDRM as a held item with no recipients. The agent builds the
        /// request: only these four things are taken from here.</summary>
        /// <param name="page">Page setup, or null.</param>
        /// <param name="externalRef">New for each send; a retry with the same one makes nothing new.</param>
        public SubmittedItem Submit(string title, string html, IDictionary<string, object> page, string externalRef)
        {
            var result = Call(new Dictionary<string, object>
            {
                { "op", "submit" }, { "title", title }, { "html", html }, { "page", page }, { "externalRef", externalRef },
            });
            return SubmittedItem.From(result);
        }

        public ClipPackage Read(string reference)
        {
            var result = Call(new Dictionary<string, object> { { "op", "read" }, { "ref", reference } });
            return ClipPackage.FromRaw(result);
        }

        /// <summary>
        /// Open (or renew) a clip: the agent takes a lease, decrypts inside its
        /// own process, and returns the plaintext blocks. Keys never leave it.
        /// </summary>
        /// <param name="package">The stored key-free package from <see cref="Redeem"/>.</param>
        /// <param name="pageMarks">True when the caller itself shows the viewer's number on every
        /// page; false has the agent write it into the text.</param>
        /// <returns>The decrypted blocks and when to ask again.</returns>
        /// <remarks>Called by: ClipManager.OpenAsync() in the Word and PowerPoint add-ins,
        /// ProtectedClipForm.Fetch(), and Rudrm.Office.Smoke.</remarks>
        public OpenedClip Open(ClipPackage package, bool pageMarks = false)
        {
            var result = Call(new Dictionary<string, object> { { "op", "open" }, { "package", package.Raw }, { "pageMarks", pageMarks } });
            return OpenedClip.From(result);
        }

        /// <summary>Release the agent's lease chain for a clip license.</summary>
        /// <param name="licenseId">The clip license to close in the agent.</param>
        /// <remarks>Called by: ClipManager.Detach() in the Word and PowerPoint add-ins,
        /// ProtectedClipForm.OnFormClosed(), and Rudrm.Office.Smoke.</remarks>
        public void Close(string licenseId)
        {
            Call(new Dictionary<string, object> { { "op", "close" }, { "licenseId", licenseId } });
        }

        /// <summary>
        /// Run a pipe call on a thread-pool thread so Word's UI thread never
        /// blocks on the agent or the network behind it.
        /// </summary>
        /// <param name="call">The call to make with this client.</param>
        /// <returns>A task for the call's result.</returns>
        /// <typeparam name="T">The type of the call's result.</typeparam>
        /// <remarks>Called by: both ClipManager classes, both PendingClipsPane classes, and
        /// ProtectedClipForm.</remarks>
        public Task<T> RunAsync<T>(Func<AgentClient, T> call)
        {
            // Pipe + network round trips must not block Word's UI thread.
            return Task.Run(() => call(this));
        }

        /// <summary>
        /// Sends one request and waits for its reply, connecting first if needed.
        /// </summary>
        /// <param name="request">The request: <c>op</c> plus that operation's own fields.</param>
        /// <returns>The reply's <c>result</c>.</returns>
        /// <exception cref="AgentException">No agent, a broken connection, or an error
        /// reply.</exception>
        /// <remarks>Called by: every public operation of this class.</remarks>
        private Dictionary<string, object> Call(Dictionary<string, object> request)
        {
            lock (_gate)
            {
                // One retry on a broken connection (agent restarted, etc.).
                for (var attempt = 0; ; attempt++)
                {
                    try
                    {
                        EnsureConnected();
                        return Exchange(request);
                    }
                    catch (IOException e)
                    {
                        DisconnectLocked();
                        if (attempt >= 1) throw new AgentNotRunningException(e);
                    }
                    catch (TimeoutException e)
                    {
                        DisconnectLocked();
                        throw new AgentNotRunningException(e);
                    }
                }
            }
        }

        /// <summary>Writes one JSON line and reads one JSON line back.</summary>
        /// <param name="request">The request; its <c>id</c> is filled in here.</param>
        /// <returns>The reply's <c>result</c>, or an empty dictionary when it has none.</returns>
        /// <exception cref="AgentException">The agent answered with an error.</exception>
        /// <exception cref="IOException">The agent closed the pipe; Call() then
        /// reconnects.</exception>
        /// <remarks>Called by: Call(), which holds the lock.</remarks>
        private Dictionary<string, object> Exchange(Dictionary<string, object> request)
        {
            var id = Interlocked.Increment(ref _nextId);
            request["id"] = id;
            _writer.Write(_json.Serialize(request));
            _writer.Write('\n');
            _writer.Flush();

            var line = _reader.ReadLine();
            if (line == null) throw new IOException("pipe closed by rudrm-agent");
            var response = _json.Deserialize<Dictionary<string, object>>(line);

            object ok;
            if (!response.TryGetValue("ok", out ok) || !(ok is bool) || !(bool)ok)
            {
                object error;
                response.TryGetValue("error", out error);
                // The agent refuses non-Office client processes with id:null.
                throw new AgentException(error as string ?? "rudrm-agent returned an error");
            }
            object result;
            response.TryGetValue("result", out result);
            return result as Dictionary<string, object> ?? new Dictionary<string, object>();
        }

        /// <summary>
        /// Connects to the agent's pipe unless already connected, and checks who serves it.
        /// </summary>
        /// <exception cref="AgentUnavailableException">Another program serves the pipe.</exception>
        /// <exception cref="TimeoutException">Nothing serves the pipe within <see
        /// cref="ConnectTimeoutMs"/>.</exception>
        /// <remarks>Called by: Call(), which holds the lock.</remarks>
        private void EnsureConnected()
        {
            if (_pipe != null && _pipe.IsConnected) return;
            DisconnectLocked();
            var pipe = new NamedPipeClientStream(".", _pipeName, PipeDirection.InOut, PipeOptions.None);
            // "." means this computer.
            pipe.Connect(ConnectTimeoutMs);
            if (!_isAgent(pipe))
            {
                pipe.Dispose();
                throw new AgentUnavailableException("the process serving the RUDRM pipe is not rudrm-agent");
            }
            // From here on the pipe is trusted. UTF8Encoding(false) leaves out the byte order mark,
            // which the agent would read as part of the first request. The last "true" keeps the
            // pipe open when the reader or writer is disposed: DisconnectLocked() closes it.
            _pipe = pipe;
            var utf8 = new UTF8Encoding(false);
            _reader = new StreamReader(pipe, utf8, false, 4096, true);
            _writer = new StreamWriter(pipe, utf8, 4096, true) { NewLine = "\n" };
        }

        /// <summary>
        /// Closes the connection, if any. "Locked" because the caller must already hold
        /// <c>_gate</c>.
        /// </summary>
        /// <remarks>Called by: Call() after a failure, EnsureConnected(), and Dispose().</remarks>
        private void DisconnectLocked()
        {
            // Disposing the writer flushes it, which fails when the agent has gone away; that is
            // fine.
            if (_reader != null) _reader.Dispose();
            if (_writer != null) try { _writer.Dispose(); } catch (IOException) { }
            if (_pipe != null) _pipe.Dispose();
            _reader = null;
            _writer = null;
            _pipe = null;
        }

        /// <summary>Disconnects the pipe. The client may reconnect on the next call.</summary>
        /// <remarks>Called by: both ThisAddIn_Shutdown() handlers (Word and PowerPoint), and the
        /// smoke program's using block.</remarks>
        public void Dispose()
        {
            lock (_gate) DisconnectLocked();
        }
    }
}
