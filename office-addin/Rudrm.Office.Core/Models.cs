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
        public List<string> Paragraphs { get; private set; }

        internal static OpenedClip From(Dictionary<string, object> d)
        {
            var paragraphs = new SortedList<long, string>();
            foreach (var p in (System.Collections.IEnumerable)d["paragraphs"])
            {
                var pd = (Dictionary<string, object>)p;
                paragraphs.Add(Field.Long(pd, "index"), Field.Str(pd, "text"));
            }
            return new OpenedClip
            {
                LicenseId = Field.Str(d, "licenseId"),
                LeaseId = Field.Str(d, "leaseId"),
                ExpiresAt = Field.Str(d, "expiresAt"),
                RenewAfterMs = Field.Long(d, "renewAfterMs"),
                Paragraphs = new List<string>(paragraphs.Values),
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
