// Wire models for the rudrm-agent pipe (agent/src/clip.rs). Parsed from
// JavaScriptSerializer's Dictionary<string, object> output rather than
// bound to classes, so a field the agent adds later doesn't break the
// add-in - and so ClipPackage can keep the agent's exact JSON for storage
// and hand it back to `open` unchanged.
//
// JSON objects arrive as Dictionary<string, object>, JSON arrays as a list of objects and
// numbers as int, long or decimal, so every read below converts to the type it needs.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Globalization;
using System.Web.Script.Serialization;

namespace Rudrm.Office
{
    /// <summary>
    /// Tiny typed reads over the agent's JSON dictionaries: missing keys read
    /// as null/0 rather than throwing, so an older add-in survives a new field.
    /// </summary>
    /// <remarks>Called by: the classes in this file.</remarks>
    internal static class Field
    {
        /// <summary>The value at <paramref name="key"/> as a string, or null when absent.</summary>
        /// <param name="d">The JSON object.</param>
        /// <param name="key">The field's name.</param>
        /// <remarks>Called by: the classes in this file.</remarks>
        public static string Str(Dictionary<string, object> d, string key)
        {
            object v;
            return d.TryGetValue(key, out v) && v != null ? Convert.ToString(v, CultureInfo.InvariantCulture) : null;
        }

        /// <summary>The value at <paramref name="key"/> as a long, or 0 when absent.</summary>
        /// <param name="d">The JSON object.</param>
        /// <param name="key">The field's name.</param>
        /// <remarks>Called by: PendingGrant.From() and OpenedClip.From().</remarks>
        public static long Long(Dictionary<string, object> d, string key)
        {
            object v;
            return d.TryGetValue(key, out v) && v != null ? Convert.ToInt64(v, CultureInfo.InvariantCulture) : 0;
        }
    }

    /// <summary>
    /// One unredeemed clip grant for the signed-in person, as the Office pane
    /// lists it. Redeeming spends it (single-use); it expires 10 minutes after
    /// the viewer created it.
    /// </summary>
    /// <remarks>Called by: AgentClient.Pending() makes them; both PendingClipsPane classes list
    /// them.</remarks>
    public sealed class PendingGrant
    {
        /// <summary>The grant's id, handed to <c>AgentClient.Redeem</c>.</summary>
        public string GrantId { get; private set; }
        /// <summary>The content item the grant was made from.</summary>
        public string ContentId { get; private set; }
        /// <summary>The item's title, shown in the pane.</summary>
        public string Title { get; private set; }
        /// <summary>The clip tier ("D" or "E" as requested).</summary>
        public string Tier { get; private set; }
        /// <summary>Human range label: whole item, paragraph range, or selected text.</summary>
        public string RangeLabel { get; private set; }
        /// <summary>When the grant stops being redeemable (ISO string from the agent).</summary>
        public string ExpiresAt { get; private set; }

        /// <summary>Reads one grant from the agent's <c>pending</c> reply.</summary>
        /// <param name="d">The grant as JSON.</param>
        /// <remarks>Called by: AgentClient.Pending(), and CoreTests.</remarks>
        internal static PendingGrant From(Dictionary<string, object> d)
        {
            var kind = Field.Str(d, "rangeKind");
            return new PendingGrant
            {
                GrantId = Field.Str(d, "grantId"),
                ContentId = Field.Str(d, "contentId"),
                Title = Field.Str(d, "title"),
                Tier = Field.Str(d, "tier"),
                // Three cases: part of a text, whole paragraphs (counted from 0 on the wire, from 1
                // for people), or everything. "is bool sn && sn" means: it is a boolean, and it is
                // true.
                RangeLabel = kind == "range" && d.ContainsKey("snippet") && d["snippet"] is bool sn && sn
                    ? "selected text"
                    : kind == "range"
                    ? string.Format("paragraphs {0}-{1}", Field.Long(d, "rangeStart") + 1, Field.Long(d, "rangeEnd") + 1)
                    : "whole item",
                ExpiresAt = Field.Str(d, "expiresAt"),
            };
        }

        /// <summary>One line for the pane list: title, range, tier.</summary>
        /// <remarks>Called by: the ListBox in both PendingClipsPane classes, which shows each
        /// item's ToString(); Rudrm.Office.Smoke.</remarks>
        public override string ToString()
        {
            return string.Format("{0} ({1}, tier {2})", Title, RangeLabel, Tier);
        }
    }

