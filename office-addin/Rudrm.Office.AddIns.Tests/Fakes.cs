// Helpers for faking Office's object model. An Office collection is faked as something that can be
// enumerated; the classes under test never index one.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;
using Moq;
using Rudrm.Office;

namespace Rudrm.Office.AddIns.Tests
{
    internal static class Fakes
    {
        /// <summary>A fake collection over a list; later changes to the list show.</summary>
        public static T Collection<T>(IList items) where T : class, IEnumerable
        {
            // An Office collection declares its own GetEnumerator as well as IEnumerable's, and
            // foreach calls that one: the provider answers it.
            var mock = new Mock<T> { DefaultValueProvider = new Enumerators(items) };
            mock.As<IEnumerable>().Setup(c => c.GetEnumerator()).Returns(() => items.GetEnumerator());
            return mock.Object;
        }

        private sealed class Enumerators : LookupOrFallbackDefaultValueProvider
        {
            public Enumerators(IList items) { Register(typeof(IEnumerator), (type, mock) => items.GetEnumerator()); }
        }

        /// <summary>A key-free package as a document stores it.</summary>
        public static ClipPackage Package(string licenseId, string title = "Plan")
        {
            return ClipPackage.FromJson("{\"licenseId\":\"" + licenseId + "\",\"title\":\"" + title + "\",\"segments\":[{},{}]}");
        }

        /// <summary>Calls a private static method, unwrapping what it throws.</summary>
        public static object Call(Type type, string name, params object[] args)
        {
            var method = type.GetMethod(name, BindingFlags.NonPublic | BindingFlags.Public | BindingFlags.Static);
            if (method == null) throw new MissingMethodException(type.FullName, name);
            return method.Invoke(null, args);
        }
    }
}
