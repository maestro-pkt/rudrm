// plan.md §7 "Encrypted segments, the license and policy go in a
// CustomXMLPart (Word)". One part per document, namespace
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
// A CustomXMLPart is a piece of XML that Office keeps inside the document file without showing
// it. XNamespace, XElement and XDocument are .NET's "LINQ to XML" classes for reading and
// building XML; Ns + "clip" is the name "clip" in our namespace.
using System.Collections.Generic;
using System.Linq;
using System.Xml.Linq;
using Rudrm.Office;
using Mso = Microsoft.Office.Core;
using Word = Microsoft.Office.Interop.Word;

namespace Rudrm.WordAddIn
{
    /// <summary>
    /// Stores each document's key-free clip packages in one CustomXMLPart
    /// (<c>urn:rudrm:clips:v1</c>), one <c>&lt;clip&gt;</c> element per license.
    /// </summary>
    /// <remarks>
    /// Nothing here is secret on its own: segment ciphertext without keys, and
    /// an ML-DSA-signed license bound to one device cert. Keys only ever come
    /// from a fresh lease, which only that device's agent can get.
    /// Called by: ClipManager, and Rudrm.Word.Live.
    /// </remarks>
    internal static class ClipStore
    {
        /// <summary>The CustomXMLPart namespace holding all clip packages.</summary>
        public const string Namespace = "urn:rudrm:clips:v1";
        /// <summary>The same namespace in the form LINQ to XML needs.</summary>
        private static readonly XNamespace Ns = Namespace;

        /// <summary>All stored clip packages in the document, keyed by license id.</summary>
        /// <param name="doc">The document to read.</param>
        /// <returns>An empty dictionary when the document holds no clips.</returns>
        /// <remarks>Called by: ClipManager.Attach().</remarks>
        public static Dictionary<string, ClipPackage> Load(Word.Document doc)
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

        /// <summary>Store (or replace) one clip package in the document.</summary>
        /// <param name="doc">The document to write to.</param>
        /// <param name="pkg">The key-free package to store.</param>
        /// <remarks>Called by: ClipManager.InsertAsync(), and AddClip() in
        /// Rudrm.Word.Live.</remarks>
        public static void Add(Word.Document doc, ClipPackage pkg)
        {
            var part = FindPart(doc);
            var xml = part != null ? XDocument.Parse(part.XML) : new XDocument(new XElement(Ns + "clips"));
            xml.Root.Elements(Ns + "clip").Where(e => (string)e.Attribute("licenseId") == pkg.LicenseId).Remove();
            xml.Root.Add(new XElement(Ns + "clip", new XAttribute("licenseId", pkg.LicenseId), pkg.ToJson()));
            // Replace rather than edit node-by-node: simpler, and the part is small.
            if (part != null) part.Delete();
            doc.CustomXMLParts.Add(xml.ToString(SaveOptions.DisableFormatting));
        }

        /// <summary>Finds the document's clip part.</summary>
        /// <param name="doc">The document to look in.</param>
        /// <returns>The part, or null when there is none yet.</returns>
        /// <remarks>Called by: Load() and Add().</remarks>
        private static Mso.CustomXMLPart FindPart(Word.Document doc)
        {
            foreach (Mso.CustomXMLPart p in doc.CustomXMLParts.SelectByNamespace(Namespace)) return p;
            return null;
        }
    }
}
