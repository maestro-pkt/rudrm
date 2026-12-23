// An Office setting that must be off while protected content shows (Word's AutoRecover interval, drag
// and drop). These settings cover the whole application and Office saves them, so the person's own
// value is kept in the registry first: if Office crashes, the next start puts it back.
using System;
using Microsoft.Win32;

namespace Rudrm.Office
{
    /// <summary>Holds one numeric application setting at 0 and gives the person's value back afterwards.</summary>
    public sealed class SettingHold
    {
        /// <summary>Where the person's values are kept while held (HKCU).</summary>
        public const string DefaultKey = @"Software\RUDRM\Office";

        private readonly string _name;
        private readonly Func<int> _read;
        private readonly Action<int> _write;
        private readonly string _key;

        /// <summary>True while this process holds the setting.</summary>
        public bool Held { get; private set; }

        /// <param name="name">Registry value name for the person's own value, and the name in errors.</param>
        /// <param name="read">Reads the setting; 0 means off.</param>
        /// <param name="write">Changes the setting.</param>
        /// <param name="key">HKCU key (tests use their own).</param>
        public SettingHold(string name, Func<int> read, Action<int> write, string key = DefaultKey)
        {
            _name = name;
            _read = read;
            _write = write;
            _key = key;
        }

        /// <summary>
        /// Turns the setting off, or off again if the person turned it back on meanwhile (that value is
        /// then the one given back).
        /// </summary>
        /// <exception cref="InvalidOperationException">The setting stays on, for example because a policy sets it.</exception>
        public void Hold()
        {
            var now = _read();
            if (now != 0)
            {
                using (var k = Registry.CurrentUser.CreateSubKey(_key)) k.SetValue(_name, now, RegistryValueKind.DWord);
                Held = true;
                _write(0);
                if (_read() != 0) throw new InvalidOperationException(_name + " can't be turned off on this computer");
            }
            Held = true;
        }

        /// <summary>
        /// Gives the person's value back. Also call it at start, when a value left in the registry means
        /// Office ended while the setting was held. If writing fails the value stays, for the next call.
        /// </summary>
        public void Release()
        {
            using (var k = Registry.CurrentUser.OpenSubKey(_key, true))
            {
                var kept = k == null ? null : k.GetValue(_name) as int?;
                if (kept != null)
                {
                    _write(kept.Value);
                    k.DeleteValue(_name, false);
                }
            }
            Held = false;
        }
    }
}
