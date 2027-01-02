/** The draft panels, the small pages and the layout: what they ask the server for, and what they do with the answer. */
import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import DraftBar from "../../server/app/components/DraftBar.vue";
import DraftList from "../../server/app/components/DraftList.vue";
import DraftComments from "../../server/app/components/DraftComments.vue";
import DraftSuggestions from "../../server/app/components/DraftSuggestions.vue";
import MetadataEditor from "../../server/app/components/MetadataEditor.vue";
import ThemeToggle from "../../server/app/components/ThemeToggle.vue";
import LandingPage from "../../server/app/components/LandingPage.vue";
import AnnotationToolbar from "../../server/app/components/AnnotationToolbar.vue";
import Certificate from "../../server/app/pages/certificate.vue";
import Home from "../../server/app/pages/index.vue";
import MyContent from "../../server/app/pages/content/index.vue";
import Layout from "../../server/app/layouts/default.vue";
import { draftListeners } from "../../server/app/composables/useDrmEvents";
import { app, fakeServer } from "./setup";

const shallow = (component: any, props: object = {}) =>
  mount(component, {
    props,
    shallow: true,
    global: { renderStubDefaultSlot: true, config: { warnHandler: () => {} } },
  });
const person = (id: string) => ({ id, email: `${id}@x`, displayName: id });

describe("the draft bar", () => {
  const draft = (isOwner: boolean) => {
    let members = [{ userId: "bob", email: "bob@x", displayName: "Bob" }];
    return {
      id: "d1",
      info: () => ({ isOwner, members }),
      reload: vi.fn(async () => {
        members = [
          ...members,
          { userId: "eve", email: "eve@x", displayName: "Eve" },
        ];
      }),
    };
  };

  it("offers the owner everyone who isn't writing yet, and invites one", async () => {
    const calls = fakeServer({
      "GET /api/users/directory": [person("bob"), person("eve")],
      "POST /api/drafts/d1/members": {},
    });
    const vm = shallow(DraftBar, { draft: draft(true), error: "" }).vm as any;
    await flushPromises();
    expect(vm.uninvited.map((p: any) => p.id)).toEqual(["eve"]);
    await vm.invite();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    vm.pick = person("eve");
    await vm.invite();
    expect(calls.at(-1)).toMatchObject({
      method: "POST",
      url: "/api/drafts/d1/members",
      body: { email: "eve@x" },
    });
    expect(vm.members.map((m: any) => m.userId)).toEqual(["bob", "eve"]);
    expect(vm.pick).toBeNull();
  });

  it("says why a change was refused, and deletes only once confirmed", async () => {
    const calls = fakeServer({ "DELETE /api/drafts/d1": {} });
    const wrapper = shallow(DraftBar, { draft: draft(false), error: "" });
    const vm = wrapper.vm as any;
    await flushPromises();
    expect(calls).toHaveLength(0); // a co-writer gets no directory
    await vm.change("/members/bob", "DELETE");
    expect(app.toasts.at(-1)).toMatchObject({
      severity: "error",
      summary: "Not done",
    });
    vm.remove();
    expect(wrapper.emitted("deleted")).toBeUndefined();
    await app.confirms[0].accept();
    expect(wrapper.emitted("deleted")).toHaveLength(1);
  });
});

describe("the list of drafts", () => {
  it("loads the drafts, and keeps them if a later load fails", async () => {
    const rows = [
      {
        id: "d",
        title: "Plan",
        updatedAt: "2026-01-01T00:00:00Z",
        owner: "A",
        isOwner: true,
        unopened: true,
      },
    ];
    fakeServer({ "GET /api/drafts": rows });
    const vm = shallow(DraftList).vm as any;
    await flushPromises();
    expect(vm.drafts).toEqual(rows);
    fakeServer({});
    await vm.load();
    expect(vm.drafts).toEqual(rows);
  });
});

