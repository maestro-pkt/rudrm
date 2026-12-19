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
    internal static class Field
    {
        public static string Str(Dictionary<string, object> d, string key)
        {
            object v;
            return d.TryGetValue(key, out v) && v != null ? Convert.ToString(v, CultureInfo.InvariantCulture) : null;
        }

        public static long Long(Dictionary<string, object> d, string key)
        {
            object v;
            return d.TryGetValue(key, out v) && v != null ? Convert.ToInt64(v, CultureInfo.InvariantCulture) : 0;
        }
    }

    public sealed class PendingGrant
    {
        public string GrantId { get; private set; }
        public string ContentId { get; private set; }
        public string Title { get; private set; }
        public string Tier { get; private set; }
        public string RangeLabel { get; private set; }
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

        public Dictionary<string, object> Raw { get; private set; }
        public string LicenseId { get { return Field.Str(Raw, "licenseId"); } }
        public string GrantId { get { return Field.Str(Raw, "grantId"); } }
        public string Title { get { return Field.Str(Raw, "title"); } }
        public string TargetApp { get { return Field.Str(Raw, "targetApp"); } }

        public static ClipPackage FromRaw(Dictionary<string, object> raw)
        {
            if (raw == null || Field.Str(raw, "licenseId") == null) throw new ArgumentException("not a clip package");
            return new ClipPackage { Raw = raw };
        }

        public static ClipPackage FromJson(string json)
        {
            return FromRaw(Json.Deserialize<Dictionary<string, object>>(json));
        }

        public string ToJson()
        {
            return Json.Serialize(Raw);
        }
    }

    public sealed class OpenedClip
    {
        public string LicenseId { get; private set; }
        public string LeaseId { get; private set; }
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
        public InDocClip(string licenseId, string text)
        {
            LicenseId = licenseId;
            Text = text;
        }

        public string LicenseId { get; private set; }
        public string Text { get; private set; }
        public override string ToString() { return Text; }
    }
}
