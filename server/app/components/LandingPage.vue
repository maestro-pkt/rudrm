<script setup lang="ts">
// What someone sees before they have a certificate: what RUDRM is, why it is
// different, and how it compares. Public (no cert needed), so every asset is
// imported and ends up under /_nuxt/, one of the public paths in
// server/middleware/mtls.ts. Competitor cells are category-level and dated;
// re-check them (and .agents/product-marketing.md) before changing a claim.
import viewer from "~/assets/landing/viewer.jpg";
import create from "~/assets/landing/create.jpg";
import rules from "~/assets/landing/rules.jpg";
import inbox from "~/assets/landing/inbox.jpg";

// `reason` is set only when the visitor has no usable certificate (the sign-in notice).
defineProps<{ reason?: string }>();

const reasons = [
  {
    title: "Readers can ask for more, and the owner decides",
    body: "When access runs out, a reader asks the owner for more time. When they need to pass a part on, they share it from the viewer, never wider than what they hold. A reader can ask to print, and the owner approves each print. Every answer is the owner's, one person at a time.",
  },
  {
    title: "Into Word and PowerPoint, still protected",
    body: "Where the owner allows it, a reader sends the text, or just the selected part, into Word or PowerPoint. The copy stays locked to the reader and expires with their access, and the saved .docx or .pptx holds no readable text.",
  },
  {
    title: "Your ID on every line, and still easy to read",
    body: "Each line carries the reader's number twice: in small digits down both sides, and in Morse code in the gap between lines. It is quiet enough to read through and hard to crop out of a photo or a screenshot.",
  },
  {
    title: "Keys last minutes, not forever",
    body: "The server never sends a file you can keep. It lends a short-lived key for each part, and every renewal checks the rules again. Revoke someone and the page they have open goes blank.",
  },
  {
    title: "Post-quantum on every link",
    body: "Key exchange is hybrid ML-KEM, lease keys travel under ML-KEM-768, and licenses are signed with ML-DSA-65. What someone records today can't be opened by a quantum computer later.",
  },
  {
    title: "You run it, you hold the keys",
    body: "Your server, your certificate authority, your key store. Nothing phones home and no outside rights service sits in the path. It is open source under Apache-2.0.",
  },
  {
    title: "Rules per person, never wider than the source",
    body: "Choose who, on which devices, for how long, and whether they may share a part or clip it into Word. A share can only ever be narrower than what the sharer has.",
  },
  {
    title: "Two honest tiers",
    body: "Tier D works in any Chrome or Edge with nothing installed: watermarks, scrambled fonts, copy blocking. Tier E, on a managed Windows PC, also blocks screen capture. You pick per item and per person.",
  },
  {
    title: "A threat model that lists what is still open",
    body: "The weaknesses are published next to the strengths, with the tests that show what was fixed.",
  },
];

const useCases = [
  { title: "Board and deal papers", body: "Send a pack to named people for the week of the meeting. When the deal falls through, take it back." },
  { title: "Legal and advisers", body: "Share a draft with outside counsel, limited to the sections they need, and see who opened what." },
  { title: "Research and embargoed material", body: "Give reviewers or press a document that opens on the embargo date and closes after it." },
  { title: "HR, pay and investigations", body: "Let a manager read a case file for as long as the case runs, without a copy leaving with them." },
  { title: "Contracts and tenders", body: "Release the terms to each bidder with their own watermark, so a leak points to one reader." },
  { title: "Training and licensed content", body: "Let each learner read material for a term, with an approval step for printing and for quoting it into slides." },
];

const shots = [
  { img: rules, w: 1280, h: 800, title: "Decide the rules once", body: "Pick the devices it can be opened on, the dates it can be viewed, and what each kind of device may do: view, share, clip into Word or PowerPoint, ask to print.", alt: "The rules step of creating an item, with device kinds and dates." },
  { img: create, w: 1280, h: 800, title: "Write it, tag it, protect it", body: "Write text and add images in one document. Add tag and value notes such as author or reference; they travel with it and sit behind a fold in the viewer. Each paragraph and image is encrypted on its own.", alt: "The editor with a document and three metadata rows." },
  { img: inbox, w: 1280, h: 800, title: "Readers see what is theirs", body: "Items sent to you and parts others shared with you sit in one list. When access runs out you can ask the owner for more time instead of hitting a dead end.", alt: "The Shared with me page listing an item sent to a reader." },
];

