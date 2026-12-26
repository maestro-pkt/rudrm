/**
 * @module utils/key-holder
 * Who holds the lease keys for what the viewer page shows.
 *
 * Tier D: a Web Worker in this page (app/workers/decrypt-worker.ts) — keys
 * stay in the Worker, so page scripts never hold one; this module posts segment
 * ciphertext in and gets the plaintext back, for the page to draw. Tier E: rudrm-agent, outside the page
 * (agent/src/viewer.rs TierESession) over the WebView2 bridge — the page
 * asks it for a lease request this device signs, hands it the server's
 * answer, and sends it ciphertext; no key ever reaches the page. Both are
 * the KeyHolder interface below: leaseRequest() also returns the device
 * proof for Tier E (Tier D returns none). The plaintext kept for a re-render
 * after a blur is in the Worker for Tier D, and in this page for Tier E,
 * because the agent keeps no plaintext.
 *
 * Used by pages/viewer/[id].vue, which makes one holder per view.
 */
import { agentBridge, type DeviceProof } from "~/utils/drm-extension";

/** An ML-KEM-768 public key as a JWK ("AKP": algorithm key pair), base64url in `pub`. */
export interface MlKemJwk {
  kty: "AKP";
  alg: "ML-KEM-768";
  pub: string;
}

/**
 * The parts of POST /api/lease's answer that a holder needs. Wrapped keys are iv || tag ||
 * ciphertext, in base64.
 */
export interface LeaseResponse {
  leaseId: string;
  kemCiphertext: string;
  segments: { segmentId: string; wrappedKey: string }[];
  /** The person's own annotation layer on the item, if there is one. */
  annotations?: { layerId: string; wrappedKey: string; keptUntil: string };
}

/**
 * Every key in a lease. To a holder, the annotation layer is one more id to decrypt.
 * Called by: acceptLease() of both holders.
 */
const leaseKeys = ({ segments, annotations: a }: LeaseResponse) =>
  a ? [...segments, { segmentId: a.layerId, wrappedKey: a.wrappedKey }] : segments;

/**
 * What the viewer page needs from whoever holds the keys. The page calls these in requestLease(),
 * renderAll(), loadAnnotations() and endView().
 */
export interface KeyHolder {
  readonly kind: "worker" | "agent";
  /** A fresh ML-KEM key for the next lease, and, for Tier E, the device's proof over it. */
  leaseRequest(licenseId: string, segmentIds: string[], previousLeaseId?: string): Promise<{ clientKemPub: MlKemJwk; deviceProof?: DeviceProof }>;
  /** Unwrap the segment keys of the lease the server granted. */
  acceptLease(lease: LeaseResponse): Promise<void>;
  /** Decrypt one stored blob (iv || tag || ciphertext) with that segment's key. */
  decrypt(segmentId: string, blob: Uint8Array): Promise<Uint8Array>;
  /** Plaintext decrypted earlier, for the re-render after a blur; null if there is none. */
  cached(segmentId: string): Promise<Uint8Array | null>;
  /** Drop every key and plaintext. Final. */
  wipe(): Promise<void>;
}

/**
 * The Tier D holder: passes each call to the decrypt Worker as a message. Every call rejects,
 * rather than waiting for ever, when the Worker reports an error or fails altogether.
 * Called by: pages/viewer/[id].vue, on mount.
 * @param worker - a new decrypt-worker.ts; wipe() terminates it
 */
export function workerKeyHolder(worker: Worker): KeyHolder {
  // Set once the Worker fails altogether, such as when its script doesn't load.
  let failed: Error | null = null;
  worker.addEventListener("error", () => {
    failed = new Error("the decryption worker failed");
  });

  /**
   * Post a request and wait for its answer. The listeners are added before posting, so the answer
   * can't be missed.
   * Called by: every method below.
   * @param post - sends the request
   * @param type - the answer's message type
   * @param segmentId - for a segment's plaintext, which one; other segments may be under way
   * @param timeoutMs - give up with null after this; without it, wait for the answer
   * @returns the answer's data, or null after the time limit
   * @throws when the Worker reports an error for this request, or has failed
   */
  const ask = (post: () => void, type: string, segmentId?: string, timeoutMs?: number) =>
    new Promise<any>((resolve, reject) => {
      if (failed) return reject(failed);
      /** Take this request's answer, or its error. */
      const onMessage = (e: MessageEvent) => {
        if (e.data?.segmentId !== segmentId) return;
        if (e.data?.type === type) done(() => resolve(e.data));
        else if (e.data?.type === "error") done(() => reject(new Error(e.data.message)));
      };
      /** The Worker itself failed, so no answer is coming. */
      const onError = () => done(() => reject(new Error("the decryption worker failed")));
      /** Stop listening, then settle. */
      const done = (settle: () => void) => {
        clearTimeout(timer);
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
        settle();
      };
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => done(() => resolve(null)), timeoutMs);
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      post();
    });

  return {
    kind: "worker",
    async leaseRequest() {
      const pubkey = await ask(() => worker.postMessage({ type: "init" }), "pubkey");
      return { clientKemPub: pubkey.jwk };
    },
    async acceptLease(lease) {
      await ask(() => worker.postMessage({
        type: "lease-ready",
        leaseId: lease.leaseId,
        kemCiphertextB64: lease.kemCiphertext,
        segments: leaseKeys(lease).map((s) => ({ segmentId: s.segmentId, wrappedKeyB64: s.wrappedKey })),
      }), "lease-ready-ack");
    },
    async decrypt(segmentId, blob) {
      // A copy, because the buffer is transferred and so lost to this side; and
      // `blob` may be a view on a larger buffer.
      const ciphertext = blob.slice().buffer;
      const answer = await ask(
        () => worker.postMessage({ type: "decrypt-segment", segmentId, kind: "", ciphertext }, [ciphertext]),
        "segment-plaintext", segmentId,
      );
      return new Uint8Array(answer.plaintext);
    },
    // The Worker says nothing when it has no copy, so no answer in 500 ms means none.
    async cached(segmentId) {
      const answer = await ask(() => worker.postMessage({ type: "get-cached", segmentId }), "segment-plaintext", segmentId, 500)
        .catch(() => null);
      return answer && new Uint8Array(answer.plaintext);
    },
    async wipe() {
      // Terminate after the ack, or regardless after a moment or a failure.
      await ask(() => worker.postMessage({ type: "wipe" }), "wipe-ack", undefined, 500).catch(() => {});
      worker.terminate();
    },
  };
}

/**
 * Bytes to standard base64, 32 KB at a time: spreading a whole segment into String.fromCharCode()
 * would overflow the call stack.
 * Called by: agentKeyHolder(), in decrypt().
 * @param bytes - the bytes
 */
function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * The Tier E holder: passes each call to rudrm-agent over the WebView2 bridge.
 * Called by: pages/viewer/[id].vue, on mount in the protected viewer.
 */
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
