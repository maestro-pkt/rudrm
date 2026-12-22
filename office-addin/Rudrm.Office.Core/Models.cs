// Wire models for the rudrm-agent pipe (agent/src/clip.rs). Parsed from
// JavaScriptSerializer's Dictionary<string, object> output rather than
// bound to classes, so a field the agent adds later doesn't break the
// add-in - and so ClipPackage can keep the agent's exact JSON for storage
// and hand it back to `open` unchanged.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Web.Script.Serialization;

namespace Rudrm.Office
{
    // Tiny typed reads over the agent's JSON dictionaries: missing keys read
    // as null/0 rather than throwing, so an older add-in survives a new field.
    internal static class Field
    {
        /// <summary>The value at <paramref name="key"/> as a string, or null when absent.</summary>
        public static string Str(Dictionary<string, object> d, string key)
        {
            object v;
            return d.TryGetValue(key, out v) && v != null ? Convert.ToString(v, CultureInfo.InvariantCulture) : null;
        }

        /// <summary>The value at <paramref name="key"/> as a long, or 0 when absent.</summary>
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

        internal static PendingGrant From(Dictionary<string, object> d)
        {
            var kind = Field.Str(d, "rangeKind");
            return new PendingGrant
            {
                GrantId = Field.Str(d, "grantId"),
                ContentId = Field.Str(d, "contentId"),
                Title = Field.Str(d, "title"),
                Tier = Field.Str(d, "tier"),
                RangeLabel = kind == "range" && d.ContainsKey("snippet") && d["snippet"] is bool sn && sn
                    ? "selected text"
                    : kind == "range"
                    ? string.Format("paragraphs {0}-{1}", Field.Long(d, "rangeStart") + 1, Field.Long(d, "rangeEnd") + 1)
                    : "whole item",
                ExpiresAt = Field.Str(d, "expiresAt"),
            };
        }

        /// <summary>One line for the pane list: title, range, tier.</summary>
        public override string ToString()
        {
            return string.Format("{0} ({1}, tier {2})", Title, RangeLabel, Tier);
        }
    }

    /// <summary>
    /// What redeem returns: the clip license + segment ciphertext, no keys.
    /// Safe to persist in the document - useless without a lease, and only
    /// the device the license is bound to can get one.
    /// </summary>
    public sealed class ClipPackage
    {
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
        public static ClipPackage FromRaw(Dictionary<string, object> raw)
        {
            if (raw == null || Field.Str(raw, "licenseId") == null) throw new ArgumentException("not a clip package");
            return new ClipPackage { Raw = raw };
        }

        /// <summary>Rebuilds a package from the JSON stored in the document.</summary>
        /// <param name="json">Exactly what <see cref="ToJson"/> wrote.</param>
        public static ClipPackage FromJson(string json)
        {
            return FromRaw(Json.Deserialize<Dictionary<string, object>>(json));
        }

        /// <summary>The exact JSON to store in the document's CustomXMLPart.</summary>
        /// <returns>Serialized <see cref="Raw"/>; contains no key material.</returns>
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
        /// <summary>Text blocks and pictures in reading order (a picture is a block of
        /// type "picture"). Word lays this out; PowerPoint still uses Blocks until step 4.</summary>
        public List<ClipBlock> WithPictures { get; private set; }

        internal static OpenedClip From(Dictionary<string, object> d)
        {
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
                        if (flag == null || flag.Length != 1) continue;
                        block.Marks.Add(new ClipMark
                        {
                            Start = Convert.ToInt32(parts[0], CultureInfo.InvariantCulture),
                            End = Convert.ToInt32(parts[1], CultureInfo.InvariantCulture),
                            Flag = flag[0],
                        });
                    }
                }
                block.Index = Field.Long(pd, "index");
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
                    all.Add(index, new ClipBlock { Index = index, Type = "picture", Picture = PictureStitcher.Stitch(tiles) });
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
            };
        }
    }
}

namespace Rudrm.Office
{
    /// <summary>One clip in the open document, for the add-ins' pane. LicenseId
    /// is null for a status line that isn't a clip.</summary>
    public sealed class InDocClip
    {
        /// <summary>Creates a pane entry; <paramref name="licenseId"/> is null for a status line.</summary>
        /// <param name="licenseId">The clip license, or null for a non-clip status line.</param>
        /// <param name="text">The line shown in the pane.</param>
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
        public override string ToString() { return Text; }
    }
}
