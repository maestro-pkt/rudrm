/** The groups page, connected services, OAuth consent, invitations and admin services. */
import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import Groups from "../../server/app/pages/groups.vue";
import Connections from "../../server/app/pages/connections.vue";
import Authorize from "../../server/app/pages/oauth/authorize.vue";
import Invitations from "../../server/app/components/Invitations.vue";
import ServiceAdmin from "../../server/app/components/ServiceAdmin.vue";
import About from "../../server/app/pages/about.vue";
import Admin from "../../server/app/pages/admin.vue";
import { app, fakeServer } from "./setup";

const shallow = (component: any, props: object = {}) =>
  mount(component, {
    props,
    shallow: true,
    global: { renderStubDefaultSlot: true, config: { warnHandler: () => {} } },
  });

/** What changed on the server. */
const changes = (calls: { method: string; url: string; body: any }[]) =>
  calls.filter((c) => c.method !== "GET");
/** A person as the directory lists them. */
const person = (email: string, displayName = email.split("@")[0]!) => ({
  email,
  displayName,
});

describe("Groups", () => {
  const group = (id: string, name: string, members: object[] = []) => ({
    id,
    name,
    members,
  });

  it("loads the caller's groups and offers directory people plus lapsed members", async () => {
    const calls = fakeServer({
      "GET /api/groups": [
        group("g1", "Team", [
          { email: "b@x", displayName: "Bob", canReceive: true },
        ]),
      ],
      "GET /api/users/directory": [person("a@x")],
    });
    const vm = shallow(Groups).vm as any;
    await flushPromises();
    expect(calls.map((c) => c.url)).toEqual([
      "/api/groups",
      "/api/users/directory",
    ]);
    expect(vm.groups).toHaveLength(1);
    expect(vm.loaded).toBe(true);
    expect(vm.options.map((p: any) => p.email).sort()).toEqual(["a@x", "b@x"]);

    // A lapsed member who is no longer in the directory is still offered, marked by the template.
    await vm.open(vm.groups[0]);
    expect(vm.editing).toEqual({ id: "g1", name: "Team", members: ["b@x"] });
    vm.open();
    expect(vm.editing).toEqual({ id: undefined, name: "", members: [] });
    vm.open(undefined);
    expect(vm.editing?.id).toBeUndefined();
  });

  it("creates and changes a group, showing a refusal in the dialog", async () => {
    const calls = fakeServer({
      "GET /api/groups": [],
      "GET /api/users/directory": [person("a@x")],
      "POST /api/groups": { id: "g2", name: "New", members: [] },
      "PATCH /api/groups/g1": { id: "g1", name: "Old", members: [] },
      "DELETE /api/groups/g1": {},
    });
    const vm = shallow(Groups).vm as any;
    await flushPromises();
    vm.open();
    Object.assign(vm.editing, { name: "New", members: ["a@x"] });
    await vm.save();
    expect(changes(calls)[0]).toMatchObject({
      method: "POST",
      url: "/api/groups",
      body: { name: "New", members: ["a@x"] },
    });
    expect(vm.editing).toBeNull();
    expect(vm.busy).toBe(false);

    const failing = fakeServer({
      "GET /api/groups": [],
      "GET /api/users/directory": [],
      "POST /api/groups": () =>
        new Response('{"statusMessage":"name in use"}', { status: 409 }),
    });
    vm.open();
    Object.assign(vm.editing!, { name: "Taken" });
    await vm.save();
    expect(vm.error).toBe("name in use");
    expect(vm.editing).not.toBeNull();
    expect(vm.busy).toBe(false);
    expect(failing.length).toBeGreaterThan(0);

    const ok = fakeServer({
      "GET /api/groups": [],
      "GET /api/users/directory": [],
      "PATCH /api/groups/g1": {},
    });
    vm.open(group("g1", "Old"));
    vm.editing!.name = "New";
    await vm.save();
    expect(changes(ok)[0]).toMatchObject({
      method: "PATCH",
      url: "/api/groups/g1",
      body: { name: "New", members: [] },
    });
  });

  it("deletes only after a yes, and reports load and delete failures", async () => {
    const calls = fakeServer({
      "GET /api/groups": [group("g1", "Team")],
      "GET /api/users/directory": [],
      "DELETE /api/groups/g1": () =>
        new Response('{"statusMessage":"gone"}', { status: 404 }),
    });
    const vm = shallow(Groups).vm as any;
    await flushPromises();
    vm.remove(vm.groups[0]);
    expect(changes(calls)).toHaveLength(0);
    expect(app.confirms[0]).toMatchObject({ header: "Delete group" });
    await app.confirms[0].accept();
    expect(vm.loadError).toBe("gone");

    fakeServer({});
    const failed = shallow(Groups).vm as any;
    await flushPromises();
    expect(failed.loadError).toContain("no route");
    expect(failed.loaded).toBe(false);
  });
});

