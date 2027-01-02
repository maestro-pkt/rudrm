/** The console's forms and admin tabs, mounted without PrimeVue: what they send, and what they say. */
import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import RulesEditor from "../../server/app/components/RulesEditor.vue";
import LeakTrace from "../../server/app/components/LeakTrace.vue";
import DeviceAdmin from "../../server/app/components/DeviceAdmin.vue";
import NewItem from "../../server/app/pages/content/new.vue";
import { defaultRules } from "../../server/app/utils/policy-form";
import { app, fakeServer } from "./setup";

/** Mounted with every child stubbed: a test drives the component's own state and functions. */
const shallow = (component: any, props: object = {}) =>
  mount(component, {
    props,
    shallow: true,
    global: { renderStubDefaultSlot: true, config: { warnHandler: () => {} } },
  });

describe("the rules editor", () => {
  it("keeps the device kinds in order, and ticks or clears a whole column", () => {
    const rules = defaultRules();
    const vm = shallow(RulesEditor, { modelValue: rules }).vm as any;
    vm.toggleTier("E", false);
    expect(rules.allowedTiers).toEqual(["D"]);
    vm.toggleTier("E", true);
    expect(rules.allowedTiers).toEqual(["E", "D"]);
    vm.setAll("D");
    expect(Object.values(rules.rights.D).every(Boolean)).toBe(true);
    vm.setAll("D");
    expect(Object.values(rules.rights.D).some(Boolean)).toBe(false);
  });
});

describe("the create page", () => {
  const open = () => shallow(NewItem).vm as any;

  it("says what is missing from the content", async () => {
    fakeServer({
      "GET /api/session": { signedIn: true, displayName: "A", email: "a@x" },
    });
    const vm = open();
    expect(vm.contentProblems).toEqual([
      "Give it a title.",
      "Write something, or add an image.",
    ]);
    vm.title = "T";
    vm.html =
      '<p data-tracked="x">one</p><img src="https://example.test/i.png">';
    expect(vm.contentProblems).toHaveLength(2); // an undecided change, and a linked image
    vm.html = '<h1>Title</h1><p>one</p><img src="data:image/png;base64,AA==">';
    expect(vm.contentProblems).toEqual([]);
    expect(vm.describe).toBe("2 paragraphs and 1 image");
  });

  it("goes back to the first step that needs work", async () => {
    fakeServer({});
    app.route.query = { step: "check" };
    open();
    await flushPromises();
    expect(app.route.query.step).toBe("content");
  });

  it("asks before protecting something for nobody", () => {
    fakeServer({});
    const vm = open();
    vm.confirmPeople();
    expect(app.confirms[0].header).toBe("Nobody added");
    app.confirms[0].accept();
    expect(app.pushed.at(-1)).toEqual({ step: "check" });
    vm.recipients = [
      { email: "a@x", displayName: "A", allowedTiers: ["D"], ttlMinutes: null },
    ];
    vm.confirmPeople();
    expect(app.confirms).toHaveLength(1);
  });
});

