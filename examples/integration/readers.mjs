#!/usr/bin/env node
/**
 * Show who has read your items.
 *
 *   node readers.mjs
 *
 * Settings come from the environment: RUDRM_URL (https://host[:port]), RUDRM_P12 (your .p12 file),
 * RUDRM_P12_PASSWORD and, for a server whose certificate your computer doesn't already trust,
 * RUDRM_CA (a PEM file). Needs Node 24.7 or later. See site/reference/scripting.md.
 */
import { readFileSync } from "node:fs";
import { request } from "node:https";

const { RUDRM_URL, RUDRM_P12, RUDRM_P12_PASSWORD, RUDRM_CA } = process.env;
const tls = {
  pfx: readFileSync(RUDRM_P12),
  passphrase: RUDRM_P12_PASSWORD,
  ...(RUDRM_CA ? { ca: readFileSync(RUDRM_CA) } : {}),
};

function get(path) {
  return new Promise((resolve, reject) => {
    request(new URL(path, RUDRM_URL), tls, (response) => {
      let text = "";
      response
        .setEncoding("utf8")
        .on("data", (chunk) => (text += chunk))
        .on("end", () => {
          const data = JSON.parse(text);
          if (response.statusCode >= 400)
            reject(
              new Error(
                `${path}: ${response.statusCode} ${data.statusMessage}`,
              ),
            );
          else resolve(data);
        });
    })
      .on("error", reject)
      .end();
  });
}

for (const item of (await get("/api/content?limit=10")).rows) {
  console.log(`${item.title} (${item.status})`);
  for (const r of (await get(`/api/content/${item.id}/readers`)).readers) {
    const read = r.openCount
      ? `opened ${r.openCount} time(s), ${r.partsSeen ?? "?"} of ${r.partsTotal} parts on screen`
      : "not opened";
    console.log(`  ${r.email}: ${read}`);
  }
}
