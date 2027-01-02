#!/usr/bin/env node
/**
 * @module tests/manual/drm-client
 *
 * Manual test client for RUDRM - used by site/verify/test-plan.md.
 *
 * Makes real mTLS requests with the test PKI identities and does the same
 * client-side crypto a real viewer does (ML-KEM-1024 decapsulation,
 * HKDF-SHA-384, AES-256-GCM), so the API can be exercised end-to-end without
 * a browser. Not an automated test suite - it prints what happened and the
 * tester compares it with the expected results in the test plan.
 *
 * Needs Node >= 24.7 (bundled OpenSSL 3.5: ML-KEM, ML-DSA, X25519MLKEM768).
 * The transport and crypto live in tests/lib/drm.mjs, shared with the
 * Vitest suite in tests/api.
 *
 *   node tests/manual/drm-client.mjs help
 *
 * Environment (see tests/lib/drm.mjs - TODO #103):
 *   DRM_MANAGED=1  suites provision a dedicated test stack (pki/out-test on :18443);
 *                  this CLI talks to whatever DRM_SERVER/PKI_OUT name, e.g.
 *                  DRM_MANAGED=1 DRM_SERVER=https://localhost:18443 PKI_OUT=../pki/out-test
 *   DRM_SERVER  default https://localhost:8443 (dev direct) or :18443 when DRM_MANAGED=1
 *   PKI_OUT     default <repo>/pki/out (or pki/out-test when DRM_MANAGED=1)
 */
import { request } from "node:https";
import { sign, verify } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import {
  attestDevice,
  tierEProver,
  PKI_OUT,
  SERVER,
  identity,
  http,
  errorText,
  tryJson,
  readBodyArg,
  aesGcmDecrypt,
  b64url,
  decodeToken,
  licenseSignerKey,
  lease,
  deviceKeyFor,
  deviceSigned,
  clipLease,
  makePng,
} from "../lib/drm.mjs";

/** The running Node's version, checked before anything needs ML-KEM or ML-DSA. */
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 24 || (major === 24 && minor < 7)) {
  console.error(
    `Node ${process.versions.node} is too old - need >= 24.7 for ML-KEM/ML-DSA (see site/verify/test-plan.md)`,
  );
  process.exit(2);
}

// ------------------------------------------------------------------ transport

/**
 * Return res.data, or print the HTTP error and exit 1 (manual-flow steps must not continue on a failed call).
 * Called by: tierEDevice(), cmdLicense() and cmdView().
 * @param {{status: number, data: any}} res - an answer from http()
 * @param {string} what - the step's name, for the message
 * @returns {Promise<any>} the answer's data
 */
async function must(res, what) {
  if (res.status >= 400) {
    console.log(`${what}: HTTP ${res.status} ${errorText(res)}`);
    process.exit(1);
  }
  return res.data;
}

// ------------------------------------------------------------------- commands

/**
 * Git Bash rewrites a leading-slash argument like /api/whoami into
 * C:/Program Files/Git/api/whoami. Accept api/whoami, /api/whoami, or the
 * mangled form.
 * Called by: cmdCall().
 * @param {string} p - the path as typed
 * @returns {string} the path with a leading slash
 */
function normalizePath(p) {
  const mangled = /^[A-Za-z]:[\\/]/.test(p);
  if (mangled) {
    const i = p.replace(/\\/g, "/").indexOf("/api/");
    if (i >= 0) return p.replace(/\\/g, "/").slice(i);
  }
  return p.startsWith("/") ? p : `/${p}`;
}

/**
 * `call` command: any method/path/body as `who`; prints the response and sets the exit code from the status.
 * Called by: the command switch at the end of this file, like every cmd* function here.
 * @param {string} who - identity, as in HELP
 * @param {string} method - HTTP method, any case
 * @param {string} rawPath - path as typed (see normalizePath)
 * @param {string} [bodyArg] - JSON, or @file.json; may hold templates such as `${now+1h}`
 */
async function cmdCall(who, method, rawPath, bodyArg) {
  const path = normalizePath(rawPath);
  const res = await http(who, method.toUpperCase(), path, readBodyArg(bodyArg));
  console.error(
    `[${who}] ${method.toUpperCase()} ${path} -> HTTP ${res.status}  (TLS group: ${res.group ?? "?"})`,
  );
  console.log(
    typeof res.data === "string" ? res.data : JSON.stringify(res.data, null, 2),
  );
  process.exitCode = res.status >= 400 ? 1 : 0;
}