describe("Trace a leak", () => {
  const person = {
    id: "p",
    displayName: "Bob",
    email: "bob@x",
    userNumber: "1234567",
  };
  const result = (more: object) => ({
    verdict: "strong",
    person,
    altered: false,
    item: { id: "i", title: "Plan", deleted: false },
    otherItem: false,
    openedAt: null,
    hidden: {
      checked: true,
      person,
      chance: 1e-6,
      letters: 10,
      pictures: 0,
      notCompared: 0,
    },
    morse: {
      status: "issued",
      userNumber: "1234567",
      viewCode: "654321",
      person,
    },
    sides: { status: "none", userNumber: null, viewCode: null, person: null },
    suggestions: [],
    ...more,
  });

  it("sends the picture, the chosen item and the box, and words the answer", async () => {
    const calls = fakeServer({ "POST /api/admin/leaks/trace": result({}) });
    const vm = shallow(LeakTrace).vm as any;
    await vm.trace();
    expect(calls).toHaveLength(0); // no picture yet
    vm.preview = "data:image/png;base64,QUJD";
    vm.item = "typed, not picked";
    await vm.trace();
    expect(vm.error).toBe("Pick the item from the list, or clear the box.");
    vm.crop = { left: 0, top: 0, width: 0.5, height: 0.5 };
    await vm.trace({ id: "i", title: "Plan" });
    expect(calls[0]!.body).toEqual({
      imageBase64: "QUJD",
      contentId: "i",
      crop: vm.crop,
    });
    expect(vm.hiddenText).toBe(
      "Matches Bob. The chance of a false match is under 1 in 1,000,000.",
    );
    expect(vm.markText(vm.result.morse)).toBe("1234567-654321: issued to Bob");
    expect(vm.markText(vm.result.sides)).toBe("Not found");
    expect(
      vm.markText({
        status: "number-only",
        userNumber: "1",
        viewCode: null,
        person,
      }),
    ).toBe("1: Bob's number, without a code");
    expect(
      vm.markText({
        status: "not-issued",
        userNumber: "1",
        viewCode: "2",
        person: null,
      }),
    ).toBe("1-2: not issued by this server");
  });

  it("says why a hidden mark wasn't matched", () => {
    const vm = shallow(LeakTrace).vm as any;
    const text = (hidden: object, item: object | null = null) => {
      vm.result = result({
        item,
        hidden: {
          checked: true,
          person: null,
          chance: null,
          letters: 0,
          pictures: 0,
          notCompared: 0,
          ...hidden,
        },
      });
      return vm.hiddenText;
    };
    expect(text({ checked: false })).toBe("Not checked: choose the item");
    expect(text({ checked: false }, { deleted: true })).toContain(
      "was deleted",
    );
    expect(text({})).toBe("None of this item was recognised in the picture.");
    expect(text({ letters: 5, notCompared: 2 })).toContain(
      "No match in 5 letters and 0 pictures. 2 of the item's pictures",
    );
  });

  it("refuses a picture over 20 MB and shows the server's error", async () => {
    const vm = shallow(LeakTrace).vm as any;
    vm.choose({ target: { files: [{ size: 21 * 1024 * 1024 }] } });
    expect(vm.error).toBe("The picture is over 20 MB.");
    fakeServer({});
    await vm.search({ query: "a b" });
    expect(vm.error).toContain("no route");
  });
});

describe("the Devices tab", () => {
  const pending = (id: string, name: string) => ({
    id,
    name,
    code: id,
    keyStorage: "tpm",
    hardware: "unverified",
  });
  const data = () => ({
    attestation: "require",
    pending: [pending("1", "PC"), pending("2", "PC")],
    devices: [
      { id: "d", name: "OLD", status: "retired" },
      { id: "e", name: "NEW", status: "active" },
    ],
  });

  it("hides retired devices, flags twins and describes the TPM check", async () => {
    fakeServer({ "GET /api/admin/devices": data() });
    const vm = shallow(DeviceAdmin).vm as any;
    await flushPromises();
    expect(vm.shownDevices.map((d: any) => d.id)).toEqual(["e"]);
    expect(vm.retiredCount).toBe(1);
    vm.showRetired = true;
    expect(vm.shownDevices).toHaveLength(2);
    expect(vm.duplicate(vm.data.pending[0])).toBe(true);
    expect([
      vm.hardwareText({ keyStorage: "software" }),
      vm.hardwareText({ hardware: "verified" }),
      vm.hardwareText({ hardware: "exempt" }),
      vm.hardwareText({ hardware: "unverified" }),
    ]).toEqual(["No TPM", "Verified", "Allowed without check", "Not verified"]);
  });

  it("approves one at a time and says how far it got", async () => {
    const calls = fakeServer({
      "GET /api/admin/devices": data(),
      "POST /api/admin/device-enrollments/1/approve": {},
    });
    const vm = shallow(DeviceAdmin).vm as any;
    await flushPromises();
    vm.selected = vm.data.pending;
    await vm.decide("approve");
    expect(app.toasts.at(-1)!.summary).toBe("1 done, then it stopped");
    expect(vm.selected).toEqual([]);
    expect(calls.at(-1)!.url).toBe("/api/admin/devices");
  });

  it("retires and exempts only after a yes", async () => {
    const calls = fakeServer({
      "GET /api/admin/devices": data(),
      "POST /api/admin/devices/e/retire": { revokedLicenses: ["a", "b"] },
      "POST /api/admin/devices/e/exempt": {},
    });
    const vm = shallow(DeviceAdmin).vm as any;
    await flushPromises();
    vm.retire({ id: "e", name: "NEW" });
    vm.exempt({ id: "e", name: "NEW", bootProblems: "Secure Boot off" });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(app.confirms[1].message).toContain("Secure Boot off");
    await app.confirms[0].accept();
    await app.confirms[1].accept();
    expect(app.toasts.map((t) => t.detail ?? t.summary)).toEqual([
      "2 license(s) revoked.",
      "Device allowed",
    ]);
  });
});