    /// <summary>The held item "Send to RUDRM" made.</summary>
    /// <remarks>Called by: AgentClient.Submit() makes them; SendDocument in the Word add-in.</remarks>
    public sealed class SubmittedItem
    {
        public string Id { get; private set; }
        /// <summary>Its console page.</summary>
        public string Url { get; private set; }
        /// <summary>The reference had already made it: nothing new was created.</summary>
        public bool Existing { get; private set; }

        internal static SubmittedItem From(Dictionary<string, object> d)
        {
            object existing;
            return new SubmittedItem
            {
                Id = Field.Str(d, "id"),
                Url = Field.Str(d, "url"),
                Existing = d.TryGetValue("existing", out existing) && existing is bool && (bool)existing,
            };
        }
    }

    /// <summary>
    /// What redeem returns: the clip license + segment ciphertext, no keys.
    /// Safe to persist in the document - useless without a lease, and only
    /// the device the license is bound to can get one.
    /// </summary>
    /// <remarks>Called by: AgentClient.Redeem() and Read() make them; both ClipStore classes store
    /// and load them.</remarks>
    public sealed class ClipPackage
    {
        /// <summary>
        /// The JSON reader and writer, with the size limit lifted for clips with pictures.
        /// </summary>
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        /// <summary>
        /// The agent's exact JSON, stored in the document unchanged and handed
        /// back to <c>open</c> verbatim. Keeping it raw means a newer agent
        /// field survives a round trip through an older add-in.
        /// </summary>
        public Dictionary<string, object> Raw { get; private set; }
        /// <summary>The clip license id this package is bound to.</summary>
        public string LicenseId { get { return Field.Str(Raw, "licenseId"); } }
        /// <summary>The grant this package was redeemed from.</summary>
        public string GrantId { get { return Field.Str(Raw, "grantId"); } }
        /// <summary>The content item's title, for region labels.</summary>
        public string Title { get { return Field.Str(Raw, "title"); } }
        /// <summary>Which Office app the grant was made for ("word" / "ppt").</summary>
        public string TargetApp { get { return Field.Str(Raw, "targetApp"); } }

        /// <summary>Wraps a redeem result; refuses anything without a license id.</summary>
        /// <param name="raw">The agent's redeem result dictionary.</param>
        /// <returns>The package.</returns>
        /// <exception cref="ArgumentException">The dictionary is null or has no license
        /// id.</exception>
        /// <remarks>Called by: AgentClient.Redeem() and Read(), FromJson(), CoreTests and
        /// Rudrm.Word.Live.</remarks>
        public static ClipPackage FromRaw(Dictionary<string, object> raw)
        {
            if (raw == null || Field.Str(raw, "licenseId") == null) throw new ArgumentException("not a clip package");
            return new ClipPackage { Raw = raw };
        }

        /// <summary>Rebuilds a package from the JSON stored in the document.</summary>
        /// <param name="json">Exactly what <see cref="ToJson"/> wrote.</param>
        /// <returns>The package.</returns>
        /// <exception cref="ArgumentException">The JSON isn't a clip package.</exception>
        /// <remarks>Called by: Load() in both ClipStore classes, Rudrm.Office.Smoke and
        /// CoreTests.</remarks>
        public static ClipPackage FromJson(string json)
        {
            return FromRaw(Json.Deserialize<Dictionary<string, object>>(json));
        }

        /// <summary>The exact JSON to store in the document's CustomXMLPart.</summary>
        /// <returns>Serialized <see cref="Raw"/>; contains no key material.</returns>
        /// <remarks>Called by: Add() in both ClipStore classes, Rudrm.Office.Smoke and
        /// CoreTests.</remarks>
        public string ToJson()
        {
            return Json.Serialize(Raw);
        }
    }

