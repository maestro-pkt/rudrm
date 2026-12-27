# Create flow and new-content notices (design, approved 2026-12-27)

## Why

Four requests about creating content and hearing about it: steps should have URLs, the rights
table reads better with devices as columns, an item sent to nobody should be a deliberate choice,
and recipients should know about content they have not opened.

## What is built

1. **Step URLs.** `/content/new?step=content|rules|people|check`. Back and Forward move between
   steps. The draft lives only in the page, so a reload, or a link to a later step than the draft
   allows, shows the earliest step that still needs work.
2. **Rights table.** Features are rows, the item's allowed tiers are columns. Each column has a
   "Select all" button that reads "Clear" when every box is ticked. `RulesEditor` is shared, so the
   item page changes too.
3. **Nobody added.** "Encrypt and create" with no recipients asks "Only you will be able to open
   this. Create it anyway?" before anything is sent.
4. **New content.** A count on "Shared with me" of active items the person has not opened, a "New"
   tag on those rows, and a toast when something is sent or shared to them while the site is open.
   "Opened" means a license was issued to them for the item (for a share, after the share was
   made). No schema change.

Out of scope: email and desktop notifications.

## Approaches

- "Opened": derived from `licenses` (chosen: no migration, past opens count) or a new `seen_at`
  column (only worth it if seeing a row in the list should count).
- Step URLs: a query parameter (chosen: one page keeps the draft) or a route per step (needs the
  draft moved into shared state).

## Constraints

Another session is replacing the editor in the same working copy. Edit `new.vue` in small pieces
and leave the editor parts alone.
