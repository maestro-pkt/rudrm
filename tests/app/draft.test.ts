/** Co-written drafts in the browser: utils/draft-sync and composables/useDraft. */
import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import * as Y from "yjs";
import { openDraft } from "../../server/app/utils/draft-sync";
import { draftListeners } from "../../server/app/composables/useDrmEvents";
import { useDraft } from "../../server/app/composables/useDraft";
import { app, fakeServer } from "./setup";

const base64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
/** An update from another writer that sets the text. */
function updateSaying(text: string): string {
  const doc = new Y.Doc();
  doc.getText("t").insert(0, text);
  return base64(Y.encodeStateAsUpdate(doc));
}
const info = (more: object = {}) => ({
  id: "d",
  title: "Plan",
  isOwner: false,
  members: [],
  state: "",
  ...more,
});

describe("keeping a draft in step", () => {
  it("loads it, sends what is typed here in one batch, and applies what others send", async () => {
    vi.useFakeTimers();
    const calls = fakeServer({
      "GET /api/drafts/d": info({ state: updateSaying("start ") }),
      "POST /api/drafts/d/updates": {},
    });
    const session = await openDraft(
      "d",
      () => {},
      () => {},
    );
    const text = session.doc.getText("t");
    expect(text.toString()).toBe("start ");
    text.insert(text.length, "a");
    text.insert(text.length, "b");
    await vi.advanceTimersByTimeAsync(300);
    const sent = calls.filter((c) => c.method === "POST");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.update).toBeTruthy();
    // Another writer's update is applied and not sent back; our own echo is ignored.
    for (const listen of draftListeners) {
      listen({ draftId: "d", client: 1, update: updateSaying("theirs") });
      listen({
        draftId: "d",
        client: session.doc.clientID,
        update: updateSaying("echo"),
      });
      listen({
        draftId: "other",
        client: 1,
        update: updateSaying("elsewhere"),
      });
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(text.toString()).toContain("theirs");
    expect(text.toString()).not.toMatch(/echo|elsewhere/);
    expect(
      calls.filter((c) => c.method === "POST" && c.body.update),
    ).toHaveLength(1);
    session.close();
    expect(draftListeners.size).toBe(0);
  });

  it("sends again after a failure, with nothing lost", async () => {
    vi.useFakeTimers();
    let down = true;
    const calls = fakeServer({
      "GET /api/drafts/d": info(),
      "POST /api/drafts/d/updates": () =>
        down ? new Response('{"message":"away"}', { status: 503 }) : {},
    });
    const errors: string[] = [];
    const session = await openDraft(
      "d",
      () => {},
      (m) => errors.push(m),
    );
    session.doc.getText("t").insert(0, "kept");
    await vi.advanceTimersByTimeAsync(300);
    down = false;
    await vi.advanceTimersByTimeAsync(3000);
    expect(errors).toEqual(["away", ""]);
    const last = calls.at(-1)!.body.update;
    const got = new Y.Doc();
    Y.applyUpdate(
      got,
      Uint8Array.from(atob(last), (c) => c.charCodeAt(0)),
    );
    expect(got.getText("t").toString()).toBe("kept");
    session.close();
  });

  it("reads the draft again after missed pushes, and leaves when it is gone", async () => {
    const calls = fakeServer({ "GET /api/drafts/d": info() });
    const gone = vi.fn();
    const session = await openDraft("d", gone, () => {});
    for (const listen of draftListeners) {
      listen("reconnected");
      listen({ draftId: "d", reload: true });
      listen({ draftId: "d", gone: true });
    }
    await flushPromises();
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(3);
    expect(gone).toHaveBeenCalledOnce();
    session.close();
  });

  it("stops listening when the draft can't be loaded", async () => {
    fakeServer({});
    await expect(
      openDraft(
        "nope",
        () => {},
        () => {},
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(draftListeners.size).toBe(0);
  });
});

describe("the draft behind the create page", () => {
  /** A component that uses the composable, as content/new.vue does. */
  function page() {
    const refs = {
      title: ref(""),
      html: ref("<p>typed</p>"),
      page: ref<any>({ size: "a4" }),
    };
    let draft!: ReturnType<typeof useDraft>;
    const wrapper = mount({
      setup() {
        draft = useDraft(refs.title, refs.html, refs.page);
        return () => null;
      },
    });
    return { ...refs, draft: () => draft, wrapper };
  }

  it("starts one from what is on the page, once, and shares the title", async () => {
    const calls = fakeServer({
      "POST /api/drafts": { id: "d" },
      "GET /api/drafts/d": info(),
      "GET /api/drafts/unopened-count": { count: 0 },
      "POST /api/drafts/d/updates": {},
    });
    const p = page();
    expect(p.draft().mayProtect.value).toBe(true);
    await Promise.all([p.draft().startDraft(), p.draft().startDraft()]);
    await flushPromises();
    expect(calls.filter((c) => c.url === "/api/drafts")).toHaveLength(1);
    expect(p.draft().seed.value).toBe("<p>typed</p>");
    expect(p.title.value).toBe("Plan"); // it had none
    expect(p.draft().mayProtect.value).toBe(false); // not its owner
    p.title.value = "New name";
    await flushPromises();
    expect(calls.some((c) => c.body?.title === "New name")).toBe(true);
    p.wrapper.unmount();
    expect(draftListeners.size).toBe(0);
  });

  it("closes the page's draft when the owner takes it away", async () => {
    fakeServer({
      "GET /api/drafts/d": info(),
      "GET /api/drafts/unopened-count": { count: 0 },
      "POST /api/drafts/d/updates": {},
    });
    app.route.query = { draft: "d" };
    const p = page();
    await flushPromises();
    for (const listen of draftListeners) listen({ draftId: "d", gone: true });
    expect(p.draft().draft.value).toBeNull();
    expect(app.navigated).toEqual(["/content"]);
    expect(app.toasts[0]!.summary).toBe("The draft is closed");
  });
});
declare const ref: typeof import("vue").ref;
