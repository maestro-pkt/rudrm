/** The console's pages, mounted without PrimeVue: what each asks the server, and what it says. */
import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import Requests from "../../server/app/pages/requests.vue";
import Inbox from "../../server/app/pages/inbox.vue";
import Item from "../../server/app/pages/content/[id].vue";
import Admin from "../../server/app/pages/admin.vue";
import Recipients from "../../server/app/components/RecipientsEditor.vue";
import { pageGeometry, parsePage } from "../../server/shared/page";
import { app, fakeServer } from "./setup";

/** Mounted with every child stubbed, their slots not drawn (a table's rows need the real table). */
async function open(component: any, props: object = {}) {
  const vm = mount(component, { props, shallow: true }).vm as any;
  await flushPromises();
  return vm;
}
/** The requests that changed something. */
const changes = (calls: { method: string; url: string; body: any }[]) =>
  calls.filter((c) => c.method !== "GET");

describe("Requests", () => {
  const ext = {
    id: "e",
    title: "Plan",
    requesterName: "Bob",
    status: "pending",
    createdAt: "2026-01-01",
    message: "please",
    kind: "recipient",
  };
  const print = {
    id: "p",
    title: "Plan",
    requesterName: "Cy",
    status: "pending",
    createdAt: "2026-01-02",
    justification: "why",
    clean: true,
  };
  const routes = () => ({
    "GET /api/extension-requests": {
      incoming: [
        ext,
        { ...ext, id: "old", status: "approved", extendedUntil: "2999-01-01" },
      ],
      outgoing: [],
    },
    "GET /api/print-requests": { incoming: [print], outgoing: [] },
    "GET /api/extension-requests/pending-count": { pending: 2 },
    "POST /api/print-requests/p/decide": {},
    "POST /api/extension-requests/e/decide": {},
  });

  it("lists both kinds together, newest first", async () => {
    fakeServer(routes());
    const vm = await open(Requests);
    expect(vm.waiting.map((r: any) => [r.id, r.message])).toEqual([
      ["p", "why"],
      ["e", "please"],
    ]);
    expect(vm.answered.map((r: any) => r.id)).toEqual(["old"]);
    expect(vm.stillExtended(vm.answered[0])).toBeTruthy();
    expect(vm.how(vm.waiting[1])).toBe("you sent it to them");
    expect(
      vm.how({
        kind: "share",
        share: { sharedByEmail: "d@x", range: { start: 0, end: 2 } },
      }),
    ).toBe("passed on by d@x, part 1-3");
    expect([
      vm.answerText({ status: "used" }),
      vm.stateKey("used"),
      vm.stateKey("declined"),
      vm.stateKey("ended"),
    ]).toEqual(["approved, printed", "live", "revoked", "expired"]);
  });

  it("asks again before a print without watermark, and for a date before an extension", async () => {
    const calls = fakeServer(routes());
    const vm = await open(Requests);
    vm.startApprove(vm.waiting[0]);
    expect(vm.confirmingClean.id).toBe("p");
    vm.startApprove(vm.waiting[1]);
    expect(vm.approving.id).toBe("e");
    expect(changes(calls)).toHaveLength(0);
    await vm.decide(vm.approving, "approve");
    expect(changes(calls)[0]!.body).toEqual({
      decision: "approve",
      until: vm.until.toISOString(),
    });
    await vm.decide(vm.waiting[0], "approve");
    expect(changes(calls)[1]!.body).toEqual({ decision: "approve" });
    expect(vm.notice).toBe(
      'Approved Cy\'s request to print without visible watermark "Plan". They have been told.',
    );
  });

  it("shows a refused approval in the dialog, and another refusal on the page", async () => {
    fakeServer({
      ...routes(),
      "POST /api/extension-requests/e/decide": () =>
        new Response('{"message":"too late"}', { status: 409 }),
    });
    const vm = await open(Requests);
    await vm.decide(vm.waiting[1], "approve");
    expect(vm.dlgError).toBe("too late");
    await vm.decide(vm.waiting[1], "decline");
    expect(vm.error).toBe("too late");
  });
});

