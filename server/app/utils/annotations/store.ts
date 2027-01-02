/**
 * @module utils/annotations/store
 * The person's annotations while the viewer is open: what they are, undo and
 * redo, and saving (POST /api/annotations). Held in memory only; nothing is
 * ever written to this computer.
 *
 * Used by utils/annotations/annotator.ts, which makes one per view.
 */
import {
  ANNOTATION_LIMITS,
  type Annotation,
} from "../../../shared/annotations";

/** Where saving stands: `retrying` goes on by itself, `failed` waits for another change. */
export type SaveStatus = "saved" | "saving" | "retrying" | "failed";
/** One annotation before and after a step. Undefined: it didn't exist then, or doesn't any more. */
export interface Change {
  id: string;
  before?: Annotation;
  after?: Annotation;
}

/** Pause after the last change before saving. */
const SAVE_AFTER_MS = 1000;
/** Pause before trying a save again. */
const RETRY_MS = 5000;
/** Under the server's 1 MB body limit, with room for the wrapping. */
const BATCH_BYTES = 700_000;

/**
 * The annotations, their undo history and the queue of unsaved ids. `dirty` holds ids, not changes,
 * so many edits to one annotation are saved once, as it is by then.
 * Called by: createAnnotator() in annotator.ts.
 */
export class AnnotationStore {
  readonly items = new Map<string, Annotation>();
  /** Revisions the server has. */
  private readonly revs = new Map<string, number>();
  private readonly dirty = new Set<string>();
  private undoStack: Change[][] = [];
  private redoStack: Change[][] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> | null = null;
  /** The view has ended: no more timers. */
  private closed = false;
  /** Until when the server keeps the layer, from its last answer. */
  keptUntil: string | null = null;

  /**
   * @param opts - the lease to save under (it changes at every renewal), and what to call when
   *   there is something to draw or the save status changes
   */
  constructor(
    private readonly opts: {
      leaseId: () => string;
      onChange: () => void;
      onStatus: (status: SaveStatus, message?: string) => void;
    },
  ) {}

  /**
   * Take in what the server has, without marking it unsaved.
   * Called by: loadAnnotations() in pages/viewer/[id].vue, through the annotator.
   * @param items - the decrypted layer
   */
  load(items: { id: string; rev: number; data: Annotation }[]) {
    for (const i of items) {
      this.items.set(i.id, i.data);
      this.revs.set(i.id, i.rev);
    }
  }

  /** Whether there is a step to undo. Read by layout() in annotator.ts, for the toolbar. */
  get canUndo() {
    return this.undoStack.length > 0;
  }
  /** Whether there is a step to redo. Read by layout() in annotator.ts, for the toolbar. */
  get canRedo() {
    return this.redoStack.length > 0;
  }
  /** Whether the server may lack something. Read by onLeavePage() in annotator.ts. */
  get unsaved() {
    return this.dirty.size > 0 || !!this.saving;
  }

  /**
   * Change annotations (undefined deletes) as one undoable step.
   * Called by: annotator.ts, for each finished edit that isn't a drag or typing.
   * @param changes - the new values by id
   */
  change(changes: { id: string; after?: Annotation }[]) {
    const step = changes.map((c) => ({
      id: c.id,
      before: this.items.get(c.id),
      after: c.after,
    }));
    this.record(step);
    this.apply(step.map((c) => [c.id, c.after]));
  }

  /**
   * Change one without an undo step: text being typed, or a drag in progress. Follow with record().
   * Called by: annotator.ts, while typing, dragging or erasing, and for what an open editor came
   * with.
   * @param quiet don't draw again (that would interrupt typing)
   * @param id - the annotation
   * @param data - its value now; undefined removes it
   */
  draft(id: string, data: Annotation | undefined, quiet = false) {
    this.apply([[id, data]], quiet);
  }

  /**
   * Add a step to the undo history without changing anything: what draft() did, once it is
   * finished. It clears redo, and keeps the last 200 steps.
   * Called by: change(), and annotator.ts at the end of a drag, an erasure or typing.
   * @param step - the changes to take back together
   */
  record(step: Change[]) {
    this.undoStack.push(step);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
  }

  /**
   * Take back the last step. It is saved like any other change.
   * Called by: the annotator's undo().
   */
  undo() {
    const step = this.undoStack.pop();
    if (!step) return;
    this.redoStack.push(step);
    this.apply(step.map((c) => [c.id, c.before]));
  }

  /**
   * Do the last undone step again.
   * Called by: the annotator's redo().
   */
  redo() {
    const step = this.redoStack.pop();
    if (!step) return;
    this.undoStack.push(step);
    this.apply(step.map((c) => [c.id, c.after]));
  }

  /**
   * Set or remove annotations, and queue them for saving.
   * Called by: change(), draft(), undo() and redo().
   * @param list - ids with their new values
   * @param quiet - don't draw again
   */
  private apply(list: [string, Annotation | undefined][], quiet = false) {
    for (const [id, data] of list) {
      if (data) this.items.set(id, data);
      else this.items.delete(id);
      this.dirty.add(id);
    }
    this.opts.onStatus("saving"); // from now, not only once it is sent: "Saved" must be true
    this.schedule(SAVE_AFTER_MS);
    if (!quiet) this.opts.onChange();
  }