describe("Connected services", () => {
  const row = (more: object = {}) => ({
    id: "c1",
    service: "Editor",
    serviceStatus: "active",
    scopes: ["content:submit"],
    createdAt: "2026-01-01",
    expiresAt: "2026-04-01",
    lastUsedAt: null,
    ...more,
  });

  it("loads the grants and withdraws one only after a yes", async () => {
    const calls = fakeServer({
      "GET /api/oauth/grants": [row()],
      "DELETE /api/oauth/grants/c1": {},
    });
    const vm = shallow(Connections).vm as any;
    await flushPromises();
    expect(vm.rows).toHaveLength(1);
    expect(vm.loaded).toBe(true);
    vm.withdraw(vm.rows[0]);
    expect(changes(calls)).toHaveLength(0);
    expect(app.confirms[0]).toMatchObject({ header: "Withdraw permission" });
    await app.confirms[0].accept();
    expect(changes(calls)[0]).toMatchObject({
      method: "DELETE",
      url: "/api/oauth/grants/c1",
    });
    expect(calls.at(-1)!.url).toBe("/api/oauth/grants");
  });

  it("shows load and withdraw errors", async () => {
    fakeServer({});
    const vm = shallow(Connections).vm as any;
    await flushPromises();
    expect(vm.error).toContain("no route");
    expect(vm.loaded).toBe(false);

    fakeServer({
      "GET /api/oauth/grants": [row()],
      "DELETE /api/oauth/grants/c1": () =>
        new Response('{"statusMessage":"refused"}', { status: 403 }),
    });
    const other = shallow(Connections).vm as any;
    await flushPromises();
    other.withdraw(other.rows[0]);
    await app.confirms[0].accept();
    expect(other.error).toBe("refused");
  });
});

describe("OAuth consent", () => {
  const params = {
    response_type: "code",
    client_id: "c",
    redirect_uri: "https://editor.example/cb",
    scope: "content:submit",
    state: "s",
    code_challenge: "A".repeat(43),
    code_challenge_method: "S256",
  };
  const found = {
    service: { name: "Editor", description: "Writes things", contact: "ops@x" },
    redirectHost: "editor.example",
    scopes: ["content:submit", "readers:read"],
    defaultDays: 90,
    maxDays: 365,
  };

  it("loads what the service asks, and starts with nothing chosen", async () => {
    app.route.query = { ...params };
    const calls = fakeServer({ "GET /api/oauth/request": found });
    const vm = shallow(Authorize).vm as any;
    await flushPromises();
    expect(calls[0]!.url).toContain("/api/oauth/request?response_type=code");
    expect(vm.request).toEqual(found);
    expect([vm.chosen, vm.days]).toEqual([[], 90]);
  });

  it("sends the person's answer and follows the reply", async () => {
    const assign = vi.fn();
    vi.spyOn(window.location, "assign").mockImplementation(assign as never);
    app.route.query = { ...params };
    const calls = fakeServer({
      "GET /api/oauth/request": found,
      "POST /api/oauth/consent": () => ({
        redirect: "https://editor.example/cb?code=1&state=s",
      }),
    });
    const vm = shallow(Authorize).vm as any;
    await flushPromises();
    vm.chosen = ["content:submit"];
    vm.days = 30;
    await vm.answer(true);
    expect(calls.at(-1)).toMatchObject({
      method: "POST",
      url: "/api/oauth/consent",
      body: { params, allow: true, scopes: ["content:submit"], days: 30 },
    });
    expect(assign).toHaveBeenCalledWith(
      "https://editor.example/cb?code=1&state=s",
    );
    expect(vm.busy).toBe(true); // leaving the page

    await vm.answer(false);
    expect(calls.at(-1)!.body.allow).toBe(false);
  });

  it("follows a redirect the server hands back before showing anything, and shows refusals", async () => {
    const assign = vi.fn();
    vi.spyOn(window.location, "assign").mockImplementation(assign as never);
    app.route.query = { ...params };
    fakeServer({
      "GET /api/oauth/request": {
        redirect: "https://editor.example/cb?error=invalid_scope",
      },
    });
    const vm = shallow(Authorize).vm as any;
    await flushPromises();
    expect(assign).toHaveBeenCalledWith(
      "https://editor.example/cb?error=invalid_scope",
    );
    expect(vm.request).toBeNull();

    app.route.query = { ...params };
    fakeServer({});
    const failed = shallow(Authorize).vm as any;
    await flushPromises();
    expect(failed.error).toContain("no route");

    app.route.query = { ...params };
    fakeServer({
      "GET /api/oauth/request": found,
      "POST /api/oauth/consent": () =>
        new Response('{"statusMessage":"choose a scope"}', { status: 400 }),
    });
    const refused = shallow(Authorize).vm as any;
    await flushPromises();
    refused.chosen = ["content:submit"];
    await refused.answer(true);
    expect(refused.error).toBe("choose a scope");
    expect(refused.busy).toBe(false);
  });
});

