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
    public class AgentException : Exception
    {
        /// <summary>Creates an agent error with an agent-supplied or transport message.</summary>
        public AgentException(string message) : base(message) { }
        /// <summary>Creates an agent error wrapping the underlying transport failure.</summary>
        public AgentException(string message, Exception inner) : base(message, inner) { }
    }

    /// <summary>No rudrm-agent to talk to: nothing was sent.</summary>
    public sealed class AgentUnavailableException : AgentException
    {
        /// <summary>Creates the "pipe is not served by the installed agent" error.</summary>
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
        private const int ConnectTimeoutMs = 2000;

        private readonly object _gate = new object();
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        private NamedPipeClientStream _pipe;
        private StreamReader _reader;
        private StreamWriter _writer;
        private long _nextId;

        /// <summary>
        /// Pipe name under <c>\\.\pipe\</c>. Must match the agent's own name
        /// for this Windows user.
        /// </summary>
        public static string PipeName
        {
            // Must match pipe::pipe_name() in the agent. The "\\.\pipe\" prefix
            // is implied by NamedPipeClientStream.
            get { return "rudrm-agent." + Environment.UserName; }
        }

        /// <summary>Ask the agent who it is: device, and the signed-in person it acts for.</summary>
        /// <returns>The agent's raw <c>hello</c> result dictionary.</returns>
        public Dictionary<string, object> Hello()
        {
            return Call(new Dictionary<string, object> { { "op", "hello" } });
        }

        /// <summary>
        /// The signed-in person's unredeemed grants for one Office app
        /// (<c>"word"</c> or <c>"ppt"</c>), newest first as the agent sends them.
        /// </summary>
        /// <param name="targetApp">Which add-in the grants were made for.</param>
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
        public ClipPackage Redeem(string grantId)
        {
            var result = Call(new Dictionary<string, object> { { "op", "redeem" }, { "grantId", grantId } });
            return ClipPackage.FromRaw(result);
        }

        /// <summary>Ask the server, as this person, for a clip an email refers to.</summary>
        /// <param name="reference">From <see cref="ClipReference.Find"/>.</param>
        /// <returns>The key-free package to <see cref="Open"/>.</returns>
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
        public OpenedClip Open(ClipPackage package)
        {
            var result = Call(new Dictionary<string, object> { { "op", "open" }, { "package", package.Raw } });
            return OpenedClip.From(result);
        }

        /// <summary>Release the agent's lease chain for a clip license.</summary>
        /// <param name="licenseId">The clip license to close in the agent.</param>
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
        public Task<T> RunAsync<T>(Func<AgentClient, T> call)
        {
            // Pipe + network round trips must not block Word's UI thread.
            return Task.Run(() => call(this));
        }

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
                        if (attempt >= 1) throw new AgentException("rudrm-agent connection failed: " + e.Message, e);
                    }
                    catch (TimeoutException e)
                    {
                        DisconnectLocked();
                        throw new AgentException(
                            "rudrm-agent is not running (no pipe " + PipeName + "). Start `rudrm-agent pipe-server`.", e);
                    }
                }
            }
        }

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

        private void EnsureConnected()
        {
            if (_pipe != null && _pipe.IsConnected) return;
            DisconnectLocked();
            var pipe = new NamedPipeClientStream(".", PipeName, PipeDirection.InOut, PipeOptions.None);
            pipe.Connect(ConnectTimeoutMs);
            if (!AgentServer.IsRudrmAgent(pipe))
            {
                pipe.Dispose();
                throw new AgentUnavailableException("the process serving the RUDRM pipe is not rudrm-agent");
            }
            _pipe = pipe;
            var utf8 = new UTF8Encoding(false);
            _reader = new StreamReader(pipe, utf8, false, 4096, true);
            _writer = new StreamWriter(pipe, utf8, 4096, true) { NewLine = "\n" };
        }

        private void DisconnectLocked()
        {
            if (_reader != null) _reader.Dispose();
            if (_writer != null) try { _writer.Dispose(); } catch (IOException) { }
            if (_pipe != null) _pipe.Dispose();
            _reader = null;
            _writer = null;
            _pipe = null;
        }

        /// <summary>Disconnects the pipe. The client may reconnect on the next call.</summary>
        public void Dispose()
        {
            lock (_gate) DisconnectLocked();
        }
    }
}
