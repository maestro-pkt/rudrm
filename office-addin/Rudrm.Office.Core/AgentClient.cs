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
    public class AgentException : Exception
    {
        public AgentException(string message) : base(message) { }
        public AgentException(string message, Exception inner) : base(message, inner) { }
    }

    /// <summary>No rudrm-agent to talk to: nothing was sent.</summary>
    public sealed class AgentUnavailableException : AgentException
    {
        public AgentUnavailableException(string message) : base(message) { }
    }

    public sealed class AgentClient : IDisposable
    {
        private const int ConnectTimeoutMs = 2000;

        private readonly object _gate = new object();
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        private NamedPipeClientStream _pipe;
        private StreamReader _reader;
        private StreamWriter _writer;
        private long _nextId;

        public static string PipeName
        {
            // Must match pipe::pipe_name() in the agent. The "\\.\pipe\" prefix
            // is implied by NamedPipeClientStream.
            get { return "rudrm-agent." + Environment.UserName; }
        }

        public Dictionary<string, object> Hello()
        {
            return Call(new Dictionary<string, object> { { "op", "hello" } });
        }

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

        public ClipPackage Redeem(string grantId)
        {
            var result = Call(new Dictionary<string, object> { { "op", "redeem" }, { "grantId", grantId } });
            return ClipPackage.FromRaw(result);
        }

        public OpenedClip Open(ClipPackage package)
        {
            var result = Call(new Dictionary<string, object> { { "op", "open" }, { "package", package.Raw } });
            return OpenedClip.From(result);
        }

        public void Close(string licenseId)
        {
            Call(new Dictionary<string, object> { { "op", "close" }, { "licenseId", licenseId } });
        }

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

        public void Dispose()
        {
            lock (_gate) DisconnectLocked();
        }
    }
}