describe("Shared with me", () => {
  it("words each share, and asks its owner for more time", async () => {
    const calls = fakeServer({
      "GET /api/content/received": { rows: [], total: 0 },
      "GET /api/shares/inbox": { rows: [], total: 0 },
      "POST /api/extension-requests": {},
    });
    const vm = await open(Inbox);
    const share = (
      contentType: string,
      start: number | null,
      end: number | null,
    ) =>
      vm.what({
        contentType,
        sourceRangeKind: start === null ? "whole" : "range",
        sourceRangeStart: start,
        sourceRangeEnd: end,
      });
    expect([
      share("text", null, null),
      share("text", 1, 1),
      share("image", 0, 2),
      share("document", 0, 0),
    ]).toEqual(["All of it", "paragraph 2", "tiles 1-3", "part 1"]);
    expect([
      vm.reqLabel(null),
      vm.reqLabel({ status: "pending" }),
      vm.reqLabel({ status: "approved" }),
    ]).toEqual(["", "Extension requested", ""]);
    expect([
      vm.stateKey("active"),
      vm.stateKey("not yet"),
      vm.stateKey("revoked"),
    ]).toEqual(["live", "expired", "revoked"]);
    expect(vm.tiers(["E", "D"])).toBe(
      "Managed device (Tier E) or Any browser (Tier D)",
    );
    await vm.sendAsk(); // nothing chosen
    vm.openAsk({ title: "Plan", ownerName: "Al", contentId: "c" });
    await vm.sendAsk();
    expect(changes(calls)).toEqual([
      {
        method: "POST",
        url: "/api/extension-requests",
        body: { contentId: "c" },
      },
    ]);
    expect(vm.notice).toBe('Asked Al for more time on "Plan".');
  });
});

describe("an item's page", () => {
  const meta = {
    isCreator: true,
    status: "active",
    title: "Plan",
    contentType: "document",
    segments: [],
    notBefore: "2026-01-01T00:00:00Z",
    notAfter: "2999-01-01T00:00:00Z",
    leaseTtlDefaultSeconds: 600,
    allowedTiers: ["D"],
    policies: [],
    recipients: [],
  };
  const routes = () => ({
    "GET /api/content/c": meta,
    "GET /api/content/c/access": { licenses: [], shares: [] },
    "PATCH /api/content/c": {
      revokedLicenses: ["l"],
      revokedShares: ["a", "b"],
    },
    "POST /api/license/l/revoke": {},
    "POST /api/share/s/revoke": { revokedLicenses: [], revokedShares: [] },
    "DELETE /api/content/c": {},
  });

  it("knows when something changed, saves it and says what that revoked", async () => {
    app.route.params = { id: "c" };
    const calls = fakeServer(routes());
    const vm = await open(Item);
    expect([vm.dirty, vm.sealState, vm.sealText]).toEqual([
      false,
      "active",
      "Active",
    ]);
    vm.title = "Plan B ";
    expect(vm.dirty).toBe(true);
    vm.discard();
    expect(vm.dirty).toBe(false);
    vm.title = "Plan B ";
    await vm.save();
    expect(changes(calls)[0]!.body.title).toBe("Plan B");
    expect(app.toasts[0]!.detail).toBe(
      "Revoked 1 license and 2 shares that the new rules no longer allow.",
    );
  });

  it("revokes and deletes only after a yes", async () => {
    app.route.params = { id: "c" };
    const calls = fakeServer(routes());
    const vm = await open(Item);
    vm.revokeLicense({ id: "l", displayName: "Bob", kind: "viewer" });
    vm.revokeShare({ id: "s", sharedTo: "Cy", sharedBy: "Bob" });
    vm.revokeItem();
    vm.deleteItem();
    expect(changes(calls)).toHaveLength(0);
    for (const confirm of app.confirms) await confirm.accept();
    expect(changes(calls).map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST /api/license/l/revoke",
      "POST /api/share/s/revoke",
      "PATCH /api/content/c",
      "DELETE /api/content/c",
    ]);
    expect(app.navigated).toEqual(["/content"]);
    expect([
      vm.rangeText({ rangeKind: "whole" }),
      vm.rangeText({ rangeStart: 2, rangeEnd: 2 }),
    ]).toEqual(["all of it", "part 3"]);
  });
});

describe("the recipients table", () => {
  it("adds a person from the directory with the item's tiers, once", async () => {
    fakeServer({
      "GET /api/users/directory": [{ id: "1", email: "a@x", displayName: "A" }],
    });
    let rows: any[] = [];
    const wrapper = mount(Recipients, {
      props: {
        modelValue: rows,
        "onUpdate:modelValue": (v: any) => {
          rows = v;
          void wrapper.setProps({ modelValue: v });
        },
        itemTiers: ["D"],
        defaultTtl: 10,
      },
      shallow: true,
    });
    await flushPromises();
    const vm = wrapper.vm as any;
    vm.pick = vm.available[0];
    vm.add();
    await flushPromises();
    expect(rows).toEqual([
      { email: "a@x", displayName: "A", allowedTiers: ["D"], ttlMinutes: null },
    ]);
    expect(vm.available).toEqual([]);
    vm.toggle(rows[0], "E", true);
    expect(rows[0].allowedTiers).toEqual(["E", "D"]);
    vm.remove("a@x");
    expect(rows).toEqual([]);
  });
});

