// Fail fast with a clear message instead of 100 connection errors.
import { http, nodeVersionOk, PKI_OUT, SERVER } from "../lib/drm.mjs";
import { existsSync } from "node:fs";
import { join } from "node:path";

export default async function setup() {
  if (!nodeVersionOk()) {
    throw new Error(`Node ${process.versions.node} is too old: ML-KEM/ML-DSA need Node >= 24.7`);
  }
  if (!existsSync(join(PKI_OUT, "classical", "users", "alice.crt"))) {
    throw new Error(`no test PKI at ${PKI_OUT}: run pki/make-pki.sh first (pki/README.md)`);
  }
  try {
    const res = await http("alice", "GET", "/api/whoami");
    if (res.status !== 200) {
      throw new Error(`alice's /api/whoami returned ${res.status}: is the DB seeded (npm run db:seed)?`);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ECONNREFUSED") {
      throw new Error(`no server at ${SERVER.origin}: docker compose --profile pki up -d nuxt-mtls (deploy/)`);
    }
    throw e;
  }
}
