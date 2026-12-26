// SettingHold: a setting held off, and the person's value given back, also after a crash.
//
// MSTest runs every [TestMethod]; run them with `dotnet test office-addin/Rudrm.Office.Tests`,
// as CI does. A field stands in for Word's setting; the registry is the real one, under a key of
// its own.
using System;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Microsoft.Win32;
using Rudrm.Office;

namespace Rudrm.Office.Tests
{
    /// <summary>SettingHold, with a field in place of an Office setting.</summary>
    [TestClass]
    public class SettingHoldTests
    {
        /// <summary>The registry key the tests use instead of the real one.</summary>
        private const string Key = @"Software\RUDRM-test\Office";
        /// <summary>The setting.</summary>
        private int _value;

        /// <summary>
        /// A new SettingHold on the field. Making a second one stands for a restarted Office.
        /// </summary>
        /// <param name="write">Replaces the normal write, for tests where it fails.</param>
        /// <remarks>Called by: every test here.</remarks>
        private SettingHold Hold(Action<int> write = null)
        {
            return new SettingHold("x", () => _value, write ?? (v => _value = v), Key);
        }

        /// <summary>Removes the tests' registry key.</summary>
        /// <remarks>Called by: MSTest, after each test.</remarks>
        [TestCleanup]
        public void Clean() { Registry.CurrentUser.DeleteSubKeyTree(@"Software\RUDRM-test", false); }

        /// <summary>Holding twice doesn't lose the person's value.</summary>
        [TestMethod]
        public void HoldsAndGivesBack()
        {
            _value = 10;
            var h = Hold();
            h.Hold();
            h.Hold();
            Assert.AreEqual(0, _value);
            h.Release();
            Assert.AreEqual(10, _value);
            Assert.IsFalse(h.Held);
        }

        /// <summary>
        /// A value the person sets meanwhile is turned off too, and is the one that returns.
        /// </summary>
        [TestMethod]
        public void ValueChangedWhileHeldIsTheOneGivenBack()
        {
            _value = 10;
            var h = Hold();
            h.Hold();
            _value = 5;
            h.Hold();
            Assert.AreEqual(0, _value);
            h.Release();
            Assert.AreEqual(5, _value);
        }

        /// <summary>
        /// One instance holds and is never released (the crash); the next one gives the value back.
        /// </summary>
        [TestMethod]
        public void NextStartGivesBackAfterACrash()
        {
            _value = 10;
            Hold().Hold();
            Hold().Release();
            Assert.AreEqual(10, _value);
        }

        /// <summary>A setting that was off before stays off.</summary>
        [TestMethod]
        public void OffAlreadyStaysOff()
        {
            var h = Hold();
            h.Hold();
            h.Release();
            Assert.AreEqual(0, _value);
        }

        /// <summary>
        /// A write that has no effect, as with a policy, is reported and not ignored.
        /// </summary>
        [TestMethod]
        public void ThrowsWhenTheSettingCannotBeTurnedOff()
        {
            _value = 10;
            Assert.ThrowsException<InvalidOperationException>(() => Hold(v => { }).Hold());
        }

        /// <summary>
        /// When writing the value back fails it stays in the registry, and the next call succeeds.
        /// </summary>
        [TestMethod]
        public void AFailedGiveBackIsRetried()
        {
            _value = 10;
            Hold().Hold();
            Assert.ThrowsException<TimeoutException>(() => Hold(v => { throw new TimeoutException(); }).Release());
            Hold().Release();
            Assert.AreEqual(10, _value);
        }
    }
}