    /// <summary>
    /// A clip opened through the agent: one lease's plaintext, ready to render.
    /// </summary>
    /// <remarks>
    /// Pictures are stitched here, in memory, as part of parsing: a picture that
    /// does not stitch fails the whole open, because showing the text without a
    /// picture the creator put there would be a different document.
    /// Called by: AgentClient.Open() makes them; both ClipManager classes and ProtectedClipForm
    /// show them.
    /// </remarks>
    public sealed class OpenedClip
    {
        /// <summary>The clip license this open belongs to.</summary>
        public string LicenseId { get; private set; }
        /// <summary>The lease just taken for this open/renewal.</summary>
        public string LeaseId { get; private set; }
        /// <summary>When the lease expires (ISO string from the agent).</summary>
        public string ExpiresAt { get; private set; }
        /// <summary>When to call Open again: 80% of the lease TTL (plan.md §3).</summary>
        public long RenewAfterMs { get; private set; }
        /// <summary>The blocks' text only, in reading order.</summary>
        public List<string> Paragraphs { get; private set; }
        /// <summary>The same blocks with their type and formatting marks.</summary>
        public List<ClipBlock> Blocks { get; private set; }
        /// <summary>Text blocks and pictures in reading order (a picture is a block of type
        /// "picture"). Word and the email window lay this out as one text; PowerPoint takes only the
        /// pictures from it, because there each picture is a shape of its own.</summary>
        public List<ClipBlock> WithPictures { get; private set; }
        /// <summary>The viewer's number, for Word to show on every page and PowerPoint around the
        /// content; null from an older agent, unless it was asked with pageMarks.</summary>
        public string ViewerNumber { get; private set; }

        /// <summary>Reads the agent's <c>open</c> reply, and joins each picture's tiles.</summary>
        /// <param name="d">The reply as JSON.</param>
        /// <returns>The clip, ready to show.</returns>
        /// <exception cref="ArgumentException">A picture has no tiles or an impossible size; the
        /// clip must not be shown.</exception>
        /// <remarks>Called by: AgentClient.Open(), and the stand-in agent in
        /// Rudrm.Word.Live.</remarks>
        internal static OpenedClip From(Dictionary<string, object> d)
        {
            // A SortedList keeps its entries ordered by key, here the block's index in the item.
            var blocks = new SortedList<long, ClipBlock>();
            foreach (var p in (System.Collections.IEnumerable)d["paragraphs"])
            {
                var pd = (Dictionary<string, object>)p;
                var block = new ClipBlock { Text = Field.Str(pd, "text") ?? "", Type = Field.Str(pd, "type") ?? "p" };
                object marks;
                if (pd.TryGetValue("marks", out marks) && marks is System.Collections.IEnumerable)
                {
                    // Each mark is [start, end, "flag"]; skip any that isn't.
                    foreach (var m in (System.Collections.IEnumerable)marks)
                    {
                        var parts = m as System.Collections.IList;
                        var flag = parts != null && parts.Count == 3 ? Convert.ToString(parts[2], CultureInfo.InvariantCulture) : null;
                        if (string.IsNullOrEmpty(flag)) continue;
                        // "k:#c0392b" is the flag k with a value; the two-letter words get a char of their own.
                        var colon = flag.IndexOf(':');
                        var value = colon > 0 ? flag.Substring(colon + 1) : null;
                        var name = colon > 0 ? flag.Substring(0, colon) : flag;
                        if (name == "sub") name = "_";
                        else if (name == "sup") name = "^";
                        if (name.Length != 1) continue;
                        block.Marks.Add(new ClipMark
                        {
                            Start = Convert.ToInt32(parts[0], CultureInfo.InvariantCulture),
                            End = Convert.ToInt32(parts[1], CultureInfo.InvariantCulture),
                            Flag = name[0],
                            Value = value,
                        });
                    }
                }
                block.Index = Field.Long(pd, "index");
                block.Place = Numbers(pd, "place", 3);
                block.Cell = Numbers(pd, "cell", 7);
                block.Align = Field.Str(pd, "align");
                block.Indent = (int)Field.Long(pd, "indent");
                block.Spacing = (int)Field.Long(pd, "spacing");
                blocks.Add(block.Index, block);
            }
            var list = new List<ClipBlock>(blocks.Values);

            // Pictures: one entry per image, its tiles stitched here, in memory. An entry that
            // doesn't stitch (bad bytes, bad geometry) fails the whole open: showing the text
            // without a picture the creator put there would be a different document.
            var all = new SortedList<long, ClipBlock>(blocks);
            object pics;
            if (d.TryGetValue("pictures", out pics) && pics is System.Collections.IEnumerable)
            {
                foreach (var p in (System.Collections.IEnumerable)pics)
                {
                    var pd = (Dictionary<string, object>)p;
                    var tiles = new List<PictureTile>();
                    foreach (var t in (System.Collections.IEnumerable)pd["tiles"])
                    {
                        var td = (Dictionary<string, object>)t;
                        tiles.Add(new PictureTile
                        {
                            Left = (int)Field.Long(td, "left"),
                            Top = (int)Field.Long(td, "top"),
                            Width = (int)Field.Long(td, "width"),
                            Height = (int)Field.Long(td, "height"),
                            Png = Convert.FromBase64String(Field.Str(td, "png") ?? ""),
                        });
                    }
                    var index = Field.Long(pd, "index");
                    all.Add(index, new ClipBlock { Index = index, Type = "picture", Picture = PictureStitcher.Stitch(tiles), Place = Numbers(pd, "place", 3) });
                }
            }
            return new OpenedClip
            {
                LicenseId = Field.Str(d, "licenseId"),
                LeaseId = Field.Str(d, "leaseId"),
                ExpiresAt = Field.Str(d, "expiresAt"),
                RenewAfterMs = Field.Long(d, "renewAfterMs"),
                Blocks = list,
                WithPictures = new List<ClipBlock>(all.Values),
                Paragraphs = list.ConvertAll(b => b.Text),
                ViewerNumber = Field.Str(d, "viewerNumber"),
            };
        }