  /**
   * Save after a pause, counted again from every call.
   * Called by: apply(), and save() for the rest or another try.
   * @param ms - the pause
   */
  private schedule(ms: number) {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), ms);
  }

  /**
   * The next batch to send, and the ids in it.
   * Called by: save(), saveOnExit() and finish(). It leaves `dirty` alone; save() and finish()
   * clear it.
   */
  private batch() {
    const ids: string[] = [];
    const put: { id: string; data: Annotation }[] = [];
    const remove: { id: string; rev: number }[] = [];
    let bytes = 0;
    for (const id of this.dirty) {
      const data = this.items.get(id);
      // At most 3 bytes in UTF-8 per UTF-16 unit. One too big alone still goes.
      const size = data ? JSON.stringify(data).length * 3 : 0;
      if (
        ids.length &&
        (ids.length >= ANNOTATION_LIMITS.batch || bytes + size > BATCH_BYTES)
      )
        break;
      bytes += size;
      ids.push(id);
      if (data) put.push({ id, data });
      // Made and removed before it was ever saved: nothing to tell the server.
      else if (this.revs.has(id)) remove.push({ id, rev: this.revs.get(id)! });
    }
    return { ids, put, remove };
  }

  /**
   * Send one batch and take in the new revisions.
   * Called by: save(), saveOnExit() and finish().
   * @param b - from batch()
   * @throws Error with .status when the server refuses, or fetch()'s error
   */
  private async send(b: ReturnType<AnnotationStore["batch"]>) {
    // Assumed until the answer says otherwise: if the answer gets lost, deleting it must still reach the server.
    for (const { id } of b.put) if (!this.revs.has(id)) this.revs.set(id, 1);
    const body = JSON.stringify({
      leaseId: this.opts.leaseId(),
      put: b.put,
      remove: b.remove,
    });
    const res = await fetch("/api/annotations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      // Carries on if the page is closed meanwhile. Browsers allow that up to 64 KB.
      keepalive: body.length * 3 < 60_000,
    });
    const answer = await res.json().catch(() => ({}));
    if (!res.ok)
      throw Object.assign(
        new Error(answer.statusMessage ?? `HTTP ${res.status}`),
        { status: res.status },
      );
    for (const [id, rev] of Object.entries(
      answer.revs as Record<string, number>,
    ))
      this.revs.set(id, rev);
    for (const { id } of b.remove) this.revs.delete(id);
    this.keptUntil = answer.keptUntil;
  }

  /**
   * Save now what has changed. One request at a time, so revisions stay in order.
   * Called by: the timer; annotator.ts on detach, before leaving the page and before deleting all.
   * @returns when done. It never rejects: failures go to onStatus and are tried again
   */
  save(): Promise<void> {
    clearTimeout(this.timer);
    if (this.saving)
      return this.saving.then(() =>
        this.dirty.size && !this.closed ? this.save() : undefined,
      );
    if (!this.dirty.size) return Promise.resolve();
    this.opts.onStatus("saving");
    this.saving = (async () => {
      const b = this.batch();
      // Cleared before sending, so a change made meanwhile is marked again.
      for (const id of b.ids) this.dirty.delete(id);
      try {
        await this.send(b);
        if (this.dirty.size) this.schedule(0);
        else this.opts.onStatus("saved");
      } catch (err) {
        for (const id of b.ids) this.dirty.add(id);
        const { status, message } = err as Error & { status?: number };
        // Refused for good (too many, annotating turned off): say so, and try again only after another change.
        if (
          status &&
          status >= 400 &&
          status < 500 &&
          status !== 429 &&
          status !== 401
        )
          this.opts.onStatus("failed", message);
        else {
          this.opts.onStatus("retrying");
          this.schedule(RETRY_MS);
        }
      } finally {
        this.saving = null;
      }
    })();
    return this.saving;
  }

  /**
   * The page is going away: send what is left at once, even beside a save under way.
   * Called by: the annotator, on pagehide.
   */
  saveOnExit() {
    if (this.dirty.size) this.send(this.batch()).catch(() => {});
  }

  /**
   * The view has ended: one last save, which the server takes for two minutes.
   * Then everything is dropped.
   * Called by: the annotator's finish(), from endView() and onUnmounted in pages/viewer/[id].vue.
   * @returns until when the annotations are kept; null if there are none, or the item is gone
   * @throws when the last changes couldn't be saved
   */
  async finish(): Promise<string | null> {
    this.closed = true;
    clearTimeout(this.timer);
    try {
      await this.saving;
      // At least once, even with nothing to save: the answer says how long they are kept.
      do {
        const b = this.batch();
        await this.send(b);
        for (const id of b.ids) this.dirty.delete(id);
      } while (this.dirty.size);
      return this.keptUntil;
    } catch (err) {
      // Nothing was lost when only that empty save failed.
      if (this.dirty.size) throw err;
      return null;
    } finally {
      this.drop();
    }
  }

  /**
   * Forget everything here. The server's copy is untouched.
   * Called by: finish().
   */
  drop() {
    this.closed = true;
    clearTimeout(this.timer);
    this.items.clear();
    this.revs.clear();
    this.dirty.clear();
    this.undoStack = [];
    this.redoStack = [];
  }

  /**
   * The person deleted them all on the server: start empty, without an undo that couldn't be saved.
   * Called by: the annotator's deleteAll().
   */
  reset() {
    clearTimeout(this.timer);
    this.items.clear();
    this.revs.clear();
    this.dirty.clear();
    this.undoStack = [];
    this.redoStack = [];
    this.keptUntil = null;
    this.opts.onStatus("saved");
    this.opts.onChange();
  }
}
