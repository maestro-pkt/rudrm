/**
 * @module extension/offscreen/offscreen
 * An AES-GCM decrypt primitive for an extension offscreen document. Unused: nothing opens
 * offscreen.html, and build-package.ps1 leaves this folder out.
 */
// Tier E segment decryption boundary (plan.md §5: "Segment decryption
// happens in the extension offscreen document, never in page JS").
//
// NOT WIRED UP: this only implements the decrypt primitive itself (same
// AES-256-GCM/tag-reordering as app/workers/decrypt-worker.ts in
// server/, already verified there against the server's wire format).
// There is no code here fetching segments, requesting leases, or talking
// to the background worker to receive already-unwrapped DEKs from the
// agent - plan.md's "Lease keys are unwrapped in the agent" implies a
// background-worker <-> agent exchange this milestone didn't build out
// (see CLAUDE.md "Tier E device attestation" for the reasoning on scope).
// Treat this file as the one proven building block, not a working
// pipeline. Tier E now decrypts in rudrm-agent's protected viewer instead
// (agent/src/viewer.rs), and no key reaches the browser.

// Our wire/storage convention is iv(12) || authTag(16) || ciphertext.
// SubtleCrypto's AES-GCM wants `iv` separately and `data` = ciphertext
// with the tag appended at the end.
/**
 * Reorder one stored blob (iv || tag || ciphertext) into the shape
 * SubtleCrypto expects: iv separate, ciphertext with the tag appended.
 * Called by: decryptSegment().
 * @param {Uint8Array} blob The stored segment blob.
 * @returns {{iv: Uint8Array, data: Uint8Array}} SubtleCrypto-ready parts.
 */
function toSubtleGcmInput(blob) {
  const iv = blob.slice(0, 12);
  const tag = blob.slice(12, 28);
  const ciphertext = blob.slice(28);
  const data = new Uint8Array(ciphertext.length + tag.length);
  data.set(ciphertext, 0);
  data.set(tag, ciphertext.length);
  return { iv, data };
}

/**
 * Decrypt one segment with its DEK. Key material is imported in this
 * offscreen document only and never returns to page JS.
 * Called by: the message listener below.
 * @param {BufferSource} dekRawBytes The segment's raw AES-256 key.
 * @param {BufferSource} ciphertextBlob The stored iv||tag||ciphertext blob.
 * @returns {Promise<ArrayBuffer>} The plaintext.
 * @throws {DOMException} OperationError when the tag doesn't match (wrong key or altered data).
 */
async function decryptSegment(dekRawBytes, ciphertextBlob) {
  const key = await crypto.subtle.importKey(
    "raw",
    dekRawBytes,
    "AES-GCM",
    false,
    ["decrypt"],
  );
  const { iv, data } = toSubtleGcmInput(new Uint8Array(ciphertextBlob));
  return crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
}

/**
 * Offscreen-document message entry: only "decrypt-segment" is handled.
 * Returns true to keep the MV3 message channel open for the async reply.
 * Called by: Chrome, for each extension message; nothing sends "decrypt-segment" at present.
 */
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "decrypt-segment") return false;
  decryptSegment(message.dek, message.ciphertext)
    .then((plaintext) => sendResponse({ ok: true, plaintext }))
    .catch((err) =>
      sendResponse({ ok: false, error: String(err?.message ?? err) }),
    );
  return true;
});