const compare = {
  cols: ["RUDRM", "Commercial rights management", "Open-source building blocks"],
  note: "Commercial: Microsoft Purview, Seclore, Fasoo, Locklizard, Vitrium, FileOpen. Open source: PGP, age, encrypted archives, Readium LCP (e-books). Compared by category, from public documentation, on 2026-12-12. Individual products vary.",
  rows: [
    ["Where it runs", "Your own server", "Usually the vendor's cloud or keys", "Your own machines"],
    ["Source you can audit", "Yes, Apache-2.0", "No", "Yes"],
    ["Post-quantum key exchange", "Hybrid ML-KEM on every link", "None documented", "Not built in"],
    ["Protects after it is opened", "Yes: short leases, watermarks, revocation", "Yes, in most", "No. Once decrypted, it is a plain file"],
    ["Takes back an open page", "Yes, pushed within seconds", "Varies by product", "No"],
    ["Per-person rules", "Devices, dates, share, clip, print", "Yes", "No"],
    ["Readers ask for more access", "Built in: extra time, sharing a part, printing. The owner approves each one", "Usually an email to the owner or an admin", "No"],
    ["Reader identity on the page", "Digits and Morse on every line", "Watermarks in many products", "No"],
    ["Blocks screen capture", "On managed Windows only (Tier E)", "Some products, on some platforms", "No"],
    ["Needs software on the reader's PC", "Not for Tier D", "Often a viewer or plug-in", "Depends on the tool"],
    ["Word and PowerPoint", "Clips with no plaintext in the saved file", "Native in Purview, varies elsewhere", "No"],
    ["Published threat model with open findings", "Yes", "Rarely", "Varies"],
    ["Maturity and support", "Young. Open findings are published, no outside review yet", "Established, supported, certified", "Mature cryptography, no DRM"],
  ],
};
</script>

