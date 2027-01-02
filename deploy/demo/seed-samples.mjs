/**
 * Posts the demo's sample files as the person named by DEMO_SAMPLE_OWNER, who signs with the
 * certificate given here. A title they already have open is skipped. See README.md.
 *
 *   PFX_PASSPHRASE=... node seed-samples.mjs --server https://example.rudrm.org --pfx hr.p12
 *   node seed-samples.mjs --server <url> --cert hr.crt --key hr.key [--ca ca-bundle.pem]
 *
 * Needs Node 24.7 or later, and nothing from npm.
 */
import { readFileSync } from "node:fs";
import { request } from "node:https";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    server: { type: "string" },
    pfx: { type: "string" },
    cert: { type: "string" },
    key: { type: "string" },
    ca: { type: "string" },
  },
});
if (!args.server || !(args.pfx || (args.cert && args.key))) {
  console.error(
    "usage: node seed-samples.mjs --server <url> (--pfx <file> | --cert <pem> --key <pem>) [--ca <pem>]",
  );
  process.exit(2);
}
const file = (path) => (path ? readFileSync(path) : undefined);
const identity = args.pfx
  ? { pfx: file(args.pfx), passphrase: process.env.PFX_PASSPHRASE }
  : { cert: file(args.cert), key: file(args.key) };

/** One JSON request with the owner's certificate. Throws on any answer but 2xx. */
function call(method, path, body) {
  const payload = body && Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = request(
      new URL(path, args.server),
      {
        method,
        ...identity,
        ca: file(args.ca),
        ecdhCurve: "X25519MLKEM768",
        headers: payload && {
          "content-type": "application/json",
          "content-length": payload.length,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if (res.statusCode >= 300)
            return reject(
              new Error(
                `${method} ${path}: ${res.statusCode} ${text.slice(0, 300)}`,
              ),
            );
          resolve(JSON.parse(text));
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

const here = dirname(fileURLToPath(import.meta.url));
const examples = join(here, "../../docs/examples");
const sample = (name) => readFileSync(join(examples, name), "utf8");

/** The script itself, out of the page that docs/examples/unicorn-musical/source/build.mjs writes. */
function musical() {
  const page = readFileSync(
    join(examples, "unicorn-musical/paste-into-rudrm.html"),
    "utf8",
  );
  const pieces = [
    ...page.matchAll(/<\/h1><div>([\s\S]*?)<\/div><\/section>/g),
  ].map((m) => m[1]);
  if (!pieces.length)
    throw new Error("no script found in paste-into-rudrm.html");
  return pieces.join("\n");
}

const page = (footer) => ({
  size: "a4",
  landscape: false,
  margin: "normal",
  header: "",
  footer,
});
const SAMPLES = [
  {
    title: "Everybody Wants to Be a Unicorn (a musical)",
    html: musical(),
    page: page("Everybody Wants to Be a Unicorn • Actor's Script"),
    rights: {
      canShare: true,
      canShareWhole: true,
      canClipWord: true,
      canClipPpt: true,
    },
  },
  {
    title: "Acme Safety Inc.: your promotion and compensation",
    html: sample("acme-safety-promotion.html"),
    page: page("Personal and confidential. Sample document, not a real offer."),
    rights: { canAnnotate: false },
  },
  {
    title: "Reasonable Rights Management (research paper)",
    html: sample("reasonable-rights-management.html"),
    page: page("Reasonable Rights Management"),
    rights: { canShare: true, canShareWhole: true, canClipWord: true },
  },
  {
    title: "DRAFT: Mutual Confidentiality Agreement",
    html: sample("draft-mutual-confidentiality-agreement.html"),
    page: page("DRAFT 3. Not for signature."),
    rights: { canShare: true, canShareWhole: true },
  },
];

const mine = [];
for (let offset = 0, total = 1; offset < total; offset += 100) {
  const list = await call("GET", `/api/content?limit=100&offset=${offset}`);
  total = list.total;
  mine.push(...list.rows);
}
const now = new Date();
const later = new Date(now);
later.setFullYear(later.getFullYear() + 5);
for (const s of SAMPLES) {
  if (mine.some((row) => row.title === s.title && row.status === "active")) {
    console.log(`already there: ${s.title}`);
    continue;
  }
  await call("POST", "/api/content", {
    title: s.title,
    contentType: "document",
    html: s.html,
    page: s.page,
    notBefore: now.toISOString(),
    notAfter: later.toISOString(),
    allowedTiers: ["D"],
    policies: [{ tier: "D", ...s.rights }],
    recipients: [],
  });
  console.log(`created: ${s.title}`);
}