/**
 * Tier E needs the caller's own device (threat model T-01): an attestation
 * token for the license, and a proof for every lease. device-01 is alice's, so
 * this works as alice; for anyone else the server says why not.
 * Called by: cmdLicense() and cmdView().
 * @param {string} tier - "E" or "D"
 * @returns {Promise<{attestation?: string, prove?: Function}>} empty for Tier D
 */
async function tierEDevice(tier) {
  if (tier !== "E") return {};
  const dev = (
    await must(
      await http("device-01", "GET", "/api/whoami"),
      "device-01 whoami",
    )
  ).deviceId;
  const token = await attestDevice(dev);
  console.log(`attested device-01 (${dev}) for tier E`);
  return { attestation: token, prove: tierEProver(dev) };
}

/**
 * `license` command: issue a license, verify its ML-DSA signature, and prove a tier-flipped forgery fails.
 * @param {string} who - identity, as in HELP
 * @param {string} contentId - the item
 * @param {string} [tier] - "D" or "E"
 */
async function cmdLicense(who, contentId, tier = "D") {
  const { attestation } = await tierEDevice(tier);
  const lic = await must(
    await http(who, "POST", "/api/license", { contentId, tier, attestation }),
    "license",
  );
  const t = decodeToken(lic.license);
  const pub = await licenseSignerKey(who);
  const ok = verify(null, t.signingInput, pub, t.signature);

  // Tamper check: change the tier claim, re-encode, keep the old signature.
  const forged = { ...t.payload, tier: t.payload.tier === "D" ? "E" : "D" };
  const forgedInput = Buffer.from(
    `${t.parts[0]}.${b64url(JSON.stringify(forged))}`,
    "ascii",
  );
  const forgedOk = verify(null, forgedInput, pub, t.signature);

  console.log(
    JSON.stringify(
      {
        licenseId: lic.licenseId,
        expiresAt: lic.expiresAt,
        header: t.header,
        payload: t.payload,
      },
      null,
      2,
    ),
  );
  console.log(
    `signature valid (ML-DSA-87, license-signing.crt): ${ok ? "YES" : "NO"}`,
  );
  console.log(
    `tampered copy (tier changed) verifies:           ${forgedOk ? "YES - BAD" : "NO (correct)"}`,
  );
  process.exitCode = ok && !forgedOk ? 0 : 1;
}

/**
 * Split argv into `--flag value` / bare `--flag` (=true) flags and positionals. `--flag` followed by `--other` is bare.
 * Called by: the commands that take options.
 * @param {string[]} args
 * @returns {{flags: Record<string, string | true>, positional: string[]}}
 */
function parseFlags(args) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      const name = args[i].slice(2);
      const next = args[i + 1];
      if (next === undefined || next.startsWith("--")) flags[name] = true;
      else flags[name] = args[++i];
    } else positional.push(args[i]);
  }
  return { flags, positional };
}

/**
 * Fetch + decrypt each chosen segment with the lease's DEKs; text is printed, image tiles saved under saveDir.
 * Called by: cmdView(), and again after its --wait.
 * @param {string} who - identity, as in HELP
 * @param {object} meta - the item's metadata (not used at present)
 * @param {object[]} chosen - segments to fetch, from the metadata
 * @param {object} l - a lease from lease(), with its unwrapped `deks`
 * @param {string} saveDir - folder for image tiles, made when the first one arrives
 */
async function fetchSegments(who, meta, chosen, l, saveDir) {
  for (const seg of chosen) {
    const res = await http(
      who,
      "GET",
      `/api/segment/${seg.id}?leaseId=${l.leaseId}`,
      undefined,
      { raw: true },
    );
    if (res.status >= 400) {
      console.log(
        `  segment ${seg.segmentIndex}: HTTP ${res.status} ${errorText({ data: tryJson(res.data) })}`,
      );
      continue;
    }
    const plain = aesGcmDecrypt(l.deks.get(seg.id), res.data);
    if (seg.kind === "image_tile") {
      const file = join(
        saveDir,
        `tile-${String(seg.segmentIndex).padStart(3, "0")}-x${seg.tileLeft}-y${seg.tileTop}.png`,
      );
      mkdirSync(saveDir, { recursive: true });
      writeFileSync(file, plain);
      console.log(
        `  segment ${seg.segmentIndex} (image tile ${seg.tileWidth}x${seg.tileHeight} at ${seg.tileLeft},${seg.tileTop}): ${plain.length} bytes -> ${file}`,
      );
    } else {
      console.log(
        `  segment ${seg.segmentIndex} (text): ${JSON.stringify(plain.toString("utf8"))}`,
      );
    }
  }
}

