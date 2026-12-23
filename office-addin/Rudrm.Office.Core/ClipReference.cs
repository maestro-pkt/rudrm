// The marker a protected clip travels as in an email
// (site/history/outlook-clip-design.md):
//   [RUDRM:<contentId>:whole]  or  [RUDRM:<contentId>:<start>[+<off>]-<end>[+<off>]]
// The part after "RUDRM:" is the reference the server reads
// (server/utils/clip-ref.ts). It is public and grants nothing.

using System.Collections.Generic;
using System.Text.RegularExpressions;

namespace Rudrm.Office
{
    /// <summary>Finds protected-clip markers in a message body.</summary>
    public static class ClipReference
    {
        /// <summary>How many different clips one message may open. Each one is a
        /// license on the server, and anyone can put markers in a mail.</summary>
        public const int MaxPerMessage = 10;

        private static readonly Regex Marker = new Regex(
            @"\[RUDRM:([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}:(?:whole|\d{1,7}(?:\+\d{1,7})?-\d{1,7}(?:\+\d{1,7})?))\]");

        /// <summary>The distinct references in <paramref name="body"/>, in order.</summary>
        /// <param name="body">The message's plain-text body; may be null.</param>
        /// <returns>At most <see cref="MaxPerMessage"/> references.</returns>
        public static List<string> Find(string body)
        {
            var found = new List<string>();
            foreach (Match m in Marker.Matches(body ?? ""))
            {
                var reference = m.Groups[1].Value;
                if (!found.Contains(reference)) found.Add(reference);
                if (found.Count == MaxPerMessage) break;
            }
            return found;
        }
    }
}
