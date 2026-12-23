// While Office is busy (a dialog, a long command) it refuses calls for a moment. That alone is no
// reason to hide a clip, but a refusal that lasts, or any other error, is: the settings that keep
// plaintext off the disk could then not be checked.
using System;
using System.Runtime.InteropServices;

namespace Rudrm.Office
{
    /// <summary>Tolerates "Office is busy" errors for a limited time, and no other error.</summary>
    public sealed class BusyLimit
    {
        /// <summary>One minute: Office's shortest AutoRecover interval.</summary>
        public static readonly TimeSpan Limit = TimeSpan.FromMinutes(1);

        private readonly Func<DateTime> _now;
        private DateTime? _since;

        /// <param name="now">The clock (tests use their own).</param>
        public BusyLimit(Func<DateTime> now = null) { _now = now ?? (() => DateTime.UtcNow); }

        /// <summary>Call after a check that worked.</summary>
        public void Reset() { _since = null; }

        /// <summary>True if this failure can wait for the next check.</summary>
        public bool Tolerates(Exception e)
        {
            if (!IsBusy(e)) return false;
            if (_since == null) _since = _now();
            return _now() - _since.Value < Limit;
        }

        /// <summary>True for the errors Office gives while it is busy.</summary>
        public static bool IsBusy(Exception e)
        {
            var com = e as COMException;
            if (com == null) return false;
            switch (unchecked((uint)com.ErrorCode))
            {
                case 0x80010001: // RPC_E_CALL_REJECTED
                case 0x8001010A: // RPC_E_SERVERCALL_RETRYLATER
                case 0x800A11FD: // Word 4605: not available, for example while a dialog is open
                    return true;
                default:
                    return false;
            }
        }
    }
}
