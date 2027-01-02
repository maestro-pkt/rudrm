/**
 * @module utils/groups
 * A creator's personal lists of people (tables recipient_groups and recipient_group_members).
 * A group is only a shorthand: naming one in `recipients` copies its members into ordinary
 * content_recipients rows there and then, so utils/access.ts knows nothing about groups and a later
 * change to a group changes no item.
 */
import { and, eq, inArray } from "drizzle-orm";
import { createError } from "h3";
import { db } from "../db/index.ts";
import { recipientGroupMembers, recipientGroups, users } from "../db/schema.ts";
import { canBeAddressed, normalizeEmail } from "./recipients.ts";
import { isUuid } from "./ids.ts";

/** Most people on one group, and most groups one person keeps. */
export const MAX_MEMBERS = 500;
export const MAX_GROUPS = 100;

/** A group member that was left out because they can't receive content now. */
export type Skipped = { email: string; groupId: string };

/**
 * Refuses the request with a 400.
 * Called by: the functions below.
 */
function bad(message: string): never {
  throw createError({ statusCode: 400, statusMessage: message });
}

/**
 * A `recipients` list with every `{ groupId, ... }` entry replaced by one entry per member, carrying
 * the group entry's settings and `groupId`. A person named by email wins over any group, and the
 * first group listed wins over later ones. Entries naming a person are passed through untouched, so
 * the caller's own checks (duplicates included) still apply to them.
 * Called by: api/content.post.ts and api/content/[id].patch.ts.
 * @param ownerId - the caller: only their own groups can be named.
 * @param list - the request's `recipients`.
 * @throws 400 for a group that isn't the caller's, or an entry naming both a person and a group.
 */
export async function expandGroups<
  T extends { email?: string; groupId?: string },
>(ownerId: string, list: T[]): Promise<(T & { email: string })[]> {
  const out: (T & { email: string })[] = [];
  const named = new Set(
    list
      .filter((r) => r?.groupId === undefined)
      .map((r) => normalizeEmail(r?.email)),
  );
  for (const entry of list) {
    if (entry?.groupId === undefined) {
      out.push(entry as T & { email: string });
      continue;
    }
    if (entry.email !== undefined)
      bad("a recipient is an email or a groupId, not both");
    const [group] = isUuid(entry.groupId)
      ? await db
          .select()
          .from(recipientGroups)
          .where(
            and(
              eq(recipientGroups.id, entry.groupId),
              eq(recipientGroups.ownerId, ownerId),
            ),
          )
          .limit(1)
      : [];
    if (!group) bad(`no such group: ${entry.groupId}`);
    for (const member of await membersOf([group.id])) {
      if (named.has(member.email)) continue;
      named.add(member.email);
      out.push({ ...entry, email: member.email });
    }
  }
  return out;
}

/**
 * The members of these groups, by name.
 * Called by: expandGroups() and listGroups().
 */
async function membersOf(groupIds: string[]) {
  return db
    .select({ groupId: recipientGroupMembers.groupId, user: users })
    .from(recipientGroupMembers)
    .innerJoin(users, eq(users.id, recipientGroupMembers.userId))
    .where(inArray(recipientGroupMembers.groupId, groupIds))
    .orderBy(users.displayName, users.email)
    .then((rows) => rows.map((r) => ({ ...r.user, groupId: r.groupId })));
}

/**
 * The owner's groups with their members, and whether each could be sent something now.
 * Called by: api/groups/index.get.ts and the routes that change one.
 * @param id - only this group, when given.
 */
export async function listGroups(ownerId: string, id?: string) {
  const groups = await db
    .select()
    .from(recipientGroups)
    .where(
      and(
        eq(recipientGroups.ownerId, ownerId),
        id ? eq(recipientGroups.id, id) : undefined,
      ),
    )
    .orderBy(recipientGroups.name);
  const members = groups.length ? await membersOf(groups.map((g) => g.id)) : [];
  const usable = new Map<string, boolean>();
  for (const m of members)
    if (!usable.has(m.id)) usable.set(m.id, await canBeAddressed(m));
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    members: members
      .filter((m) => m.groupId === g.id)
      .map((m) => ({
        email: m.email,
        displayName: m.displayName,
        userNumber: m.userNumber,
        canReceive: usable.get(m.id)!,
      })),
  }));
}

/**
 * A group name as stored.
 * Called by: the group routes.
 * @throws 400 unless 1 to 100 characters.
 */
export function groupName(name: unknown): string {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed || trimmed.length > 100) bad("name must be 1 to 100 characters");
  return trimmed;
}

/**
 * The user ids for a group's member addresses. Someone already on the group may stay even if they
 * can no longer receive; anyone new must be able to, by the same rule as addressing.
 * Called by: api/groups/index.post.ts and api/groups/[id].patch.ts.
 * @param ownerId - the group's owner, who can't be on it.
 * @param emails - the request's `members`.
 * @param current - user ids already on the group.
 * @throws 400 with the first address that is refused.
 */
export async function memberIds(
  ownerId: string,
  emails: unknown,
  current: Set<string> = new Set(),
): Promise<string[]> {
  if (!Array.isArray(emails) || emails.length > MAX_MEMBERS)
    bad(`members must be a list of at most ${MAX_MEMBERS} addresses`);
  const ids = new Set<string>();
  for (const given of emails) {
    const email = normalizeEmail(given);
    if (!email) bad("a member address is required");
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (!user) bad(`no such person: ${email}`);
    if (user.id === ownerId)
      bad("you can't be on your own group; you can already open what you send");
    if (!current.has(user.id) && !(await canBeAddressed(user)))
      bad(`${email} can't receive content`);
    ids.add(user.id);
  }
  return [...ids];
}
