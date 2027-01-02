/**
 * @module utils/draft-sync
 * Keeps one draft's Yjs document in step with the server: it sends what is typed here to
 * api/drafts/:id/updates in small batches and applies what the others send, which arrives on the
 * app's event stream (composables/useDrmEvents). No WebSocket: the draft goes through the same
 * certificate, cross-site and rate checks as every other call.
 */
import * as Y from "yjs";
import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";

/** How long typing is collected before it is sent. */
const BATCH_MS = 300;
const RETRY_MS = 3000;

export interface DraftInfo {
  id: string;
  title: string;
  isOwner: boolean;
  members: { userId: string; email: string; displayName: string }[];
}

const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};
const fromBase64 = (text: string) =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/**
 * Loads a draft and starts keeping it current.
 * @param onGone - the draft was deleted or protected, or the caller was removed from it
 * @param onError - a send failed (it is tried again), or "" once one works
 * Called by: composables/useDraft.
 */
export async function openDraft(
  id: string,
  onGone: () => void,
  onError: (message: string) => void,
) {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  let queue: Uint8Array[] = [];
  let caretChanged = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending = false;
  let closed = false;

  const schedule = (after = BATCH_MS) => {
    if (!closed) timer ??= setTimeout(send, after);
  };
  async function send() {
    timer = undefined;
    if (sending) return schedule();
    const updates = queue;
    const caret = caretChanged;
    queue = [];
    caretChanged = false;
    if (!updates.length && !caret) return;
    sending = true;
    let failed = false;
    try {
      await api(`/api/drafts/${id}/updates`, {
        method: "POST",
        body: {
          client: doc.clientID,
          update: updates.length
            ? toBase64(Y.mergeUpdates(updates))
            : undefined,
          awareness: caret
            ? toBase64(encodeAwarenessUpdate(awareness, [doc.clientID]))
            : undefined,
        },
      });
      onError("");
    } catch (e) {
      failed = true;
      queue = [...updates, ...queue];
      onError((e as Error).message);
    } finally {
      sending = false;
      if (queue.length || caretChanged) schedule(failed ? RETRY_MS : BATCH_MS);
    }
  }

  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === "remote") return;
    queue.push(update);
    schedule();
  });
  awareness.on(
    "update",
    (
      { added, updated, removed }: Record<string, number[]>,
      origin: unknown,
    ) => {
      // Ours changed, or someone new arrived who has not heard where we are.
      const ours =
        origin !== "remote" &&
        [...added!, ...updated!, ...removed!].includes(doc.clientID);
      if (ours || (origin === "remote" && added!.length)) {
        caretChanged = true;
        schedule();
      }
    },
  );

  let info!: DraftInfo;
  /** Reads the whole draft again; anything already here merges with it. */
  async function load() {
    const { state, ...rest } = await api<DraftInfo & { state: string }>(
      `/api/drafts/${id}`,
    );
    info = rest;
    if (state) Y.applyUpdate(doc, fromBase64(state), "remote");
  }
  const listen = (e: DraftPush | "reconnected") => {
    if (e === "reconnected")
      return void load().catch((err) => {
        if (err.status === 404) onGone();
      });
    if (e.draftId !== id) return;
    if (e.gone) return onGone();
    if (e.client === doc.clientID) return;
    if (e.reload) return void load().catch(() => {});
    if (e.update) Y.applyUpdate(doc, fromBase64(e.update), "remote");
    if (e.awareness)
      applyAwarenessUpdate(awareness, fromBase64(e.awareness), "remote");
  };
  draftListeners.add(listen); // before the load, so that nothing falls between them
  try {
    await load();
  } catch (e) {
    draftListeners.delete(listen);
    awareness.destroy();
    throw e;
  }

  return {
    id,
    doc,
    awareness,
    /** The draft as last loaded. */
    info: () => info,
    reload: load,
    /** The title is also kept in the clear, for the lists of drafts. */
    rename: (title: string) =>
      api(`/api/drafts/${id}/updates`, {
        method: "POST",
        body: { title },
      }).catch((e) => onError(e.message)),
    /** Sends what is left and stops. */
    close() {
      draftListeners.delete(listen);
      removeAwarenessStates(awareness, [doc.clientID], "local");
      clearTimeout(timer);
      timer = undefined;
      void send().catch(() => {});
      closed = true;
      awareness.destroy();
    },
  };
}
export type DraftSession = Awaited<ReturnType<typeof openDraft>>;