describe("draft comments", () => {
  const remark = (threadId: string, id: string, resolved = false) => ({
    id,
    threadId,
    author: "A",
    text: id,
    resolved,
    mine: true,
    createdAt: "2026-01-01T00:00:00Z",
  });
  /** An editor with `selection`, recording what is done to it. */
  function editor(selection = { from: 1, to: 4, empty: false }) {
    const done: unknown[] = [];
    const chain: any = new Proxy(
      {},
      {
        get:
          (_t, name) =>
          (...args: unknown[]) => (done.push([name, ...args]), chain),
      },
    );
    const comment = (id: string) => ({
      type: { name: "comment" },
      attrs: { id },
    });
    const tr = { removeMark: vi.fn() };
    const dispatch = vi.fn();
    return {
      done,
      tr,
      dispatch,
      chain: () => chain,
      view: { dispatch },
      state: {
        selection,
        tr,
        doc: {
          descendants: (fn: any) =>
            fn({ marks: [comment("t1"), comment("t2")], nodeSize: 3 }, 0),
        },
      },
    };
  }

  it("groups threads, marks the selection, replies and reloads on a push", async () => {
    let rows = [
      remark("t1", "a", true),
      remark("t1", "b", true),
      remark("t2", "c"),
    ];
    const calls = fakeServer({
      "GET /api/drafts/d1/comments": () => rows,
      "POST /api/drafts/d1/comments": {},
    });
    const ed = editor();
    const wrapper = shallow(DraftComments, {
      draft: { id: "d1", info: () => ({ isOwner: false }) },
      editor: ed,
      controls: null,
    });
    const vm = wrapper.vm as any;
    await flushPromises();
    expect(
      vm.threads.map((t: any) => [t.id, t.list.length, t.resolved]),
    ).toEqual([
      ["t1", 2, true],
      ["t2", 1, false],
    ]);
    await vm.start();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0); // nothing written
    vm.fresh = " why? ";
    await vm.start();
    const sent = calls.find((c) => c.method === "POST")!.body;
    expect(sent.text).toBe("why?");
    expect(ed.done).toContainEqual([
      "setMark",
      "comment",
      { id: sent.threadId },
    ]);
    expect(vm.fresh).toBe("");
    vm.replies.t2 = "because";
    await vm.reply("t2");
    expect(calls.filter((c) => c.method === "POST").at(-1)!.body).toEqual({
      threadId: "t2",
      text: "because",
    });

    rows = [];
    for (const listen of draftListeners)
      listen({ draftId: "other", comments: true } as never);
    await flushPromises();
    expect(vm.threads).toHaveLength(2);
    for (const listen of draftListeners) listen("reconnected");
    await flushPromises();
    expect(vm.threads).toHaveLength(0);
    wrapper.unmount();
    expect(draftListeners.size).toBe(0);
  });

  it("takes the highlight away with a thread's last remark only", async () => {
    let rows = [remark("t1", "a"), remark("t1", "b")];
    fakeServer({
      "GET /api/drafts/d1/comments": () => rows,
      "DELETE /api/drafts/d1/comments/a": () => {
        rows = rows.slice(1);
        return {};
      },
      "DELETE /api/drafts/d1/comments/b": () => {
        rows = [];
        return {};
      },
    });
    const ed = editor();
    const vm = shallow(DraftComments, {
      draft: { id: "d1", info: () => ({}) },
      editor: ed,
      controls: null,
    }).vm as any;
    await flushPromises();
    await vm.remove(rows[0]);
    expect(ed.dispatch).not.toHaveBeenCalled();
    await vm.remove(rows[0]);
    expect(ed.tr.removeMark).toHaveBeenCalledExactlyOnceWith(
      0,
      3,
      expect.objectContaining({ attrs: { id: "t1" } }),
    );
    await vm.remove(remark("t9", "nope"));
    expect(app.toasts.at(-1)).toMatchObject({ summary: "Not done" });
  });
});

describe("metadata and the theme", () => {
  it("adds up to 50 rows and removes one", () => {
    const rows: { tag: string; value: string }[] = [];
    const vm = shallow(MetadataEditor, { modelValue: rows }).vm as any;
    for (let i = 0; i < 55; i++) vm.add();
    expect(rows).toHaveLength(50);
    rows[1]!.tag = "keep";
    vm.remove(0);
    expect(rows[0]!.tag).toBe("keep");
  });

  it("switches the theme and remembers it, even where storage is blocked", () => {
    const vm = shallow(ThemeToggle).vm as any;
    vm.toggle();
    expect(document.documentElement.classList.contains("rudrm-dark")).toBe(
      true,
    );
    expect(localStorage.getItem("rudrm-theme")).toBe("dark");
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("blocked");
      },
    });
    vm.toggle();
    expect(document.documentElement.classList.contains("rudrm-dark")).toBe(
      false,
    );
  });

  it("shows every screenshot on the landing page", () => {
    const vm = shallow(LandingPage).vm as any;
    expect(vm.shots.length).toBeGreaterThan(0);
    expect(vm.shots.every((s: any) => s.img)).toBe(true);
  });
});

describe("the annotation toolbar", () => {
  it("says whether the work is saved", async () => {
    const state = reactive({
      count: 0,
      status: "saved",
      message: "",
      readOnly: false,
      tool: "select",
      color: "amber",
      visible: true,
    });
    const vm = shallow(AnnotationToolbar, { annotator: { state } }).vm as any;
    const say = async (change: object) => {
      Object.assign(state, change);
      await flushPromises();
      return vm.status;
    };
    expect(vm.status).toBe("");
    expect(await say({ count: 2 })).toBe("Saved");
    expect(await say({ status: "saving" })).toBe("Saving…");
    expect(await say({ status: "retrying" })).toMatch(/Trying again/);
    expect(await say({ status: "failed", message: "full" })).toBe(
      "Not saved: full",
    );
  });
});

