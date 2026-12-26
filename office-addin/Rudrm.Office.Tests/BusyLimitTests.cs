// BusyLimit: only "Office is busy" is tolerated, and only for a minute.
//
// MSTest runs every [TestMethod] on a new instance of its [TestClass]; run them with
// `dotnet test office-addin/Rudrm.Office.Tests`, as CI does.
using System;
using System.Runtime.InteropServices;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Rudrm.Office;

namespace Rudrm.Office.Tests
{
    /// <summary>BusyLimit, with a clock the test moves itself.</summary>
    [TestClass]
    public class BusyLimitTests
    {
        /// <summary>The error Office gives when it asks to be called again later.</summary>
        private static readonly Exception Busy = new COMException("busy", unchecked((int)0x8001010A));
        /// <summary>The test's own clock.</summary>
        private DateTime _now = new DateTime(2026, 1, 1);

        /// <summary>Tolerated up to 59 seconds, not at 60.</summary>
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

        /// <summary>Reset() starts a new minute.</summary>
        [TestMethod]
        public void ACheckThatWorkedStartsTheMinuteAgain()
        {
            var b = new BusyLimit(() => _now);
            b.Tolerates(Busy);
            _now = _now.AddMinutes(2);
            b.Reset();
            Assert.IsTrue(b.Tolerates(Busy));
        }

        /// <summary>
        /// Any other error, from COM or .NET, is refused at once. 0x80004005 is "unspecified
        /// error".
        /// </summary>
        [TestMethod]
        public void NothingElseIsTolerated()
        {
            var b = new BusyLimit(() => _now);
            Assert.IsFalse(b.Tolerates(new COMException("failed", unchecked((int)0x80004005))));
            Assert.IsFalse(b.Tolerates(new InvalidOperationException()));
        }
    }
}