<template>
  <main class="lp">
    <section class="hero">
      <h1>Send it. Keep control of it.</h1>
      <p class="lede">
        RUDRM protects text and images with post-quantum encryption. People read in the browser they
        already have, for the time you allow, and you can take it back while they are reading.
      </p>
      <p v-if="reason" class="gate" role="status">
        <strong>Sign in with your certificate to get in.</strong>
        {{ reason.charAt(0).toUpperCase() + reason.slice(1) }}. If you were sent a certificate, install it, then close every browser window and open this page again.
      </p>
      <figure class="frame">
        <img :src="viewer" width="1280" height="800" alt="A protected document open in the viewer, with a metadata panel, a per-reader watermark and a toolbar." fetchpriority="high">
        <figcaption>A reader's view. The text is drawn through a per-session font, watermarked with their identity, and will not copy out.</figcaption>
      </figure>
    </section>

    <section aria-labelledby="why">
      <h2 id="why">Why it is different</h2>
      <ul class="reasons">
        <li v-for="r in reasons" :key="r.title">
          <h3>{{ r.title }}</h3>
          <p>{{ r.body }}</p>
        </li>
      </ul>
    </section>

    <section aria-labelledby="uses">
      <h2 id="uses">Where it fits</h2>
      <ul class="reasons uses">
        <li v-for="u in useCases" :key="u.title">
          <h3>{{ u.title }}</h3>
          <p>{{ u.body }}</p>
        </li>
      </ul>
      <p class="fine">For text and images shared with people you can name. It does not cover audio or video.</p>
    </section>

    <section aria-labelledby="how">
      <h2 id="how">What it looks like</h2>
      <div v-for="(s, i) in shots" :key="s.title" class="row" :class="{ flip: i % 2 === 1 }">
        <div class="copy">
          <h3>{{ s.title }}</h3>
          <p>{{ s.body }}</p>
        </div>
        <img :src="s.img" :width="s.w" :height="s.h" :alt="s.alt" loading="lazy">
      </div>
    </section>

    <section aria-labelledby="compare">
      <h2 id="compare">How it compares</h2>
      <div class="table-wrap" role="region" aria-label="Comparison table" tabindex="0">
        <table>
          <caption class="sr">RUDRM compared with commercial rights management and open-source building blocks</caption>
          <thead>
            <tr><th scope="col"><span class="sr">Feature</span></th><th v-for="c in compare.cols" :key="c" scope="col" :class="{ us: c === 'RUDRM' }">{{ c }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in compare.rows" :key="r[0]">
              <th scope="row">{{ r[0] }}</th>
              <td v-for="(c, j) in r.slice(1)" :key="j" :class="{ us: j === 0 }">{{ c }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="fine">{{ compare.note }}</p>
    </section>

    <section class="limits" aria-labelledby="limits">
      <h2 id="limits">What it cannot do</h2>
      <p>
        A web page cannot block a screenshot, so Tier D deters and traces; it does not prevent. Tier E
        blocks capture by the operating system, but not a phone pointed at the screen. RUDRM has no audio
        or video, no Firefox, and no Mac or web Office. It is a young project: the open findings are in the
        threat model. If you need a supported product with outside certification today, a commercial one is the safer pick.
      </p>
    </section>
  </main>
</template>

<style scoped>
.lp { max-width: 1120px; margin: 0 auto; padding: 3rem 1.5rem 5rem; }
.lp h1, .lp h2, .lp h3 { font-family: var(--pq-display); font-weight: 800; letter-spacing: -0.01em; }
.lp h1 { font-size: clamp(2.4rem, 6vw, 4.2rem); line-height: 1.05; margin: 0 0 1rem; max-width: 14ch; }
.lp h2 { font-size: 1.7rem; margin: 4.5rem 0 1.25rem; }
.lp h3 { font-size: 1.1rem; margin: 0 0 0.4rem; }
.lp p { margin: 0; }
.lede { font-size: 1.2rem; max-width: 56ch; line-height: 1.55; }
.gate { margin-top: 1.5rem; padding: 0.9rem 1.1rem; max-width: 62ch; background: var(--pq-wash); border-left: 6px solid var(--pq-brand); }

.frame { margin: 2.5rem 0 0; }
.frame img { display: block; width: 100%; height: auto; border: 3px solid var(--pq-ink); box-shadow: 14px 14px 0 var(--pq-brand); background: var(--pq-paper); }
.frame figcaption { margin-top: 1.6rem; color: var(--pq-steel); max-width: 70ch; }

.reasons { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(19rem, 1fr)); gap: 2rem 2.5rem; }
.reasons p { line-height: 1.55; max-width: 48ch; }

.row { display: grid; grid-template-columns: 1fr 1.6fr; gap: 2.5rem; align-items: center; margin-bottom: 3.5rem; }
.row.flip { grid-template-columns: 1.6fr 1fr; }
.row.flip .copy { order: 2; }
.row img { width: 100%; height: auto; border: 1px solid var(--pq-line); box-shadow: 0 1px 2px rgba(var(--pq-ink-rgb), 0.12); }
.row .copy p { line-height: 1.55; }

.table-wrap { overflow-x: auto; border: 1px solid var(--pq-line); background: var(--pq-paper); }
table { border-collapse: collapse; width: 100%; min-width: 56rem; font-size: 0.95rem; }
th, td { padding: 0.7rem 0.9rem; text-align: left; vertical-align: top; border-bottom: 1px solid var(--pq-line); }
thead th { font-weight: 700; }
tbody th { font-weight: 600; width: 16rem; }
.us { background: color-mix(in srgb, var(--pq-brand) 22%, transparent); }
thead th.us { box-shadow: inset 0 -4px 0 var(--pq-brand); }
.fine { margin-top: 0.9rem; color: var(--pq-steel); font-size: 0.85rem; max-width: 80ch; }

.limits { margin-top: 1rem; padding: 1.5rem; background: var(--pq-paper); border: 1px solid var(--pq-line); }
.limits h2 { margin-top: 0; }
.limits p { max-width: 70ch; line-height: 1.6; }

.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

@media (max-width: 820px) {
  .row, .row.flip { grid-template-columns: 1fr; gap: 1rem; }
  .row.flip .copy { order: 0; }
  .frame img { box-shadow: 8px 8px 0 var(--pq-brand); }
}
</style>
