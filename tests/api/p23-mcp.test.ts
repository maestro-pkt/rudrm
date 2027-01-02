/**
 * @module tests/api/p23-mcp.test
 * site/verify/test-plan.md phase 23: the creator MCP server (mcp/), driven by the MCP SDK's own
 * client. Skipped when mcp/ has no node_modules (`npm install` there).
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { emails, PKI_OUT, REPO, SERVER } from "../lib/drm.mjs";
import { getJson } from "./util";

const installed = existsSync(join(REPO, "mcp", "node_modules"));
let client: any;

/** A tool's text result: parsed when it succeeded, else the message. */
async function run(name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content[0].text as string;
  return {
    failed: !!r.isError,
    text,
    data: r.isError ? undefined : JSON.parse(text),
  };
}

describe.skipIf(!installed)("P23 MCP", () => {
  const base = mkdtempSync(join(tmpdir(), "rudrm-mcp-"));
  const folder = join(base, "send");

  beforeAll(async () => {
    mkdirSync(folder);
    writeFileSync(join(folder, "notes.txt"), "First.\n\nSecond.\n");
    writeFileSync(join(folder, "key.pem"), "secret");
    writeFileSync(join(base, "outside.txt"), "secret");
    symlinkSync(join(base, "outside.txt"), join(folder, "link.txt"));
    const sdk = join(
      REPO,
      "mcp",
      "node_modules",
      "@modelcontextprotocol",
      "sdk",
      "dist",
      "esm",
      "client",
    );
    const { Client } = await import(join(sdk, "index.js"));
    const { StdioClientTransport } = await import(join(sdk, "stdio.js"));
    client = new Client({ name: "p23", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(REPO, "mcp", "server.mjs")],
        env: {
          RUDRM_URL: SERVER.origin,
          RUDRM_CA: join(PKI_OUT, "web", "ca-bundle.pem"),
          RUDRM_P12: join(PKI_OUT, "web", "users", "alice.p12"),
          RUDRM_P12_PASSWORD: "drm-dev",
          RUDRM_SUBMIT_DIR: folder,
        },
      }),
    );
  });
  afterAll(() => client?.close());

  it("P23-14 offers these tools and no way to read content", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t: any) => t.name).sort()).toEqual([
      "check_recipients",
      "invite_person",
      "list_groups",
      "list_my_items",
      "manage_group",
      "replace_content",
      "revoke_item",
      "set_recipients",
      "submit_document",
      "who_has_read",
    ]);
  });

  it("P23-15 submits a file held, changes recipients, reports and revokes", async () => {
    expect(
      (await run("check_recipients", { emails: [emails.bob()] })).data
        .results[0].status,
    ).toBe("ok");
    const made = await run("submit_document", {
      path: "notes.txt",
      recipients: [{ email: emails.bob() }],
    });
    expect(made.data, made.text).toMatchObject({
      title: "notes.txt",
      status: "draft",
      recipients: 1,
    });
    const id = made.data.id;
    const changed = await run("set_recipients", {
      id,
      add: [{ email: emails.carol() }],
    });
    expect(changed.failed, changed.text).toBe(false);
    const readers = (await run("who_has_read", { id })).data.readers
      .map((r: any) => r.email)
      .sort();
    expect(readers).toEqual([emails.bob(), emails.carol()].sort());
    await run("set_recipients", { id, remove: [emails.carol()] });
    expect(
      (await getJson("alice", `/api/content/${id}`)).recipients.map(
        (r: any) => r.email,
      ),
    ).toEqual([emails.bob()]);
    expect(
      (await run("list_my_items", {})).data.items.some((i: any) => i.id === id),
    ).toBe(true);
    expect((await run("revoke_item", { id })).data.status).toBe("revoked");
  });

  it("P23-17 makes a group, sends to it, and replaces what was sent", async () => {
    const group = await run("manage_group", {
      action: "create",
      name: `mcp ${Date.now()}`,
      members: [emails.bob()],
    });
    expect(group.failed, group.text).toBe(false);
    const groupId = group.data.id;
    expect(
      (await run("list_groups", {})).data.some((g: any) => g.id === groupId),
    ).toBe(true);
    const made = await run("submit_document", {
      text: "One.",
      recipients: [{ groupId }],
    });
    expect(made.data, made.text).toMatchObject({ recipients: 1, skipped: [] });
    const id = made.data.id;
    expect(
      (
        await run("set_recipients", {
          id,
          add: [{ groupId }],
          remove: [emails.bob()],
        })
      ).failed,
    ).toBe(true);
    expect(
      (await run("set_recipients", { id, add: [{ groupId }] })).failed,
    ).toBe(false);
    expect(
      (await run("replace_content", { id, text: "Two." })).data,
    ).toMatchObject({ version: 2, unchanged: false });
    expect(
      (await run("manage_group", { action: "delete", groupId })).data,
    ).toEqual({ id: groupId });
    await run("revoke_item", { id });
  });

  it("P23-65 invites someone", async () => {
    const r = await run("invite_person", {
      email: `p23-65-${Date.now()}@invite.rudrm.test`,
    });
    expect(r.data, r.text).toMatchObject({ status: "waiting", mailSent: true });
  });

  it("P23-16 reads no file outside the folder, through a link, or of another kind", async () => {
    for (const path of [
      "../outside.txt",
      join(base, "outside.txt"),
      "link.txt",
      "key.pem",
    ]) {
      const r = await run("submit_document", { path });
      expect(r.failed, path).toBe(true);
      expect(r.text).not.toContain("secret");
    }
  });
});
