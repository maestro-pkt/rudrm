// The marker a protected clip travels as in an email
// (site/history/outlook-clip-design.md):
//   [RUDRM:<contentId>:whole]  or  [RUDRM:<contentId>:<start>[+<off>]-<end>[+<off>]]
// with "v<n>:" after the id once the item's content has been replaced.
// The part after "RUDRM:" is the reference the server reads
// (server/utils/clip-ref.ts). It is public and grants nothing.

using System.Collections.Generic;
using System.Text.RegularExpressions;

namespace Rudrm.Office
{
    /// <summary>Finds protected-clip markers in a message body.</summary>
    /// <remarks>Called by: ThisAddIn.ShowProtected() in the Outlook add-in, and
    /// EmailClipTests.</remarks>
    public static class ClipReference
    {
        /// <summary>How many different clips one message may open. Each one is a
        /// license on the server, and anyone can put markers in a mail.</summary>
        public const int MaxPerMessage = 10;

        /// <summary>
        /// Matches one marker; group 1 is the reference. That is a UUID (hex digits in groups of
        /// 8-4-4-4-12), perhaps ":v" and a version number, then ":whole" or a range. In a range each end is a block number of up to 7
        /// digits, with an optional "+offset" within the block. "(?:...)" groups without capturing.
        /// </summary>
        private static readonly Regex Marker = new Regex(
            @"\[RUDRM:([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}:(?:v\d{1,9}:)?(?:whole|\d{1,7}(?:\+\d{1,7})?-\d{1,7}(?:\+\d{1,7})?))\]");

        /// <summary>The distinct references in <paramref name="body"/>, in order.</summary>
        /// <param name="body">The message's plain-text body; may be null.</param>
        /// <returns>At most <see cref="MaxPerMessage"/> references.</returns>
        /// <remarks>Called by: ThisAddIn.ShowProtected() in the Outlook add-in, and
        /// EmailClipTests.</remarks>
        public static List<string> Find(string body)
        {
            var found = new List<string>();
            foreach (Match m in Marker.Matches(body ?? ""))
            {
                var reference = m.Groups[1].Value;
                // A quoted reply repeats the marker; show each clip once.
                if (!found.Contains(reference)) found.Add(reference);
                if (found.Count == MaxPerMessage) break;
            }
            return found;
        }
    }
}
