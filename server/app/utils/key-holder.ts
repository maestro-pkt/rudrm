/**
 * @module utils/key-holder
 * Who holds the lease keys for what the viewer page shows.
 *
 * Tier D: a Web Worker in this page (app/workers/decrypt-worker.ts) — keys
 * and decrypted segments stay in the Worker so page scripts, DOM scrape or
 * DevTools never see them; this module only posts segment ciphertext in and
 * plaintext out. Tier E: rudrm-agent, outside the page
 * (agent/src/viewer.rs TierESession) over the WebView2 bridge — the page
 * asks it for a lease request this device signs, hands it the server's
 * answer, and sends it ciphertext; no key ever reaches the page. Both are
 * the KeyHolder interface below: leaseRequest() also returns the device
 * proof for Tier E (Tier D returns none), and the page's plaintext cache
 * for re-render-after-blur is held by each holder, agent-side state being
 * keys-only (the agent keeps no plaintext).
 */
// Who holds the lease keys for what the viewer page shows.
//
// Tier D: a Worker in this page (app/workers/decrypt-worker.ts).
// Tier E: rudrm-agent, outside the page (agent/src/viewer.rs TierESession).
// The page asks it for a lease request this device signs, hands it the
// server's answer, and sends it ciphertext; no key ever reaches the page.
import { agentBridge, type DeviceProof } from "~/utils/drm-extension";

export interface MlKemJwk {
  kty: "AKP";
  alg: "ML-KEM-768";
  pub: string;
}

export interface LeaseResponse {
  leaseId: string;
  kemCiphertext: string;
  segments: { segmentId: string; wrappedKey: string }[];
  /** The person's own annotation layer on the item, if there is one. */
  annotations?: { layerId: string; wrappedKey: string; keptUntil: string };
}

/** Every key in a lease. To a holder, the annotation layer is one more id to decrypt. */
const leaseKeys = ({ segments, annotations: a }: LeaseResponse) =>
  a ? [...segments, { segmentId: a.layerId, wrappedKey: a.wrappedKey }] : segments;

export interface KeyHolder {
  readonly kind: "worker" | "agent";
  /** A fresh ML-KEM key for the next lease, and, for Tier E, the device's proof over it. */
  leaseRequest(licenseId: string, segmentIds: string[], previousLeaseId?: string): Promise<{ clientKemPub: MlKemJwk; deviceProof?: DeviceProof }>;
  /** Unwrap the segment keys of the lease the server granted. */
  acceptLease(lease: LeaseResponse): Promise<void>;
  decrypt(segmentId: string, blob: Uint8Array): Promise<Uint8Array>;
  /** Plaintext decrypted earlier, for the re-render after a blur; null if there is none. */
  cached(segmentId: string): Promise<Uint8Array | null>;
  /** Drop every key and plaintext. Final. */
  wipe(): Promise<void>;
}

function waitForMessage(w: Worker, type: string): Promise<any> {
  return new Promise((resolve) => {
    const handler = (e: MessageEvent) => {
      if (e.data?.type === type) {
        w.removeEventListener("message", handler);
        resolve(e.data);
      }
    };
    w.addEventListener("message", handler);
  });
}

export function workerKeyHolder(worker: Worker): KeyHolder {
  const plaintextOf = (segmentId: string, timeoutMs: number | null, post: () => void) =>
    new Promise<Uint8Array | null>((resolve) => {
      const handler = (e: MessageEvent) => {
        if (e.data?.type === "segment-plaintext" && e.data.segmentId === segmentId) done(new Uint8Array(e.data.plaintext));
      };
      const done = (value: Uint8Array | null) => {
        clearTimeout(timer);
        worker.removeEventListener("message", handler);
        resolve(value);
      };
      const timer = timeoutMs === null ? undefined : setTimeout(() => done(null), timeoutMs);
      worker.addEventListener("message", handler);
      post();
    });

  return {
    kind: "worker",
    async leaseRequest() {
      const pubkey = waitForMessage(worker, "pubkey");
      worker.postMessage({ type: "init" });
      return { clientKemPub: (await pubkey).jwk };
    },
    async acceptLease(lease) {
      const ack = waitForMessage(worker, "lease-ready-ack");
      worker.postMessage({
        type: "lease-ready",
        leaseId: lease.leaseId,
        kemCiphertextB64: lease.kemCiphertext,
        segments: leaseKeys(lease).map((s) => ({ segmentId: s.segmentId, wrappedKeyB64: s.wrappedKey })),
      });
      await ack;
    },
    async decrypt(segmentId, blob) {
      const ciphertext = blob.slice().buffer;
      return (await plaintextOf(segmentId, null, () =>
        worker.postMessage({ type: "decrypt-segment", segmentId, kind: "", ciphertext }, [ciphertext]),
      ))!;
    },
    cached: (segmentId) => plaintextOf(segmentId, 500, () => worker.postMessage({ type: "get-cached", segmentId })),
    async wipe() {
      const ack = waitForMessage(worker, "wipe-ack");
      worker.postMessage({ type: "wipe" });
      // Terminate after the ack, or regardless after a moment.
      await Promise.race([ack, new Promise((resolve) => setTimeout(resolve, 500))]);
      worker.terminate();
    },
  };
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function agentKeyHolder(): KeyHolder {
  // The agent keeps no plaintext, so the page caches it, as the Worker does.
  const plaintext = new Map<string, Uint8Array>();
  let wiped = false;
  return {
    kind: "agent",
    async leaseRequest(licenseId, segmentIds, previousLeaseId) {
      const r = await agentBridge("tier-e-lease-key", { licenseId, segmentIds, previousLeaseId });
      return { clientKemPub: r.clientKemPub as MlKemJwk, deviceProof: r.deviceProof as DeviceProof };
    },
    async acceptLease(lease) {
      const { leaseId, kemCiphertext } = lease;
      await agentBridge("tier-e-unwrap", { leaseId, kemCiphertext, segments: leaseKeys(lease) });
    },
    async decrypt(segmentId, blob) {
      const r = await agentBridge("decrypt", { segmentId, blob: toBase64(blob) });
      const bytes = Uint8Array.from(atob(String(r.plaintext)), (c) => c.charCodeAt(0));
      // A wipe may have come while the agent was answering.
      if (!wiped) plaintext.set(segmentId, bytes);
      return bytes;
    },
    cached: async (segmentId) => plaintext.get(segmentId) ?? null,
    async wipe() {
      wiped = true;
      plaintext.clear();
      await agentBridge("wipe").catch(() => {});
    },
  };
}
