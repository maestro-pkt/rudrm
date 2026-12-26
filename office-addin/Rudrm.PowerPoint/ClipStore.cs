// plan.md §7 "Encrypted segments, the license and policy go in a
// CustomXMLPart (Word) / Presentation.CustomXMLParts (PowerPoint)". One part per document, namespace
// urn:rudrm:clips:v1:
//
//   <clips xmlns="urn:rudrm:clips:v1">
//     <clip licenseId="...">{ClipPackage JSON: license + ciphertext}</clip>
//   </clips>
//
// Nothing here is secret on its own: segment ciphertext without keys, and
// an ML-DSA-signed license bound to one device cert. Keys only ever come
// from a fresh lease, which only that device's agent can get.
//
// A CustomXMLPart is a piece of XML that Office keeps inside the file without showing it.
// XNamespace, XElement and XDocument are .NET's "LINQ to XML" classes for reading and
// building XML; Ns + "clip" is the name "clip" in our namespace.
using System.Collections.Generic;
using System.Linq;
using System.Xml.Linq;
using Rudrm.Office;
using Mso = Microsoft.Office.Core;
using PowerPoint = Microsoft.Office.Interop.PowerPoint;

namespace Rudrm.PowerPointAddIn
{
    /// <summary>
    /// Stores each presentation's key-free clip packages in one CustomXMLPart
    /// (<c>urn:rudrm:clips:v1</c>), one <c>&lt;clip&gt;</c> element per license.
    /// </summary>
    /// <remarks>
    /// plan.md says presentation/shape Tags; a CustomXMLPart holds the same
    /// data with no size worries and keeps one store format for Word and
    /// PowerPoint. Nothing here is secret on its own: ciphertext without keys,
    /// and a license bound to one device cert - keys only ever come from a
    /// fresh lease that only that device's agent can get.
    /// Called by: ClipManager.
    /// </remarks>
    internal static class ClipStore
    {
        /// <summary>The CustomXMLPart namespace holding all clip packages.</summary>
        public const string Namespace = "urn:rudrm:clips:v1";
        /// <summary>The same namespace in the form LINQ to XML needs.</summary>
        private static readonly XNamespace Ns = Namespace;

        /// <summary>All stored clip packages in the presentation, keyed by license id.</summary>
        /// <param name="doc">The presentation to read.</param>
        /// <returns>An empty dictionary when the presentation holds no clips.</returns>
        /// <remarks>Called by: ClipManager.Attach().</remarks>
        public static Dictionary<string, ClipPackage> Load(PowerPoint.Presentation doc)
        {
            var result = new Dictionary<string, ClipPackage>();
            var part = FindPart(doc);
            if (part == null) return result;
            foreach (var el in XDocument.Parse(part.XML).Root.Elements(Ns + "clip"))
            {
                var pkg = ClipPackage.FromJson(el.Value);
                result[pkg.LicenseId] = pkg;
            }
            return result;
        }

        /// <summary>Store (or replace) one clip package in the presentation.</summary>
        /// <param name="doc">The presentation to write to.</param>
        /// <param name="pkg">The key-free package to store.</param>
        /// <remarks>Called by: ClipManager.InsertAsync().</remarks>
        public static void Add(PowerPoint.Presentation doc, ClipPackage pkg)
        {
            var part = FindPart(doc);
            var xml = part != null ? XDocument.Parse(part.XML) : new XDocument(new XElement(Ns + "clips"));
            xml.Root.Elements(Ns + "clip").Where(e => (string)e.Attribute("licenseId") == pkg.LicenseId).Remove();
            xml.Root.Add(new XElement(Ns + "clip", new XAttribute("licenseId", pkg.LicenseId), pkg.ToJson()));
            // Replace rather than edit node-by-node: simpler, and the part is small.
            if (part != null) part.Delete();
            doc.CustomXMLParts.Add(xml.ToString(SaveOptions.DisableFormatting));
        }

        /// <summary>Finds the presentation's clip part.</summary>
        /// <param name="doc">The presentation to look in.</param>
        /// <returns>The part, or null when there is none yet.</returns>
        /// <remarks>Called by: Load() and Add().</remarks>
        private static Mso.CustomXMLPart FindPart(PowerPoint.Presentation doc)
        {
            foreach (Mso.CustomXMLPart p in doc.CustomXMLParts.SelectByNamespace(Namespace)) return p;
            return null;
        }
    }
}
