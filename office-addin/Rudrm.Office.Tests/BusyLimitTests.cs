// BusyLimit: only "Office is busy" is tolerated, and only for a minute.
using System;
using System.Runtime.InteropServices;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Rudrm.Office;

namespace Rudrm.Office.Tests
{
    [TestClass]
    public class BusyLimitTests
    {
        private static readonly Exception Busy = new COMException("busy", unchecked((int)0x8001010A));
        private DateTime _now = new DateTime(2026, 1, 1);

        [TestMethod]
        public void BusyIsToleratedForAMinute()
        {
            var b = new BusyLimit(() => _now);
            Assert.IsTrue(b.Tolerates(Busy));
            _now = _now.AddSeconds(59);
            Assert.IsTrue(b.Tolerates(Busy));
            _now = _now.AddSeconds(1);
            Assert.IsFalse(b.Tolerates(Busy));
        }

        [TestMethod]
        public void ACheckThatWorkedStartsTheMinuteAgain()
        {
            var b = new BusyLimit(() => _now);
            b.Tolerates(Busy);
            _now = _now.AddMinutes(2);
            b.Reset();
            Assert.IsTrue(b.Tolerates(Busy));
        }

        [TestMethod]
        public void NothingElseIsTolerated()
        {
            var b = new BusyLimit(() => _now);
            Assert.IsFalse(b.Tolerates(new COMException("failed", unchecked((int)0x80004005))));
            Assert.IsFalse(b.Tolerates(new InvalidOperationException()));
        }
    }
}
