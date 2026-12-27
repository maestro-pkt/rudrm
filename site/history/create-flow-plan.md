# Create flow and new-content notice: plan

Spec: `create-flow-design.md`. Executed in the working copy, no commits (another session has
uncommitted editor changes in `new.vue`; leave those parts alone).

## Tasks

1. **Rules table** (`app/components/RulesEditor.vue`): rows are `RIGHT_LABELS`, columns the
   allowed tiers. Each column header has a button, "Select all", or "Clear all" when every right
   is ticked, with `aria-label` `Select all, <tier name>`. Checkbox labels stay
   `"<right>, <tier name>"`. Proof: `P8-65` in `tests/e2e/create-flow.spec.ts`.
2. **Step URL** (`app/pages/content/new.vue`): `?step=content|rules|people|check`, pushed on each
   step. A step that can't be reached (reload, typed URL) is replaced: unfinished content goes to
   `content`, unfinished rules to `rules`. Proof: `P8-66`.
3. **Nobody added** (`new.vue`): "Encrypt and create" with no recipients asks "Only you will be
   able to open this. Create it anyway?". Proof: `P8-67`; `editor.spec.ts` accepts it.
4. **Unopened** (`server/utils/unopened.ts` `unopenedContentIds(userId): Promise<Set<string>>`):
   openable now (addressed or shared to the user) and no license of theirs for the content.
   `GET /api/content/unopened-count` answers `{ count }`; both inbox lists add `unopened` to each row.
   Proof: `P5-34` in `tests/api/p5-inbox.test.ts`.
5. **Notice**: event `{ type: "new-content", contentId }`, published for new recipients
   (`content.post.ts`, `content/[id].patch.ts`) and shares (`share.post.ts`). The client toasts,
   shows the count on **Shared with me** and a **New** tag on rows. Proof: `P5-35`.
6. **Docs**: rows in `site/verify/test-plan.md`; the sharing diagram if it shows events.

## Review focus

- An item both addressed and shared counts once (P5-34).
- A revoked, expired or not-yet-open item never counts.
- Re-saving an item's recipients does not notify people who were already on it.
- Step changes must not remount the page and lose the draft (P8-66).
- The other session's editor tests must still pass.
