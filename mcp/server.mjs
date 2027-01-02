#!/usr/bin/env node
/**
 * @module mcp/server
 * RUDRM's MCP server for creators, over stdio. It acts with the person's own certificate, so it can
 * do what they can; it offers only what is below, and nothing reads protected content.
 * See site/reference/mcp.md.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { api, settings } from "./client.mjs";
import { fromFile } from "./files.mjs";

const config = settings();
const server = new McpServer({ name: "rudrm", version: "0.1.0" });

const id = z.string().uuid().describe("The item's id");
const email = z.string().describe("The person's email address");
const tiers = z
  .array(z.enum(["D", "E"]))
  .min(1)
  .optional()
  .describe("D: any browser (default). E: managed Windows PC only.");
const to = z.union([
  z.object({ email, tiers }).strict(),
  z
    .object({
      groupId: z
        .string()
        .uuid()
        .describe("A group from list_groups: everyone on it"),
      tiers,
    })
    .strict(),
]);
/** A tool's recipient as the API takes it. */
const addressee = ({ tiers, ...who }) => ({
  ...who,
  allowedTiers: tiers ?? ["D"],
});
/** The content fields for a tool that takes a file path or text. */
function sourceOf(path, text) {
  if ((path === undefined) === (text === undefined))
    throw new Error("give either path or text");
  return path === undefined
    ? { contentType: "text", text }
    : fromFile(path, process.env.RUDRM_SUBMIT_DIR);
}

/** Register a tool whose result, or error, goes back as text. */
function tool(name, description, inputSchema, annotations, run) {
  server.registerTool(
    name,
    { description, inputSchema, annotations },
    async (args) => {
      try {
        return {
          content: [
            { type: "text", text: JSON.stringify(await run(args), null, 2) },
          ],
        };
      } catch (e) {
        return { content: [{ type: "text", text: e.message }], isError: true };
      }
    },
  );
}

tool(
  "check_recipients",
  "Check whether RUDRM can send content to these email addresses.",
  { emails: z.array(email).min(1).max(100) },
  { readOnlyHint: true },
  ({ emails }) => api(config, "POST", "/api/recipients/check", { emails }),
);

tool(
  "submit_document",
  "Protect a document and address it to people. It is HELD: nobody can open it until the person releases it in RUDRM. " +
    "Give `path` (a file in the allowed folder) rather than `text` when there is a file.",
  {
    title: z.string().min(1).optional().describe("Defaults to the file's name"),
    path: z
      .string()
      .optional()
      .describe("A .txt, .md, .html or picture file in the allowed folder"),
    text: z.string().optional().describe("Plain text, when there is no file"),
    recipients: z.array(to).max(100).default([]),
    days: z
      .number()
      .int()
      .min(1)
      .max(365)
      .default(7)
      .describe("How long it can be opened"),
    allowSharing: z
      .boolean()
      .default(false)
      .describe("Let recipients share it on"),
    externalRef: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("A repeat with the same value returns the first item"),
  },
  { readOnlyHint: false, destructiveHint: false },
  async ({
    title,
    path,
    text,
    recipients,
    days,
    allowSharing,
    externalRef,
  }) => {
    const { name, ...content } = sourceOf(path, text);
    const people = recipients.map(addressee);
    const allowedTiers = [
      ...new Set(["D", ...people.flatMap((p) => p.allowedTiers)]),
    ];
    const now = Date.now();
    const made = await api(config, "POST", "/api/content", {
      ...content,
      title: title ?? name ?? "Untitled",
      notBefore: new Date(now).toISOString(),
      notAfter: new Date(now + days * 86_400_000).toISOString(),
      allowedTiers,
      policies: allowedTiers.map((tier) => ({
        tier,
        canShare: allowSharing,
        canShareWhole: allowSharing,
      })),
      recipients: people,
      externalRef,
      hold: true,
    });
    return {
      id: made.id,
      title: made.title,
      status: made.status,
      recipients: made.recipients,
      existing: made.existing ?? false,
      skipped: made.skipped,
      release:
        made.status === "draft"
          ? `${config.url.replace(/\/$/, "")}/content/${made.id}`
          : undefined,
    };
  },
);