describe("My certificate", () => {
  it("reads a chosen file, adds it, and shows why one is refused", async () => {
    let certs = [{ id: 1 }];
    const calls = fakeServer({
      "GET /api/me/certs": () => certs,
      "POST /api/me/certs": (body: any) =>
        body.certificate === "PEM"
          ? (certs = [{ id: 1 }, { id: 2 }])
          : new Response('{"statusMessage":"not yours"}', { status: 400 }),
    });
    const vm = shallow(Certificate).vm as any;
    await flushPromises();
    await vm.pickFile({ target: { files: [new File(["PEM"], "a.crt")] } });
    await vm.pickFile({ target: { files: [] } });
    await vm.add();
    expect(vm.certs).toHaveLength(2);
    expect(vm.pem).toBe("");
    expect(app.toasts.at(-1)).toMatchObject({ summary: "Certificate added" });
    vm.pem = "other";
    await vm.add();
    expect(vm.error).toContain("not yours");
    expect(vm.busy).toBe(false);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(2);
  });

  it("says why the list didn't load", async () => {
    fakeServer({});
    const vm = shallow(Certificate).vm as any;
    await flushPromises();
    expect(vm.loadError).toContain("no route");
  });
});

describe("the landing page", () => {
  it("opens a content ID and refuses anything else", () => {
    fakeServer({});
    const vm = shallow(Home).vm as any;
    vm.contentId = "nope";
    vm.openContent();
    expect(vm.idError).toContain("isn't a content ID");
    expect(app.navigated).toEqual([]);
    vm.contentId = " 9605cd8a-b6b3-4b72-be7d-8ad90a8974d7 ";
    vm.openContent();
    expect(app.navigated).toEqual([
      "/viewer/9605cd8a-b6b3-4b72-be7d-8ad90a8974d7",
    ]);
  });
});

describe("My content", () => {
  const item = (more: object) => ({
    id: "i",
    title: "Plan",
    status: "active",
    notBefore: "2000-01-01T00:00:00Z",
    notAfter: "2999-01-01T00:00:00Z",
    ...more,
  });

  it("names each item's state", () => {
    fakeServer({ "GET /api/content": { rows: [], total: 0 } });
    const vm = shallow(MyContent).vm as any;
    const state = (more: object) => vm.windowState(item(more));
    expect([
      state({}),
      state({ status: "revoked" }),
      state({ notBefore: "2999-01-01T00:00:00Z" }),
      state({ notAfter: "2000-01-02T00:00:00Z" }),
    ]).toEqual(["active", "revoked", "not yet open", "closed"]);
    expect(["active", "revoked", "closed"].map(vm.stateKey)).toEqual([
      "live",
      "revoked",
      "expired",
    ]);
  });

  it("deletes once confirmed, and reloads either way", async () => {
    const calls = fakeServer({
      "GET /api/content": { rows: [], total: 0 },
      "DELETE /api/content/i": { blobsRemoved: 2 },
    });
    const vm = shallow(MyContent).vm as any;
    vm.deleteItem(item({}));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await app.confirms[0].accept();
    expect(app.toasts.at(-1)).toMatchObject({
      detail: "2 encrypted files removed.",
    });
    vm.deleteItem(item({ id: "gone" }));
    await app.confirms[1].accept();
    expect(app.toasts.at(-1)).toMatchObject({
      severity: "error",
      summary: "Not deleted",
    });
    expect(
      calls.filter((c) => c.url.startsWith("/api/content?")).length,
    ).toBeGreaterThanOrEqual(2);
  });
});

describe("the layout", () => {
  const sources = class {
    onmessage: unknown;
    onerror: unknown;
    addEventListener() {}
    close() {}
  };
  const open = async (session: object) => {
    vi.stubGlobal("EventSource", sources);
    fakeServer({ "GET /api/session": session });
    const state = useSession();
    state.value = session as never;
    const vm = shallow(Layout).vm as any;
    await flushPromises();
    return vm;
  };

  it("shows nothing to someone signed out", async () => {
    expect((await open({ signedIn: false })).links).toEqual([]);
  });

  it("offers what the person may do, and marks where they are", async () => {
    const vm = await open({ signedIn: true, canCreate: true, isAdmin: true });
    expect(vm.links.map((l: any) => l.to)).toEqual([
      "/content",
      "/content/new",
      "/groups",
      "/inbox",
      "/requests",
      "/connections",
      "/certificate",
      "/admin",
    ]);
    app.route.path = "/content/abc";
    expect([vm.isCurrent("/content"), vm.isCurrent("/content/new")]).toEqual([
      true,
      false,
    ]);
    app.route.path = "/content/new";
    expect([vm.isCurrent("/content"), vm.isCurrent("/content/new")]).toEqual([
      false,
      true,
    ]);
  });
});

describe("draft suggestions", () => {
  it("turns suggesting on and off, and decides each change in a group", () => {
    const commands = {
      setTrackChangesMode: vi.fn(),
      acceptChange: vi.fn(),
      rejectChange: vi.fn(),
    };
    const doc = { descendants: () => {} };
    const vm = shallow(DraftSuggestions, {
      editor: { commands, state: { doc } },
      controls: null,
    }).vm as any;
    vm.toggle();
    vm.toggle();
    expect(commands.setTrackChangesMode.mock.calls).toEqual([
      ["suggest"],
      ["edit"],
    ]);
    vm.decide(new Set(["a", "b"]), true);
    vm.decide(new Set(["c"]), false);
    expect(commands.acceptChange.mock.calls).toEqual([["a"], ["b"]]);
    expect(commands.rejectChange.mock.calls).toEqual([["c"]]);
  });
});