describe("Admin", () => {
  const bob = {
    id: "b",
    displayName: "Bob",
    email: "bob@x",
    status: "active",
    certs: [],
  };
  const routes = () => ({
    "GET /api/session": { signedIn: true, email: "al@x" },
    "GET /api/admin/users": [bob, { ...bob, id: "gone", status: "disabled" }],
    "GET /api/admin/rekey": [],
    "GET /api/admin/revocations": [],
    "GET /api/admin/audit": { rows: [{ id: 2 }], nextBefore: 2 },
    "GET /api/admin/audit/verify": { ok: true, rowsChecked: 2 },
    "PATCH /api/admin/users/b": { revokedLicenses: ["l"] },
    "DELETE /api/admin/users/b": {
      revokedCerts: 1,
      revokedLicenses: [],
      portalUrl: null,
    },
    "POST /api/admin/users": {
      id: "n",
      displayName: "New",
      portalUrl: "https://pki.test",
    },
    "POST /api/admin/users/n/certs": {},
  });

  it("loads the people, pages the audit log, keeps the tab in the address and checks the chain", async () => {
    const calls = fakeServer(routes());
    const vm = await open(Admin);
    expect([vm.shownUsers.length, vm.disabledCount, vm.tab]).toEqual([
      1,
      1,
      "people",
    ]);
    vm.tab = "audit";
    expect([vm.tab, app.route.query.tab]).toEqual(["audit", "audit"]);
    await vm.loadAudit(true);
    expect(calls.at(-1)!.url).toBe("/api/admin/audit?limit=50&before=2");
    expect(vm.audit).toHaveLength(2);
    await vm.runVerify();
    expect(vm.verify).toEqual({ ok: true, rowsChecked: 2 });
    expect(vm.certSummary([])).toBe("none");
    expect(
      vm.certSummary([
        { hierarchy: "pq", state: "active" },
        { hierarchy: "classical", state: "revoked" },
      ]),
    ).toBe("PQ, active; Classical, revoked");
  });

  it("disables and removes a person only after a yes", async () => {
    const calls = fakeServer(routes());
    const vm = await open(Admin);
    vm.disable(bob);
    vm.remove(bob);
    expect(changes(calls)).toHaveLength(0);
    await app.confirms[0].accept();
    await flushPromises();
    expect(app.toasts[0]!.detail).toBe("1 open license revoked.");
    await app.confirms[1].accept();
    expect(vm.removed.detail).toBe(
      "1 certificate(s), and 0 license(s) revoked.",
    );
  });

  it("adds a person and goes on to their certificate", async () => {
    const calls = fakeServer(routes());
    const vm = await open(Admin);
    vm.openAdd();
    Object.assign(vm.addForm, { email: "n@x", displayName: "New" });
    await vm.submitAdd();
    expect([vm.adding, vm.enrollFor.id, vm.portalUrl]).toEqual([
      false,
      "n",
      "https://pki.test",
    ]);
    await vm.pickCertFile({ target: { files: [new File(["PEM"], "n.crt")] } });
    await vm.submitEnroll();
    expect(changes(calls).at(-1)!.body).toEqual({ certificate: "PEM" });
    expect(vm.enrollFor).toBeNull();
  });
});

describe("page setup", () => {
  const good = { size: "a4", landscape: false, margin: "normal", header: "H" };

  it("accepts a page and its line numbering, and says what is wrong with another", () => {
    const lines = { restart: "page", start: 1, countBy: 5, distance: 0 };
    expect(parsePage({ ...good, lines })).toEqual({
      setup: { size: "a4", landscape: false, margin: "normal", lines },
      text: { header: "H", footer: "" },
    });
    const why = (more: object) => parsePage({ ...good, ...more });
    expect([
      parsePage(null),
      why({ size: "a0" }),
      why({ margin: "x" }),
      why({ landscape: 1 }),
      why({ header: "x".repeat(201) }),
      why({ lines: { ...lines, distance: 9 } }),
    ]).toEqual([
      "page must be an object",
      "page.size must be a4 or letter",
      "page.margin must be normal, narrow or wide",
      "page.landscape must be true or false",
      "page.header must be text of at most 200 characters",
      "page.lines is not a line numbering",
    ]);
  });

  it("turns the page for landscape", () => {
    expect(
      pageGeometry({ size: "a4", landscape: true, margin: "narrow" }),
    ).toMatchObject({
      width: 1123,
      height: 794,
      contentWidth: 1027,
      contentHeight: 698,
    });
  });
});