/**
 * `view` command: metadata -> license -> lease -> segments (flags: --tier, --segments idx,idx, --save dir, --renew, --wait s).
 * @param {string} who - identity, as in HELP
 * @param {string} contentId - the item
 * @param {string[]} rest - the flags
 */
async function cmdView(who, contentId, rest) {
  const { flags } = parseFlags(rest);
  const tier = flags.tier ?? "D";
  const saveDir = resolve(flags.save ?? `tiles-${who}`);

  const meta = await must(
    await http(who, "GET", `/api/content/${contentId}`),
    "content metadata",
  );
  console.log(
    `content "${meta.title}" (${meta.contentType}) - you have access via ${meta.accessVia}, tiers ${JSON.stringify(meta.yourAllowedTiers)}`,
  );

  let chosen = [...meta.segments].sort(
    (a, b) => a.segmentIndex - b.segmentIndex,
  );
  if (flags.segments) {
    const wanted = new Set(String(flags.segments).split(",").map(Number));
    chosen = chosen.filter((s) => wanted.has(s.segmentIndex));
  }

  const { attestation, prove } = await tierEDevice(tier);
  const lic = await http(who, "POST", "/api/license", {
    contentId,
    tier,
    attestation,
  });
  if (lic.status >= 400) {
    console.log(`license (tier ${tier}): HTTP ${lic.status} ${errorText(lic)}`);
    process.exit(1);
  }
  console.log(`license ${lic.data.licenseId} (tier ${tier})`);

  let l = await lease(
    who,
    lic.data.licenseId,
    chosen.map((s) => s.id),
    undefined,
    prove,
  );
  if (l.error) {
    console.log(`lease: ${l.error}`);
    process.exit(1);
  }
  console.log(
    `lease ${l.leaseId} expires ${l.expiresAt} - ${l.deks.size} segment key(s) unwrapped via ML-KEM-1024`,
  );
  await fetchSegments(who, meta, chosen, l, saveDir);

  if (flags.renew) {
    const r = await lease(
      who,
      lic.data.licenseId,
      chosen.map((s) => s.id),
      l.leaseId,
      prove,
    );
    if (r.error) console.log(`renewal: ${r.error}`);
    else
      console.log(
        `renewed: new lease ${r.leaseId} expires ${r.expiresAt} (previous ${l.leaseId} superseded)`,
      );
    if (!r.error) l = r;
  }

  if (flags.wait) {
    const secs = Number(flags.wait);
    console.log(`waiting ${secs}s, then re-fetching with the same lease...`);
    await new Promise((r) => setTimeout(r, secs * 1000));
    await fetchSegments(who, meta, chosen, l, saveDir);
    const again = await lease(
      who,
      lic.data.licenseId,
      chosen.map((s) => s.id),
      l.leaseId,
      prove,
    );
    console.log(
      `  new lease after waiting: ${again.error ?? `granted ${again.leaseId}`}`,
    );
  }
}

/**
 * `lease` command: lease the given segment ids on an existing license, print the outcome.
 * @param {string} who - identity, as in HELP
 * @param {string} licenseId - the license, which may be someone else's (the theft test)
 * @param {string} segmentIdsCsv - comma-separated segment ids
 */
async function cmdLease(who, licenseId, segmentIdsCsv) {
  const l = await lease(
    who,
    licenseId,
    String(segmentIdsCsv ?? "")
      .split(",")
      .filter(Boolean),
  );
  if (l.error) {
    console.log(`[${who}] lease on license ${licenseId}: ${l.error}`);
    process.exitCode = 1;
  } else {
    console.log(
      `[${who}] lease ${l.leaseId} granted, expires ${l.expiresAt}, ${l.deks.size} key(s) unwrapped`,
    );
  }
}

/**
 * `events` command: stream /api/events to stdout until Ctrl+C (raw https, not http(), because it never ends).
 * @param {string} who - identity, as in HELP
 */
async function cmdEvents(who) {
  console.error(`[${who}] listening on /api/events - Ctrl+C to stop`);
  const req = request(
    {
      host: SERVER.hostname,
      port: SERVER.port || 443,
      path: "/api/events",
      method: "GET",
      ca: readFileSync(join(PKI_OUT, "web", "ca-bundle.pem")),
      ...identity(who),
      headers: { accept: "text/event-stream" },
    },
    (res) => {
      console.error(`HTTP ${res.statusCode}`);
      res.on("data", (c) =>
        process.stdout.write(`${new Date().toISOString()}  ${c}`),
      );
      res.on("end", () => console.error("stream closed"));
    },
  );
  req.on("error", (e) => console.error(e.message));
  req.end();
}

