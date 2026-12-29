// When to try a clip again that couldn't be opened because rudrm-agent wasn't there.
using System;

namespace Rudrm.Office
{
    /// <summary>
    /// One clip's retries. After a try that no agent answered, it is due again as soon as the agent
    /// runs. An agent that has just started may not be ready (no person or device key yet), so a few
    /// refusals after that are retried too. Any other refusal, such as a revoked license, is final.
    /// </summary>
    /// <remarks>Called by: OpenAsync() and the timers of both ClipManager classes, and
    /// CoreTests.</remarks>
    public sealed class OpenRetry
    {
        private const int TriesAfterStart = 6;
        private static readonly TimeSpan Pause = TimeSpan.FromSeconds(5);
        private int _left;
        private DateTime _next;

        /// <summary>True while an answer is awaited.</summary>
        public bool Opening { get; private set; }

        /// <summary>A try begins. Called by: OpenAsync().</summary>
        public void Started() { Opening = true; }

        /// <summary>The clip opened. Called by: OpenAsync().</summary>
        public void Succeeded() { Opening = false; _left = 0; }

        /// <summary>The try failed. Called by: OpenAsync().</summary>
        /// <param name="e">Why.</param>
        /// <param name="now">The time (UTC).</param>
        public void Failed(Exception e, DateTime now)
        {
            Opening = false;
            _left = e is AgentNotRunningException ? TriesAfterStart : Math.Max(0, _left - 1);
            _next = now + Pause;
        }

        /// <summary>Whether to try again now, if the agent runs.</summary>
        /// <param name="now">The time (UTC).</param>
        /// <remarks>Called by: the managers' timers.</remarks>
        public bool Due(DateTime now) { return !Opening && _left > 0 && now >= _next; }
    }

    /// <summary>No agent answered: it isn't running, or it stopped during the call.</summary>
    /// <remarks>Called by: AgentClient.Call() throws it; OpenRetry looks for it.</remarks>
    public sealed class AgentNotRunningException : AgentException
    {
        /// <summary>Creates the error with the one text people see for it.</summary>
        /// <param name="inner">What the pipe said.</param>
        public AgentNotRunningException(Exception inner)
            : base("The RUDRM agent isn't running. Protected content in a document opens by itself once it starts.", inner) { }
    }
}
