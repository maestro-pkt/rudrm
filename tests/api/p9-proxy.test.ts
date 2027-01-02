/**
 * @module tests/api/p9-proxy.test
 * site/verify/test-plan.md P9-56 and P9-57: the passthrough proxy (deploy/proxy).
 * The rest of the suite also passes through it with DRM_SERVER=https://localhost:443,
 * which covers mTLS, the hybrid key exchange and live events end to end; these tests cover what
 * only the proxy changes: who the server thinks the caller is.
 * Skipped unless the proxy is running. Requests "from another machine" are made from inside
 * the nuxt-mtls container, whose address differs from the host's.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { CONTAINERS, http } from "../lib/drm.mjs";

/**
 * Whether this container is running.
 * Called by: `enabled`, as this module loads.
 */
function running(name: string): boolean {
  try {
    return (
      execFileSync(
        "docker",
        ["ps", "--filter", `name=^${name}$`, "--format", "{{.Names}}"],
        { encoding: "utf8" },
      ).trim() === name
    );
  } catch {
    return false;
  }
}
/** Whether the proxy and the server both run. */
const enabled = running(CONTAINERS.proxy) && running(CONTAINERS.nuxtMtls);

/**
 * Runs a script with node inside nuxt-mtls and returns its stdout.
 * Called by: statuses(), shownFor() and P9-57.
 */
function inServerContainer(script: string): string {
  return execFileSync(
    "docker",
    ["exec", CONTAINERS.nuxtMtls, "node", "--input-type=module", "-e", script],
    { encoding: "utf8", timeout: 60_000 },
  );
}

/**
 * A script that POSTs /api/attest/nonce `count` times to `url` (no client cert, as a device would),
 * and prints the status codes. The body is irrelevant: the rate limit runs first.
 * Called by: statuses().
 */
const nonceBurst = (url: string, count: number) => `
  import https from "node:https";
  import { readFileSync } from "node:fs";
  // The server certificate names localhost; check it against the test CA (mounted at /pki).
  const agent = new https.Agent({ ca: readFileSync("/pki/web/ca-bundle.pem"), ecdhCurve: "X25519MLKEM768", keepAlive: true });
  const one = () => new Promise((ok) => {
    const req = https.request(${JSON.stringify(url)} + "/api/attest/nonce", { method: "POST", agent,
      servername: "localhost", headers: { "content-type": "application/json" } },
      (res) => { res.resume(); res.on("end", () => ok(res.statusCode)); });
    req.on("error", (e) => ok("error " + e.code));
    req.end(JSON.stringify({ deviceId: "00000000-0000-0000-0000-000000000000" }));
  });
  const out = [];
  for (let i = 0; i < ${count}; i++) out.push(await one());
  console.log(JSON.stringify(out));
  agent.destroy();
`;
/**
 * Runs nonceBurst() in the server's container.
 * Called by: P9-56.
 */
const statuses = (url: string, count: number): (number | string)[] =>
  JSON.parse(inServerContainer(nonceBurst(url, count)));

describe.skipIf(!enabled)("P9 passthrough proxy", () => {
  it("P9-56 rate limits behind the proxy count the real client, not the proxy", async () => {
    // Use up this container's allowance through the proxy (burst 60, refills 2 per second).
    const viaProxy = statuses("https://proxy:443", 70); // service name on either project network
    expect(
      viaProxy.filter((s) => s === 429).length,
      JSON.stringify(viaProxy),
    ).toBeGreaterThan(0);

    // The same client without the proxy is the same caller, so it's still limited ...
    // By its address on the proxy's network: the server has one per network, and only from this one
    // is it the caller the proxy saw.
    const front = execFileSync(
      "docker",
      [
        "inspect",
        "-f",
        `{{(index .NetworkSettings.Networks "${CONTAINERS.network("front")}").IPAddress}}`,
        CONTAINERS.nuxtMtls,
      ],
      { encoding: "utf8" },
    ).trim();
    const direct = statuses(`https://${front}:8443`, 3);
    expect(direct, "direct to :8443 from the same container").toContain(429);

    // ... while another client through the same proxy is not.
    const res = await http("none", "POST", "/api/attest/nonce", {
      deviceId: "00000000-0000-0000-0000-000000000000",
    });
    expect(res.status, "the host through the proxy").not.toBe(429);
  });

  it("P9-57 the proxy-protocol port accepts only the proxy: anyone else is cut off, even with a valid header", () => {
    const out = inServerContainer(`
      import net from "node:net";
      const s = net.connect(8445, "127.0.0.1", () => s.write("PROXY TCP4 9.9.9.9 10.0.0.1 1234 443\\r\\n"));
      let data = 0;
      s.on("data", (d) => { data += d.length; });
      s.on("error", () => {});
      s.on("close", () => { console.log(JSON.stringify({ closed: true, data })); process.exit(0); });
      setTimeout(() => { console.log(JSON.stringify({ closed: false, data })); process.exit(0); }, 8000);
    `);
    expect(JSON.parse(out)).toEqual({ closed: true, data: 0 });
  });

  it("P9-96 logs.localhost is served only when the front door is bound to 127.0.0.1", () => {
    // A second proxy with the real one's template and certificates, differing only in PROXY_BIND.
    // Returns the CN of the certificate it shows for logs.localhost, or why there was none. (The
    // app's proxy-protocol port trusts only `proxy`, so "goes to the app" ends as a cut connection.)
    const image = execFileSync(
      "docker",
      ["inspect", "-f", "{{.Config.Image}}", CONTAINERS.proxy],
      { encoding: "utf8" },
    ).trim();
    /** What that proxy shows when it is bound to `bind`. */
    const shownFor = (bind: string): string => {
      const name = `${CONTAINERS.proxy}-bind-test`;
      execFileSync("docker", [
        "run",
        "-d",
        "--rm",
        "--name",
        name,
        "--network",
        CONTAINERS.network("front"),
        "--volumes-from",
        `${CONTAINERS.proxy}:ro`,
        "-e",
        `PROXY_BIND=${bind}`,
        "-e",
        "NGINX_ENVSUBST_OUTPUT_DIR=/etc/nginx",
        "-e",
        "NGINX_ENVSUBST_FILTER=^PROXY_BIND$",
        image,
      ]);
      try {
        return inServerContainer(`
          import tls from "node:tls";
          const attempt = (left) => {
            const s = tls.connect({ host: "${name}", port: 443, servername: "logs.localhost", rejectUnauthorized: false,
              ecdhCurve: "X25519MLKEM768:X25519" }, () => { console.log(s.getPeerCertificate().subject.CN); process.exit(0); });
            s.on("error", (e) => {
              if (left && ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"].includes(e.code)) return setTimeout(attempt, 500, left - 1);
              console.log("cut off: " + e.code); process.exit(0);
            });
          };
          attempt(20);
        `).trim();
      } finally {
        execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
      }
    };
    expect(shownFor("127.0.0.1")).toBe("logs.rudrm.internal");
    expect(shownFor("0.0.0.0")).toBe("cut off: ECONNRESET");
  });

  it("P9-97 seeding with SEED_ADMIN_CERT adds that administrator and none of the sample people", () => {
    const out = execFileSync(
      "docker",
      [
        "exec",
        "-e",
        "SEED_ADMIN_CERT=/pki/web/users/alice.crt",
        CONTAINERS.nuxtMtls,
        "npm",
        "run",
        "db:seed",
      ],
      { encoding: "utf8", timeout: 60_000 },
    );
    expect(out).toContain("seeded administrator alice@");
    expect(out).not.toMatch(/seeded (user|device)/);
  });
});
