// SettingHold: a setting held off, and the person's value given back, also after a crash.
using System;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Microsoft.Win32;
using Rudrm.Office;

namespace Rudrm.Office.Tests
{
    [TestClass]
    public class SettingHoldTests
    {
        private const string Key = @"Software\RUDRM-test\Office";
        private int _value;

        private SettingHold Hold(Action<int> write = null)
        {
            return new SettingHold("x", () => _value, write ?? (v => _value = v), Key);
        }

        [TestCleanup]
        public void Clean() { Registry.CurrentUser.DeleteSubKeyTree(@"Software\RUDRM-test", false); }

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

        [TestMethod]
        public void NextStartGivesBackAfterACrash()
        {
            _value = 10;
            Hold().Hold();
            Hold().Release();
            Assert.AreEqual(10, _value);
        }

        [TestMethod]
        public void OffAlreadyStaysOff()
        {
            var h = Hold();
            h.Hold();
            h.Release();
            Assert.AreEqual(0, _value);
        }

        [TestMethod]
        public void ThrowsWhenTheSettingCannotBeTurnedOff()
        {
            _value = 10;
            Assert.ThrowsException<InvalidOperationException>(() => Hold(v => { }).Hold());
        }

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
