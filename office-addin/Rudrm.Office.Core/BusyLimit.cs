// While Office is busy (a dialog, a long command) it refuses calls for a moment. That alone is no
// reason to hide a clip, but a refusal that lasts, or any other error, is: the settings that keep
// plaintext off the disk could then not be checked.
//
// Office is driven through COM, Windows' way for programs to call each other's objects. A failed
// COM call arrives in .NET as a COMException carrying a numeric code (an HRESULT).
using System;
using System.Runtime.InteropServices;

namespace Rudrm.Office
{
    /// <summary>Tolerates "Office is busy" errors for a limited time, and no other error.</summary>
    /// <remarks>Called by: both ClipManager classes keep one per open document or presentation;
    /// BusyLimitTests.</remarks>
    public sealed class BusyLimit
    {
        /// <summary>One minute: Office's shortest AutoRecover interval.</summary>
        public static readonly TimeSpan Limit = TimeSpan.FromMinutes(1);

        /// <summary>Gives the current time; a function so that tests can move it.</summary>
        private readonly Func<DateTime> _now;
        /// <summary>When the present run of busy errors began; null while there is none.</summary>
        private DateTime? _since;

        /// <summary>Creates a limit with no busy period running.</summary>
        /// <param name="now">The clock (tests use their own).</param>
        /// <remarks>Called by: DocState (Word), PresState (PowerPoint) and
        /// BusyLimitTests.</remarks>
        public BusyLimit(Func<DateTime> now = null) { _now = now ?? (() => DateTime.UtcNow); }

        /// <summary>Call after a check that worked.</summary>
        /// <remarks>Called by: CheckSettings() in Word's ClipManager and Guard() in PowerPoint's;
        /// BusyLimitTests.</remarks>
        public void Reset() { _since = null; }

        /// <summary>True if this failure can wait for the next check.</summary>
        /// <param name="e">What the check threw.</param>
        /// <returns>False for any other error, and once Office has been busy for <see
        /// cref="Limit"/>.</returns>
        /// <remarks>Called by: CheckSettings() in Word's ClipManager and Guard() in PowerPoint's;
        /// BusyLimitTests.</remarks>
        public bool Tolerates(Exception e)
        {
            if (!IsBusy(e)) return false;
            if (_since == null) _since = _now();
            return _now() - _since.Value < Limit;
        }

        /// <summary>True for the errors Office gives while it is busy.</summary>
        /// <param name="e">Any exception.</param>
        /// <returns>True only for a COMException with one of the codes below.</returns>
        /// <remarks>Called by: Tolerates(), and SecureSettings() in Word's ClipManager.</remarks>
        public static bool IsBusy(Exception e)
        {
            var com = e as COMException;
            if (com == null) return false;
            // ErrorCode is a signed number, but the codes are written unsigned; "unchecked" allows
            // the conversion of a negative value.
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