/**
 * `attest` command: one cert-less attestation (flags: --device, --wrong-key, --delay s, --replay).
 * @param {string} deviceId - the device's id in the database
 * @param {string[]} rest - the flags
 */
async function cmdAttest(deviceId, rest) {
  const { flags } = parseFlags(rest);
  const device = flags.device ?? "device-01";
  const key = deviceKeyFor({ device, wrongKey: !!flags["wrong-key"] });

  // No client cert: /api/attest* authenticate the device at the application
  // layer (see CLAUDE.md "Tier E device attestation").
  const n = await http("none", "POST", "/api/attest/nonce", { deviceId });
  if (n.status >= 400) {
    console.log(`nonce: HTTP ${n.status} ${errorText(n)}`);
    process.exit(1);
  }
  const { nonce } = n.data;
  if (flags.delay)
    await new Promise((r) => setTimeout(r, Number(flags.delay) * 1000));
  const signature = sign(null, Buffer.from(nonce, "utf8"), key).toString(
    "base64",
  );
  const first = await http("none", "POST", "/api/attest", {
    deviceId,
    nonce,
    signature,
  });
  console.log(
    `attest${flags["wrong-key"] ? " (signed with a random key)" : ""}: HTTP ${first.status} ${JSON.stringify(first.data)}`,
  );
  if (flags.replay) {
    const second = await http("none", "POST", "/api/attest", {
      deviceId,
      nonce,
      signature,
    });
    console.log(
      `replay of the same nonce+signature: HTTP ${second.status} ${JSON.stringify(second.data)}`,
    );
  }
}

// ---------------------------------------------------------- clip (milestone 7)

/**
 * Device signing key from --device/--wrong-key flags (default device-01).
 * Called by: cmdPending(), cmdRedeem() and cmdClipLease().
 * @param {Record<string, string | true>} flags - from parseFlags()
 * @returns {import("node:crypto").KeyObject} the device's ML-DSA key, or a random one for --wrong-key
 */
function deviceKey(flags) {
  return deviceKeyFor({ device: flags.device, wrongKey: !!flags["wrong-key"] });
}

/**
 * `clip` command: request a clip grant (flags: --tier, --range a-b), verify its ML-DSA signature.
 * @param {string} who - identity, as in HELP
 * @param {string} contentId - the item
 * @param {string} [targetApp] - "word" or "ppt"
 * @param {string[]} [rest] - the flags
 */
async function cmdClip(who, contentId, targetApp = "word", rest = []) {
  const { flags } = parseFlags(rest);
  let range;
  if (flags.range) {
    const [a, b] = String(flags.range).split("-").map(Number);
    range = { kind: "range", startIndex: a, endIndex: b ?? a };
  }
  const res = await http(who, "POST", "/api/clip", {
    contentId,
    tier: flags.tier ?? "E",
    targetApp,
    range,
  });
  if (res.status >= 400) {
    console.log(`clip: HTTP ${res.status} ${errorText(res)}`);
    process.exitCode = 1;
    return;
  }
  const t = decodeToken(res.data.grant);
  const ok = verify(
    null,
    t.signingInput,
    await licenseSignerKey(who),
    t.signature,
  );
  console.log(
    JSON.stringify(
      { grantId: res.data.grantId, header: t.header, payload: t.payload },
      null,
      2,
    ),
  );
  console.log(`grant signature valid (ML-DSA-87): ${ok ? "YES" : "NO"}`);
  process.exitCode = ok ? 0 : 1;
}

/**
 * `pending` command: list the cert holder's redeemable clip grants, device-signed.
 * @param {string} deviceId - the device's id in the database
 * @param {string} [targetApp] - "word" or "ppt"
 * @param {string[]} [rest] - the flags
 */
async function cmdPending(deviceId, targetApp = "word", rest = []) {
  const { flags } = parseFlags(rest);
  const fields = await deviceSigned(
    deviceId,
    deviceKey(flags),
    `clip-pending\n${targetApp}`,
  );
  const res = await http(flags.who ?? "alice", "POST", "/api/clip/pending", {
    ...fields,
    targetApp,
  });
  console.log(
    `pending: HTTP ${res.status} ${JSON.stringify(res.data, null, 2)}`,
  );
}

