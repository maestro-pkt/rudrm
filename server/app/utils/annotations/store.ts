/**
 * @module utils/annotations/store
 * The person's annotations while the viewer is open: what they are, undo and
 * redo, and saving (POST /api/annotations). Held in memory only; nothing is
 * ever written to this computer.
 */
import { ANNOTATION_LIMITS, type Annotation } from "../../../shared/annotations";

export type SaveStatus = "saved" | "saving" | "retrying" | "failed";
export interface Change { id: string; before?: Annotation; after?: Annotation }

const SAVE_AFTER_MS = 1000;
const RETRY_MS = 5000;
/** Under the server's 1 MB body limit, with room for the wrapping. */
const BATCH_BYTES = 700_000;

export class AnnotationStore {
  readonly items = new Map<string, Annotation>();
  /** Revisions the server has. */
  private readonly revs = new Map<string, number>();
  private readonly dirty = new Set<string>();
  private undoStack: Change[][] = [];
  private redoStack: Change[][] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> | null = null;
  private closed = false;
  keptUntil: string | null = null;

  constructor(private readonly opts: {
    leaseId: () => string;
    onChange: () => void;
    onStatus: (status: SaveStatus, message?: string) => void;
  }) {}

  load(items: { id: string; rev: number; data: Annotation }[]) {
    for (const i of items) {
      this.items.set(i.id, i.data);
      this.revs.set(i.id, i.rev);
    }
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  get unsaved() { return this.dirty.size > 0 || !!this.saving; }

  /** Change annotations (undefined deletes) as one undoable step. */
  change(changes: { id: string; after?: Annotation }[]) {
    const step = changes.map((c) => ({ id: c.id, before: this.items.get(c.id), after: c.after }));
    this.record(step);
    this.apply(step.map((c) => [c.id, c.after]));
  }

  /**
   * Change one without an undo step: text being typed, or a drag in progress. Follow with record().
   * @param quiet don't draw again (that would interrupt typing)
   */
  draft(id: string, data: Annotation | undefined, quiet = false) {
    this.apply([[id, data]], quiet);
  }

  record(step: Change[]) {
    this.undoStack.push(step);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
  }

  undo() {
    const step = this.undoStack.pop();
    if (!step) return;
    this.redoStack.push(step);
    this.apply(step.map((c) => [c.id, c.before]));
  }

  redo() {
    const step = this.redoStack.pop();
    if (!step) return;
    this.undoStack.push(step);
    this.apply(step.map((c) => [c.id, c.after]));
  }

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

  private schedule(ms: number) {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), ms);
  }

  /** The next batch to send, and the ids in it. */
  private batch() {
    const ids: string[] = [];
    const put: { id: string; data: Annotation }[] = [];
    const remove: { id: string; rev: number }[] = [];
    let bytes = 0;
    for (const id of this.dirty) {
      const data = this.items.get(id);
      const size = data ? JSON.stringify(data).length * 3 : 0;
      if (ids.length && (ids.length >= ANNOTATION_LIMITS.batch || bytes + size > BATCH_BYTES)) break;
      bytes += size;
      ids.push(id);
      if (data) put.push({ id, data });
      else if (this.revs.has(id)) remove.push({ id, rev: this.revs.get(id)! });
    }
    return { ids, put, remove };
  }

  private async send(b: ReturnType<AnnotationStore["batch"]>) {
    // Assumed until the answer says otherwise: if the answer gets lost, deleting it must still reach the server.
    for (const { id } of b.put) if (!this.revs.has(id)) this.revs.set(id, 1);
    const body = JSON.stringify({ leaseId: this.opts.leaseId(), put: b.put, remove: b.remove });
    const res = await fetch("/api/annotations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      // Carries on if the page is closed meanwhile. Browsers allow that up to 64 KB.
      keepalive: body.length * 3 < 60_000,
    });
    const answer = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(answer.statusMessage ?? `HTTP ${res.status}`), { status: res.status });
    for (const [id, rev] of Object.entries(answer.revs as Record<string, number>)) this.revs.set(id, rev);
    for (const { id } of b.remove) this.revs.delete(id);
    this.keptUntil = answer.keptUntil;
  }

  /** Save now what has changed. One request at a time, so revisions stay in order. */
  save(): Promise<void> {
    clearTimeout(this.timer);
    if (this.saving) return this.saving.then(() => (this.dirty.size && !this.closed ? this.save() : undefined));
    if (!this.dirty.size) return Promise.resolve();
    this.opts.onStatus("saving");
    this.saving = (async () => {
      const b = this.batch();
      for (const id of b.ids) this.dirty.delete(id);
      try {
        await this.send(b);
        if (this.dirty.size) this.schedule(0);
        else this.opts.onStatus("saved");
      } catch (err) {
        for (const id of b.ids) this.dirty.add(id);
        const { status, message } = err as Error & { status?: number };
        // Refused for good (too many, annotating turned off): say so, and try again only after another change.
        if (status && status >= 400 && status < 500 && status !== 429 && status !== 401) this.opts.onStatus("failed", message);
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

  /** The page is going away: send what is left at once, even beside a save under way. */
  saveOnExit() {
    if (this.dirty.size) this.send(this.batch()).catch(() => {});
  }

  /**
   * The view has ended: one last save, which the server takes for two minutes.
   * Then everything is dropped.
   * @returns until when the annotations are kept; null if there are none, or the item is gone
   * @throws when the last changes couldn't be saved
   */
  async finish(): Promise<string | null> {
    this.closed = true;
    clearTimeout(this.timer);
    try {
      await this.saving;
      do {
        const b = this.batch();
        await this.send(b);
        for (const id of b.ids) this.dirty.delete(id);
      } while (this.dirty.size);
      return this.keptUntil;
    } catch (err) {
      if (this.dirty.size) throw err;
      return null;
    } finally {
      this.drop();
    }
  }

  /** Forget everything here. The server's copy is untouched. */
  drop() {
    this.closed = true;
    clearTimeout(this.timer);
    this.items.clear();
    this.revs.clear();
    this.dirty.clear();
    this.undoStack = [];
    this.redoStack = [];
  }

  /** The person deleted them all on the server: start empty, without an undo that couldn't be saved. */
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