tool(
  "list_my_items",
  "Your own items, newest first.",
  {
    limit: z.number().int().min(1).max(100).default(25),
    offset: z.number().int().min(0).default(0),
  },
  { readOnlyHint: true },
  async ({ limit, offset }) => {
    const { rows, total } = await api(
      config,
      "GET",
      `/api/content?limit=${limit}&offset=${offset}`,
    );
    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        title: r.title,
        status: r.status,
        notAfter: r.notAfter,
        recipients: r.recipientCount,
        externalRef: r.externalRef,
      })),
    };
  },
);

tool(
  "who_has_read",
  "For one of your items: who has opened it, who hasn't, and how much each had on screen (as their viewer reported it).",
  { id },
  { readOnlyHint: true },
  ({ id }) => api(config, "GET", `/api/content/${id}/readers`),
);

tool(
  "set_recipients",
  "Add people to one of your items or remove them. Others stay as they are. On a released item, added people " +
    "can open it at once, and removed people lose access at once.",
  {
    id,
    add: z.array(to).max(100).default([]),
    remove: z.array(email).max(100).default([]),
  },
  { readOnlyHint: false, destructiveHint: true },
  async ({ id, add, remove }) => {
    // A group added in the same call would bring back someone being removed.
    if (remove.length && add.some((a) => a.groupId))
      throw new Error("remove people and add a group in separate calls");
    const item = await api(config, "GET", `/api/content/${id}`);
    if (!item.isCreator) throw new Error("that isn't your item");
    const lower = (e) => e.trim().toLowerCase();
    const changed = new Set(
      [...remove, ...add.flatMap((a) => a.email ?? [])].map(lower),
    );
    const recipients = [
      ...item.recipients
        .filter((r) => !changed.has(r.email))
        .map(({ email, allowedTiers, leaseTtlOverrideSeconds }) => ({
          email,
          allowedTiers,
          leaseTtlOverrideSeconds,
        })),
      ...add.map((a) =>
        addressee(a.email ? { ...a, email: lower(a.email) } : a),
      ),
    ];
    return api(config, "PATCH", `/api/content/${id}`, { recipients });
  },
);

tool(
  "revoke_item",
  "Revoke one of your items for everyone, at once. This cannot be undone. Ask the person before calling it.",
  { id },
  { readOnlyHint: false, destructiveHint: true },
  ({ id }) => api(config, "PATCH", `/api/content/${id}`, { status: "revoked" }),
);

tool(
  "replace_content",
  "Replace the content of one of your items with a new version. The old version is gone for good, every open copy " +
    "stops working at once, and recipients are told. Ask the person before calling it. The content must be of the " +
    "same kind as before; rules and recipients stay.",
  {
    id,
    path: z
      .string()
      .optional()
      .describe("A .txt, .md, .html or picture file in the allowed folder"),
    text: z.string().optional().describe("Plain text, when there is no file"),
  },
  { readOnlyHint: false, destructiveHint: true },
  ({ id, path, text }) => {
    const { name, ...content } = sourceOf(path, text);
    return api(config, "PUT", `/api/content/${id}/body`, content);
  },
);

tool(
  "invite_person",
  "Send an email inviting someone who has no RUDRM account to start using it, optionally keeping one of your items " +
    "for them. It really sends mail, and the person gets the item as soon as they arrive. Ask the person before calling it.",
  { email, id: id.optional(), tiers },
  { readOnlyHint: false, destructiveHint: true },
  ({ email, id, tiers }) =>
    api(config, "POST", "/api/invitations", {
      email,
      contentId: id,
      allowedTiers: id ? (tiers ?? ["D"]) : undefined,
    }),
);

tool(
  "list_groups",
  "Your groups of people, for sending to many at once.",
  {},
  { readOnlyHint: true },
  () => api(config, "GET", "/api/groups"),
);

tool(
  "manage_group",
  "Create, change or delete one of your groups. `members` replaces the whole list. Items already sent don't change.",
  {
    action: z.enum(["create", "update", "delete"]),
    groupId: z.string().uuid().optional().describe("For update and delete"),
    name: z.string().min(1).max(100).optional(),
    members: z.array(email).max(500).optional(),
  },
  { readOnlyHint: false, destructiveHint: true },
  ({ action, groupId, name, members }) => {
    if ((action === "create") !== (groupId === undefined))
      throw new Error("give groupId to update or delete, not to create");
    if (action === "create")
      return api(config, "POST", "/api/groups", { name, members });
    if (action === "update")
      return api(config, "PATCH", `/api/groups/${groupId}`, { name, members });
    return api(config, "DELETE", `/api/groups/${groupId}`);
  },
);

await server.connect(new StdioServerTransport());