describe("Invitations", () => {
  const row = (id: string, status = "waiting") => ({
    id,
    email: `${id}@invite.rudrm.test`,
    invitedBy: "alice@rudrm.test",
    expiresAt: "2999-01-01",
    status,
  });

  it("reads the item's invitations and shows the form only when enabled", async () => {
    const calls = fakeServer({
      "GET /api/invitations": {
        enabled: true,
        domains: ["invite.rudrm.test"],
        invitations: [row("a")],
      },
    });
    const vm = shallow(Invitations, { contentId: "c1" }).vm as any;
    await flushPromises();
    expect(calls[0]!.url).toBe("/api/invitations?contentId=c1");
    expect([vm.enabled, vm.domains, vm.rows.length]).toEqual([
      true,
      ["invite.rudrm.test"],
      1,
    ]);
  });

  it("asks the admin list for everyone's, and shows nothing when off and empty", async () => {
    const calls = fakeServer({
      "GET /api/invitations": { enabled: false, domains: [], invitations: [] },
    });
    const vm = shallow(Invitations, { all: true }).vm as any;
    await flushPromises();
    expect(calls[0]!.url).toBe("/api/invitations?all=1");
    expect([vm.enabled, vm.rows]).toEqual([false, []]);
    fakeServer({});
    const failed = shallow(Invitations, { contentId: "c1" }).vm as any;
    await flushPromises();
    expect(failed.error).toContain("no route");
  });

  it("invites an address, says whether a mail went out, and cancels", async () => {
    let sent = true;
    const calls = fakeServer({
      "GET /api/invitations": {
        enabled: true,
        domains: ["invite.rudrm.test"],
        invitations: [row("a")],
      },
      "POST /api/invitations": () => ({ mailSent: sent }),
      "DELETE /api/invitations/a": {},
    });
    const vm = shallow(Invitations, { contentId: "c1" }).vm as any;
    await flushPromises();
    vm.email = " new@invite.rudrm.test ";
    await vm.send();
    expect(changes(calls)[0]).toMatchObject({
      method: "POST",
      url: "/api/invitations",
      body: { email: " new@invite.rudrm.test ", contentId: "c1" },
    });
    expect(app.toasts.at(-1)).toMatchObject({ summary: "Invitation sent" });
    expect(vm.email).toBe("");
    expect(vm.busy).toBe(false);

    sent = false;
    vm.email = "again@invite.rudrm.test";
    await vm.send();
    expect(app.toasts.at(-1)).toMatchObject({
      summary: "Added to their invitation",
    });

    await vm.cancel(row("a"));
    expect(changes(calls).at(-1)).toMatchObject({
      method: "DELETE",
      url: "/api/invitations/a",
    });
  });

  it("shows a refusal when sending fails", async () => {
    fakeServer({
      "GET /api/invitations": { enabled: true, domains: [], invitations: [] },
      "POST /api/invitations": () =>
        new Response('{"statusMessage":"not in a listed domain"}', {
          status: 400,
        }),
    });
    const vm = shallow(Invitations, { contentId: "c1" }).vm as any;
    await flushPromises();
    vm.email = "out@elsewhere.test";
    await vm.send();
    expect(vm.error).toBe("not in a listed domain");
    expect(vm.busy).toBe(false);
  });
});