        /// <summary>A list of exactly <paramref name="count"/> numbers, or null.</summary>
        /// <remarks>Called by: From().</remarks>
        private static int[] Numbers(Dictionary<string, object> d, string key, int count)
        {
            object v;
            var list = d.TryGetValue(key, out v) ? v as System.Collections.IList : null;
            if (list == null || list.Count != count) return null;
            var numbers = new int[count];
            for (var i = 0; i < count; i++) numbers[i] = Convert.ToInt32(list[i], CultureInfo.InvariantCulture);
            return numbers;
        }
    }
}

namespace Rudrm.Office
{
    /// <summary>The line an add-in's pane shows for a clip in the file.</summary>
    /// <remarks>Called by: Describe() in both ClipManager classes, and CoreTests.</remarks>
    public static class ClipPreview
    {
        /// <summary>How many characters of the clip's text the line quotes.</summary>
        public const int Length = 60;

        /// <summary>
        /// For a shown clip, the start of its text and then its title; for a hidden one, its title
        /// and why. The lines saying whom it is shown to are left out of the quote.
        /// </summary>
        /// <param name="title">The item's title.</param>
        /// <param name="copies">How many regions show the clip.</param>
        /// <param name="blocks">The clip's content, or null while it is hidden.</param>
        /// <param name="viewerNumber">The viewer's number, if known.</param>
        /// <param name="error">Why it is hidden, or null.</param>
        public static string Line(string title, int copies, IList<ClipBlock> blocks, string viewerNumber, string error)
        {
            var name = title + (copies > 1 ? " (" + copies + " copies)" : "");
            if (blocks == null) return name + " - hidden" + (error != null ? ": " + error : "");
            var text = string.Join(" ", blocks.Where(b => b.Type != "picture").Select(b => b.Text ?? ""));
            if (viewerNumber != null)
                text = text.Replace("[Shown to " + viewerNumber + "]", " ").Replace("Shown to " + viewerNumber, " ");
            text = string.Join(" ", text.Split((char[])null, StringSplitOptions.RemoveEmptyEntries));
            if (text.Length == 0) return "(pictures) - " + name;
            if (text.Length > Length) text = text.Substring(0, Length).TrimEnd() + "...";
            return "\"" + text + "\" - " + name;
        }
    }

    /// <summary>One clip in the open document, for the add-ins' pane. LicenseId
    /// is null for a status line that isn't a clip.</summary>
    /// <remarks>Called by: Describe() in both ClipManager classes makes them; both PendingClipsPane
    /// classes list them.</remarks>
    public sealed class InDocClip
    {
        /// <summary>Creates a pane entry; <paramref name="licenseId"/> is null for a status line.</summary>
        /// <param name="licenseId">The clip license, or null for a non-clip status line.</param>
        /// <param name="text">The line shown in the pane.</param>
        /// <remarks>Called by: Describe() in both ClipManager classes, and RefreshPending() in both
        /// panes.</remarks>
        public InDocClip(string licenseId, string text)
        {
            LicenseId = licenseId;
            Text = text;
        }

        /// <summary>The clip license, or null for a status line that isn't a clip.</summary>
        public string LicenseId { get; private set; }
        /// <summary>The line shown in the pane.</summary>
        public string Text { get; private set; }
        /// <summary>The pane line itself.</summary>
        /// <remarks>Called by: the ListBox in both PendingClipsPane classes, and Status() in both
        /// TestAutomation classes.</remarks>
        public override string ToString() { return Text; }
    }
}