/**
 * `redeem` command: what rudrm-agent does for the Office add-in, without Rust. Redeem the
 * grant (device-signed), lease the clip's keys, and decrypt the ciphertext the redeem returned.
 * --replay proves single use; --lease-outside probes the range bound.
 * @param {string} deviceId - the device's id in the database
 * @param {string} grantId - the grant, from the `clip` or `pending` command
 * @param {string[]} [rest] - the flags
 */
async function cmdRedeem(deviceId, grantId, rest = []) {
  const { flags } = parseFlags(rest);
  const key = deviceKey(flags);
  const fields = await deviceSigned(deviceId, key, `clip-redeem\n${grantId}`);
  const who = flags.who ?? "alice";
  const res = await http(who, "POST", "/api/clip/redeem", {
    ...fields,
    grantId,
  });
  if (res.status >= 400) {
    console.log(`redeem: HTTP ${res.status} ${errorText(res)}`);
    process.exitCode = 1;
    return;
  }
  const r = res.data;
  const lic = decodeToken(r.license);
  console.log(
    `redeemed grant ${r.grantId} -> clip license ${r.licenseId} (tier ${r.tier}, ${r.targetApp}), "${r.title}"`,
  );
  console.log(
    `license bound to ${who}'s cert (cnf.x5t#S256 = ${lic.payload.cnf["x5t#S256"].slice(0, 16)}...) and the device (dev#S256 = ${String(lic.payload.cnf["dev#S256"]).slice(0, 16)}...)`,
  );
  console.log(
    `segments returned (ciphertext only): ${r.segments.map((s) => s.index).join(", ")}`,
  );
  if (flags.replay) {
    const again = await deviceSigned(deviceId, key, `clip-redeem\n${grantId}`);
    const res2 = await http(who, "POST", "/api/clip/redeem", {
      ...again,
      grantId,
    });
    console.log(
      `second redeem of the same grant: HTTP ${res2.status} ${errorText(res2)}`,
    );
  }
  const ids = r.segments.map((s) => s.segmentId);
  const l = await clipLease(deviceId, key, r.licenseId, ids, undefined, who);
  if (l.error) {
    console.log(`clip lease: ${l.error}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `clip lease ${l.leaseId} expires ${l.expiresAt} - ${l.deks.size} key(s) unwrapped via ML-KEM-1024`,
  );
  for (const s of r.segments) {
    const plain = aesGcmDecrypt(
      l.deks.get(s.segmentId),
      Buffer.from(s.ciphertext, "base64"),
    );
    console.log(
      `  segment ${s.index} (${s.kind}): ${JSON.stringify(plain.toString("utf8"))}`,
    );
  }
  if (flags["lease-outside"]) {
    // Ask for a segment of the same content outside the clipped range.
    const res3 = await http("alice", "GET", `/api/content/${r.contentId}`);
    const outside = (res3.data?.segments ?? [])
      .filter((x) => !ids.includes(x.id))
      .map((x) => x.id);
    if (outside.length) {
      const bad = await clipLease(
        deviceId,
        key,
        r.licenseId,
        [outside[0]],
        undefined,
        who,
      );
      console.log(
        `clip lease for a segment outside the clip: ${bad.error ?? "GRANTED - BAD"}`,
      );
    }
  }
}

/**
 * `clip-lease` command: lease segment ids on a clip license, device-signed.
 * @param {string} deviceId - the device's id in the database
 * @param {string} licenseId - a clip license, from `redeem`
 * @param {string} segmentIdsCsv - comma-separated segment ids
 * @param {string[]} [rest] - the flags
 */
async function cmdClipLease(deviceId, licenseId, segmentIdsCsv, rest = []) {
  const { flags } = parseFlags(rest);
  const l = await clipLease(
    deviceId,
    deviceKey(flags),
    licenseId,
    segmentIdsCsv.split(","),
    undefined,
    flags.who ?? "alice",
  );
  console.log(
    `clip lease on license ${licenseId}: ${l.error ?? `granted ${l.leaseId}, expires ${l.expiresAt}`}`,
  );
}

/**
 * `native` command: one native-messaging round trip to rudrm-agent.
 * @param {string} exe - path to rudrm-agent
 * @param {string} json - the message
 */
async function cmdNative(exe, json) {
  // Speaks Chrome's native-messaging framing (4-byte little-endian length +
  // UTF-8 JSON) to rudrm-agent exactly as the browser would launch it.
  const child = spawn(
    resolve(exe),
    ["native-host", "chrome-extension://test-plan/"],
    {
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const msg = Buffer.from(json, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(msg.length);
  child.stdin.write(Buffer.concat([len, msg]));
  let buf = Buffer.alloc(0);
  child.stdout.on("data", (c) => {
    buf = Buffer.concat([buf, c]);
    // A chunk may hold part of a message or several, so take whole messages only.
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
      const n = buf.readUInt32LE(0);
      console.log(
        `reply (${n} bytes): ${buf.subarray(4, 4 + n).toString("utf8")}`,
      );
      buf = buf.subarray(4 + n);
      child.stdin.end();
    }
  });
  child.on("exit", (code) => console.error(`rudrm-agent exited with ${code}`));
}

/**
 * `make-image` command: write a synthetic gradient PNG (lib makePng) for upload fixtures.
 * @param {string} out - file to write
 * @param {number | string} [width]
 * @param {number | string} [height]
 */
function cmdMakeImage(out, width = 1200, height = 800) {
  writeFileSync(resolve(out), makePng(width, height));
  console.log(`wrote ${width}x${height} PNG to ${resolve(out)}`);
}

/** Usage text, printed for `help` and for any unknown command. */
const HELP = `RUDRM manual test client (site/verify/test-plan.md)

  call    <who> <METHOD> <path> [json | @file.json]   raw API request, prints status + body
  license <who> <contentId> [E|D]                     issue a license, verify its ML-DSA signature + a tampered copy
  view    <who> <contentId> [--tier D] [--segments 0,1] [--save dir] [--renew] [--wait N]
                                                       license -> lease -> fetch -> decrypt, like the viewer does
  lease   <who> <licenseId> <segmentId,segmentId,...> just the lease step, for negative tests (theft, revoked)
  events  <who>                                       print revocation events (SSE) until Ctrl+C
  attest  <deviceId> [--replay] [--wrong-key] [--delay N]
                                                       device attestation as rudrm-agent does it, without Rust
  clip    <who> <contentId> [word|ppt] [--tier E|D] [--range 0-1]
                                                       request a clip grant, verify its ML-DSA signature
  pending <deviceId> [word|ppt] [--who alice]         a person's unredeemed grants (their cert + device signature)
  redeem  <deviceId> <grantId> [--who alice] [--replay] [--lease-outside] [--wrong-key] [--device device-01]
                                                       redeem + lease + decrypt a clip as rudrm-agent does, without Rust
  clip-lease <deviceId> <licenseId> <segmentId,...> [--who alice]  just the clip lease step, for negative tests
  native  <path-to-rudrm-agent> '<json message>'        talk to rudrm-agent's native-messaging host mode
  make-image <out.png> [width height]                 write a test PNG (default 1200x800) for image content

<who> is alice | bob | carol | mallory | device-01 | none (no client cert).
JSON bodies may use \${now}, \${now+1h}, \${now-2d}, \${now+90s} and \${file:path/to/image.png}.
Server: ${SERVER.origin}   PKI: ${PKI_OUT}`;

const [cmd, ...args] = process.argv.slice(2);
try {
  switch (cmd) {
    case "call":
      await cmdCall(args[0], args[1], args[2], args[3]);
      break;
    case "license":
      await cmdLicense(args[0], args[1], args[2]);
      break;
    case "view":
      await cmdView(args[0], args[1], args.slice(2));
      break;
    case "lease":
      await cmdLease(args[0], args[1], args[2]);
      break;
    case "events":
      await cmdEvents(args[0]);
      break;
    case "attest":
      await cmdAttest(args[0], args.slice(1));
      break;
    case "clip":
      await cmdClip(args[0], args[1], args[2], args.slice(3));
      break;
    case "pending":
      await cmdPending(args[0], args[1], args.slice(2));
      break;
    case "redeem":
      await cmdRedeem(args[0], args[1], args.slice(2));
      break;
    case "clip-lease":
      await cmdClipLease(args[0], args[1], args[2], args.slice(3));
      break;
    case "native":
      await cmdNative(args[0], args[1]);
      break;
    case "make-image":
      cmdMakeImage(args[0], args[1], args[2]);
      break;
    default:
      console.log(HELP);
  }
} catch (e) {
  console.error(`error: ${e.message}`);
  if (e.code === "ECONNREFUSED")
    console.error(
      `is the mTLS server up at ${SERVER.origin}? (site/verify/test-plan.md, phase 1)`,
    );
  process.exit(1);
}