describe("Admin services", () => {
  const svc = (more: object = {}) => ({
    id: "s1",
    name: "Editor",
    description: "Writes",
    contact: "ops@x",
    redirectUris: ["https://editor.example/cb"],
    allowedScopes: ["content:submit"],
    status: "active",
    connections: 2,
    certs: [
      {
        subject: "cn=editor",
        fingerprint: "F".repeat(64),
        notAfter: "2999-01-01",
      },
    ],
    ...more,
  });

  it("loads services, opens a new or existing one and saves trimmed redirects", async () => {
    const calls = fakeServer({
      "GET /api/admin/services": [svc()],
      "POST /api/admin/services": svc({ id: "s2", name: "New" }),
      "PATCH /api/admin/services/s1": svc(),
    });
    const vm = shallow(ServiceAdmin).vm as any;
    await flushPromises();
    expect(vm.services).toHaveLength(1);
    expect(vm.loaded).toBe(true);

    vm.open();
    expect(vm.editing).toEqual({
      name: "",
      description: "",
      contact: "",
      redirects: "",
      allowedScopes: [],
    });
    Object.assign(vm.editing!, {
      name: "New",
      redirects: " https://a.test/cb \n\n https://b.test/cb ",
      allowedScopes: ["readers:read"],
    });
    vm.save();
    await flushPromises();
    expect(changes(calls)[0]).toMatchObject({
      method: "POST",
      url: "/api/admin/services",
      body: {
        name: "New",
        description: "",
        contact: "",
        allowedScopes: ["readers:read"],
        redirectUris: ["https://a.test/cb", "https://b.test/cb"],
      },
    });
    expect(vm.editing).toBeNull();

    vm.open(svc());
    expect(vm.editing).toMatchObject({
      id: "s1",
      redirects: "https://editor.example/cb",
    });
    vm.editing!.name = "Renamed";
    vm.save();
    await flushPromises();
    expect(changes(calls)[1]).toMatchObject({
      method: "PATCH",
      url: "/api/admin/services/s1",
      body: { name: "Renamed" },
    });
  });

  it("shows a refusal in the dialog and load errors on the page", async () => {
    fakeServer({
      "GET /api/admin/services": [svc()],
      "PATCH /api/admin/services/s1": () =>
        new Response('{"statusMessage":"bad address"}', { status: 400 }),
    });
    const vm = shallow(ServiceAdmin).vm as any;
    await flushPromises();
    vm.open(vm.services[0]);
    vm.save();
    await flushPromises();
    expect(vm.formError).toBe("bad address");
    expect(vm.editing).not.toBeNull();
    expect(vm.busy).toBe(false);

    fakeServer({});
    const failed = shallow(ServiceAdmin).vm as any;
    await flushPromises();
    expect(failed.error).toContain("no route");
  });

  it("adds a certificate from a chosen file", async () => {
    const calls = fakeServer({
      "GET /api/admin/services": [svc({ certs: [] })],
      "POST /api/admin/services/s1/certs": {},
    });
    const vm = shallow(ServiceAdmin).vm as any;
    await flushPromises();
    vm.openCert(vm.services[0]);
    expect(vm.certFor?.id).toBe("s1");
    expect(vm.pem).toBe("");
    await vm.pickCert({ target: { files: [] } });
    expect(vm.pem).toBe("");
    await vm.pickCert({ target: { files: [new File(["CERT PEM"], "s.crt")] } });
    expect(vm.pem).toBe("CERT PEM");
    await vm.send(`/api/admin/services/${vm.certFor.id}/certs`, "POST", {
      certificate: vm.pem,
    });
    expect(changes(calls)[0]).toMatchObject({
      method: "POST",
      url: "/api/admin/services/s1/certs",
      body: { certificate: "CERT PEM" },
    });
    expect(vm.certFor).toBeNull();
  });

  it("disables only after a yes, enables directly, and reports a status failure", async () => {
    const calls = fakeServer({
      "GET /api/admin/services": [
        svc(),
        svc({ id: "s2", name: "Off", status: "disabled" }),
      ],
      "PATCH /api/admin/services/s1": svc({ status: "disabled" }),
      "PATCH /api/admin/services/s2": svc({ id: "s2", status: "active" }),
    });
    const vm = shallow(ServiceAdmin).vm as any;
    await flushPromises();
    vm.disable(vm.services[0]);
    expect(changes(calls)).toHaveLength(0);
    expect(app.confirms[0]).toMatchObject({ header: "Disable service" });
    await app.confirms[0].accept();
    expect(changes(calls)[0]).toMatchObject({
      method: "PATCH",
      url: "/api/admin/services/s1",
      body: { status: "disabled" },
    });

    await vm.setStatus(vm.services[1], "active");
    expect(changes(calls)[1]).toMatchObject({
      method: "PATCH",
      url: "/api/admin/services/s2",
      body: { status: "active" },
    });

    fakeServer({
      "GET /api/admin/services": [svc()],
      "PATCH /api/admin/services/s1": () =>
        new Response('{"statusMessage":"nope"}', { status: 409 }),
    });
    const failed = shallow(ServiceAdmin).vm as any;
    await flushPromises();
    await failed.setStatus(failed.services[0], "disabled");
    expect(failed.error).toBe("nope");
  });
});

describe("About and the admin tabs", () => {
  it("renders the landing page component", () => {
    const vm = shallow(About).vm;
    expect(vm).toBeTruthy();
  });

  it("accepts the invitations and services tabs from the address", async () => {
    fakeServer({
      "GET /api/session": { signedIn: true, isAdmin: true },
      "GET /api/admin/users": [],
      "GET /api/admin/rekey": [],
      "GET /api/admin/revocations": [],
      "GET /api/admin/audit": { rows: [], nextBefore: null },
    });
    app.route.query = { tab: "services" };
    const vm = shallow(Admin).vm as any;
    await flushPromises();
    expect(vm.tab).toBe("services");
    vm.tab = "invitations";
    expect(app.pushed.at(-1)).toEqual({ tab: "invitations" });
  });
});
