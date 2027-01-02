<script setup lang="ts">
/**
 * @module pages/content/[id]
 * One item (`/content/:id`): for its creator this is the policy editor (plan.md
 * §10) — title/rules/people forms, who holds access now, targeted revocations,
 * whole-item revoke, and delete. Anyone else who can open it sees a short
 * summary with Open/Copy ID only.
 *
 * Access: signed-in users (mTLS); the server decides creator vs. recipient vs.
 * share-holder from `GET /api/content/:id` (`isCreator`), and every mutation
 * route re-checks ownership server-side. Editing is enabled only for an
 * active item the caller created (`canEdit`).
 *
 * Data flow: `GET /api/content/:id` on mount (browser-only — SSR has no
 * client cert), plus `GET /api/content/:id/access` for creators (live
 * licenses/shares). Saves `PATCH /api/content/:id`; revocations
 * `POST /api/license/:id/revoke` and `POST /api/share/:id/revoke`; delete
 * `DELETE /api/content/:id`. After a save the server reconciles access
 * (`reconcileContentAccess`): people whose access the new rules remove lose
 * their licenses/shares at once, which the response counts for the toast.
 * Lifecycle: the form snapshot drives the sticky save bar's dirty state.
 */
// One item. For its creator this is the policy editor (plan.md §10): rules,
// people, who holds access now, revocation. Anyone else who can open it
// sees a short summary with Open and Share.
const route = useRoute();
const id = computed(() => String(route.params.id));
const toast = useToast();
const confirm = useConfirm();

const meta = ref<any>(null);
const access = ref<{ licenses: any[]; shares: any[] } | null>(null);
const loadError = ref("");
const title = ref("");
const rules = ref<RulesForm | null>(null);
const recipients = ref<RecipientRow[]>([]);
const snapshot = ref("");
/** One person in GET /api/content/:id/readers. */
type Reader = {
  userId: string;
  email: string;
  displayName: string;
  via: string[];
  firstOpened: string | null;
  lastOpened: string | null;
  openedThisVersion: boolean;
  openCount: number;
  channels: string[];
  printed: number;
  secondsViewed: number | null;
  partsSeen: number | null;
  partsTotal: number;
};
const readers = ref<{ tracking: boolean; readers: Reader[] } | null>(null);
const saving = ref(false);
const saveError = ref("");

/**
 * The form as text, to compare with the snapshot.
 * Called by: the `dirty` computed and load().
 */
const formJson = () =>
  JSON.stringify([title.value, rules.value, recipients.value]);
const dirty = computed(
  () => rules.value !== null && formJson() !== snapshot.value,
);
const problems = computed(() =>
  rules.value ? rulesProblems(rules.value, recipients.value) : [],
);
const canEdit = computed(
  () =>
    meta.value?.isCreator &&
    (meta.value.status === "active" || meta.value.status === "draft"),
);

/**
 * Load the item and, for its creator, fill the form and list who has access.
 * Called by: Vue, on mount; and after every save or revocation.
 */
async function load() {
  loadError.value = "";
  try {
    meta.value = await api(`/api/content/${id.value}`);
    if (meta.value.isCreator) {
      title.value = meta.value.title;
      rules.value = rulesFromMeta(meta.value);
      recipients.value = recipientsFromMeta(meta.value);
      snapshot.value = formJson();
      access.value = await api(`/api/content/${id.value}/access`);
      readers.value = await api(`/api/content/${id.value}/readers`);
    }
  } catch (e) {
    loadError.value = (e as Error).message;
  }
}
onMounted(load);
// Someone opened one of my items: refresh the report only, so that unsaved edits stay.
const events = useDrmEvents();
watch(
  () => events.value.opened,
  async () => {
    if (meta.value?.isCreator)
      readers.value = await api(`/api/content/${id.value}/readers`).catch(
        () => readers.value,
      );
  },
);

/** How long, for the report. Called by: the template. */
const timeText = (s: number) =>
  s < 60 ? `${s} s` : `${Math.round(s / 60)} min`;
const CHANNELS: Record<string, string> = {
  viewer: "viewer",
  word: "Word",
  ppt: "PowerPoint",
  outlook: "email",
};

/** The seal's state: the stored status, or "expired" once an active item's window has closed. */
const sealState = computed(() => {
  const m = meta.value;
  if (!m) return "draft";
  if (m.status !== "active") return m.status;
  const now = Date.now();
  if (now > new Date(m.notAfter).getTime()) return "expired";
  return "active";
});
const sealText = computed(
  () =>
    ({
      active: "Active",
      revoked: "Revoked",
      expired: "Closed",
      draft: "Draft",
    })[sealState.value] ?? sealState.value,
);

/**
 * Human summary for a save/revoke response that reconciled access, e.g.
 * "Revoked 2 licenses and 1 share that the new rules no longer allow."; empty
 * string when nothing was cut off.
 * Called by: save(), revokeShare() and revokeItem().
 * @param r counts returned by the mutation response
 */
function summarize(r: { revokedLicenses: string[]; revokedShares: string[] }) {
  const parts = [];
  if (r.revokedLicenses.length)
    parts.push(
      `${r.revokedLicenses.length} license${r.revokedLicenses.length > 1 ? "s" : ""}`,
    );
  if (r.revokedShares.length)
    parts.push(
      `${r.revokedShares.length} share${r.revokedShares.length > 1 ? "s" : ""}`,
    );
  return parts.length
    ? `Revoked ${parts.join(" and ")} that the new rules no longer allow.`
    : "";
}

/**
 * Save title/rules/people (`PATCH /api/content/:id`). The server reconciles
 * access afterwards and returns what it revoked; the form is then reloaded
 * from the server so the snapshot (dirty check) matches stored state.
 * Called by: Vue, on click of Save changes.
 */
async function save() {
  saving.value = true;
  saveError.value = "";
  try {
    const r = await api(`/api/content/${id.value}`, {
      method: "PATCH",
      body: {
        title: title.value.trim(),
        ...rulesBody(rules.value!, recipients.value),
      },
    });
    toast.add({
      severity: "success",
      summary: "Changes saved",
      detail: summarize(r) || "They apply from each person's next key renewal.",
      life: 6000,
    });
    await load();
  } catch (e) {
    saveError.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}

/**
 * Release a held item: from now its people can open it (`PATCH` status "active").
 * Called by: Vue, on click of Release.
 */
async function release() {
  try {
    await api(`/api/content/${id.value}`, {
      method: "PATCH",
      body: { status: "active", reviewed: meta.value.revision },
    });
    toast.add({
      severity: "success",
      summary: "Item released",
      detail: "The people on it can open it now.",
      life: 5000,
    });
    await load();
  } catch (e) {
    toast.add({
      severity: "error",
      summary: "Not released",
      detail: (e as Error).message,
      life: 6000,
    });
    // Show what it holds now.
    await load();
  }
}

/**
 * Reset the form to the last loaded server state (discards unsaved edits).
 * Does not touch the snapshot, so the dirty flag clears by comparison.
 * Called by: Vue, on click of Discard.
 */
function discard() {
  rules.value = rulesFromMeta(meta.value);
  recipients.value = recipientsFromMeta(meta.value);
  title.value = meta.value.title;
}

/**
 * Confirm, then revoke one live license (`POST /api/license/:id/revoke`).
 * Revocation is pushed to the holder's open viewers over SSE, so open copies
 * blank immediately rather than at next renewal.
 * Called by: Vue, on click of Revoke in the licenses table.
 * @param l license row from the access list
 */
function revokeLicense(l: any) {
  confirm.require({
    header: "Revoke this license?",
    message: `${l.displayName} loses access on this ${l.kind === "viewer" ? "viewer" : "Office"} license now. Open copies go blank.`,
    acceptProps: { label: "Revoke license", severity: "danger" },
    rejectProps: { label: "Keep", severity: "secondary", text: true },
    accept: async () => {
      try {
        await api(`/api/license/${l.id}/revoke`, { method: "POST" });
        toast.add({
          severity: "success",
          summary: "License revoked",
          life: 4000,
        });
        await load();
      } catch (e) {
        toast.add({
          severity: "error",
          summary: "Not revoked",
          detail: (e as Error).message,
          life: 6000,
        });
      }
    },
  });
}

/**
 * Confirm, then revoke one live share (`POST /api/share/:id/revoke`).
 * Downstream shares made from it are revoked too (server reconciliation);
 * the response counts everything revoked for the toast.
 * Called by: Vue, on click of Revoke in the shares table.
 * @param s share row from the access list
 */
function revokeShare(s: any) {
  confirm.require({
    header: "Revoke this share?",
    message: `${s.sharedTo} loses what ${s.sharedBy} shared, and anything they shared on from it.`,
    acceptProps: { label: "Revoke share", severity: "danger" },
    rejectProps: { label: "Keep", severity: "secondary", text: true },
    accept: async () => {
      try {
        const r = await api(`/api/share/${s.id}/revoke`, { method: "POST" });
        toast.add({
          severity: "success",
          summary: "Share revoked",
          detail: summarize(r),
          life: 5000,
        });
        await load();
      } catch (e) {
        toast.add({
          severity: "error",
          summary: "Not revoked",
          detail: (e as Error).message,
          life: 6000,
        });
      }
    },
  });
}

/**
 * Confirm, then revoke the whole item (`PATCH /api/content/:id` with
 * `status: "revoked"`). Ends every license and share and blanks open copies;
 * irreversible. (Delete, below, additionally removes the blobs and the row
 * from everyone's lists.)
 * Called by: Vue, on click of Revoke item.
 */
function revokeItem() {
  confirm.require({
    header: "Revoke the whole item?",
    message:
      "Nobody, including people you've sent it to, can open it again, and open copies go blank now. This can't be undone.",
    acceptProps: { label: "Revoke item", severity: "danger" },
    rejectProps: { label: "Keep it", severity: "secondary", text: true },
    accept: async () => {
      try {
        const r = await api(`/api/content/${id.value}`, {
          method: "PATCH",
          body: { status: "revoked" },
        });
        toast.add({
          severity: "success",
          summary: "Item revoked",
          detail: summarize(r),
          life: 6000,
        });
        await load();
      } catch (e) {
        toast.add({
          severity: "error",
          summary: "Not revoked",
          detail: (e as Error).message,
          life: 6000,
        });
      }
    },
  });
}

/**
 * Confirm, then delete the item (`DELETE /api/content/:id`). The server
 * tombstones the row (audit/licenses still point at it), revokes live
 * licenses/shares, and deletes the encrypted blobs; this page then leaves
 * for the list. Distinct from revoke: the item disappears from everyone's
 * lists instead of remaining visible as "revoked".
 * Called by: Vue, on click of Delete item.
 */
function deleteItem() {
  confirm.require({
    header: "Delete this item?",
    message:
      "It will be removed from your list and from everyone else's, open copies will go blank, and its encrypted files will be deleted. This can't be undone — revoking (above) keeps the item listed as revoked instead.",
    acceptProps: { label: "Delete item", severity: "danger" },
    rejectProps: { label: "Keep it", severity: "secondary", text: true },
    accept: async () => {
      try {
        await api(`/api/content/${id.value}`, { method: "DELETE" });
        toast.add({ severity: "success", summary: "Item deleted", life: 5000 });
        await navigateTo("/content");
      } catch (e) {
        toast.add({
          severity: "error",
          summary: "Not deleted",
          detail: (e as Error).message,
          life: 6000,
        });
      }
    },
  });
}

/**
 * Copy the content UUID to the clipboard (recipients open it via `/viewer/<id>`).
 * Called by: Vue, on click of Copy content ID.
 */
async function copyId() {
  await navigator.clipboard.writeText(id.value);
  toast.add({
    severity: "info",
    summary: "Content ID copied",
    detail: "Send it to the people you added.",
    life: 3000,
  });
}

/**
 * What a share covers, in 1-based part numbers.
 * Called by: the template, for each share.
 * @param s share row from the access list
 */
const rangeText = (s: any) =>
  s.rangeKind === "whole"
    ? "all of it"
    : s.rangeStart === s.rangeEnd
      ? `part ${s.rangeStart + 1}`
      : `parts ${s.rangeStart + 1}-${s.rangeEnd + 1}`;
</script>

<template>
  <main class="pq-page">
    <p v-if="loadError" class="pq-error">
      Couldn't open this item: {{ loadError }}
    </p>
    <p v-else-if="!meta" class="pq-muted">Loading…</p>
    <template v-else>
      <div class="head">
        <span
          class="pq-seal"
          :data-state="sealState"
          role="img"
          :aria-label="`State: ${sealText}`"
          >{{ sealText }}</span
        >
        <div class="head-text">
          <h1>{{ meta.title }}</h1>
          <p class="pq-muted">
            {{ describeContent(meta) }}. Viewable
            {{ fmtDate(meta.notBefore) }} to {{ fmtDate(meta.notAfter) }}.
            <template v-if="meta.version > 1"
              >Version {{ meta.version }}, replaced
              {{ fmtDate(meta.replacedAt) }}.</template
            >
          </p>
          <div class="pq-actions top">
            <NuxtLink
              v-if="meta.status === 'active'"
              :to="`/viewer/${id}`"
              target="_blank"
              ><Button label="Open in viewer" severity="secondary"
            /></NuxtLink>
            <Button
              label="Copy content ID"
              severity="secondary"
              text
              @click="copyId"
            />
            <span class="pq-id pq-muted">{{ id }}</span>
          </div>
        </div>
      </div>

      <template v-if="!meta.isCreator">
        <p class="pq-muted">
          {{
            meta.accessVia === "share"
              ? "Someone shared this with you."
              : "This was sent to you."
          }}
          You can open it on:
          {{
            meta.yourAllowedTiers.map((t: Tier) => TIER_NAMES[t]).join(", ")
          }}.
        </p>
      </template>

      <template v-else>
        <p v-if="meta.status === 'revoked'" class="pq-band revoked-note">
          This item is revoked. Nobody can open it, and its rules can't be
          changed.
        </p>

        <p
          v-if="meta.status === 'draft' && (meta.sentBy || meta.changedBy)"
          class="pq-band"
          data-testid="by-service"
        >
          <template v-if="meta.sentBy"
            ><strong>Sent by {{ meta.sentBy }}</strong>.
          </template>
          <template v-if="meta.changedBy"
            ><strong>Changed by {{ meta.changedBy }}</strong>.
          </template>
          An outside service did this for you. Look before you release.
        </p>
        <div v-if="meta.status === 'draft'" class="pq-band pq-row-between">
          <p class="pq-muted danger-text">
            Held: nobody but you can open it yet. Check the rules and people
            below, save, then release it.
          </p>
          <Button label="Release" :disabled="dirty" @click="release" />
        </div>

        <template v-if="canEdit && rules">
          <h2>Rules</h2>
          <div class="pq-band">
            <div class="pq-field title-field">
              <label for="title">Title</label>
              <InputText id="title" v-model="title" />
            </div>
            <RulesEditor v-model="rules" :content-type="meta.contentType" />
          </div>

          <h2>People</h2>
          <div class="pq-band">
            <RecipientsEditor
              v-model="recipients"
              :item-tiers="rules.allowedTiers"
              :default-ttl="rules.leaseTtlMinutes"
            />
          </div>

          <div class="save-bar" :class="{ dirty }">
            <ul v-if="problems.length" class="pq-error problems">
              <li v-for="p in problems" :key="p">{{ p }}</li>
            </ul>
            <p v-else-if="saveError" class="pq-error" role="alert">
              Not saved: {{ saveError }}
            </p>
            <p v-else class="pq-muted">
              {{
                dirty
                  ? "Unsaved changes. People who lose access are cut off as soon as you save."
                  : "No unsaved changes."
              }}
            </p>
            <div class="pq-actions flat">
              <Button
                label="Discard"
                severity="secondary"
                text
                :disabled="!dirty || saving"
                @click="discard"
              />
              <Button
                label="Save changes"
                :disabled="!dirty || problems.length > 0"
                :loading="saving"
                @click="save"
              />
            </div>
          </div>
        </template>

        <h2>Who has read it</h2>
        <div class="pq-band">
          <DataTable
            :value="readers?.readers ?? []"
            data-key="userId"
            size="small"
            paginator
            :rows="10"
            :always-show-paginator="false"
          >
            <template #empty
              ><p class="pq-muted">Nobody has been given it yet.</p></template
            >
            <Column header="Person">
              <template #body="{ data }"
                >{{ data.displayName }}
                <span class="pq-muted">{{ data.email }}</span></template
              >
            </Column>
            <Column header="Opened">
              <template #body="{ data }">
                <span v-if="!data.openCount" class="pq-muted">not yet</span>
                <template v-else
                  >{{ fmtDate(data.lastOpened) }}
                  <span class="pq-muted"
                    >({{ data.openCount }}×,
                    {{
                      data.channels
                        .map((c: string) => CHANNELS[c] ?? c)
                        .join(", ")
                    }})</span
                  >
                  <Tag
                    v-if="!data.openedThisVersion"
                    value="earlier version"
                    severity="warn"
                  />
                </template>
              </template>
            </Column>
            <Column v-if="readers?.tracking" header="On screen">
              <template #body="{ data }">
                <span v-if="!data.secondsViewed" class="pq-muted">-</span>
                <template v-else
                  >{{ timeText(data.secondsViewed) }}, {{ data.partsSeen }} of
                  {{ data.partsTotal }} parts</template
                >
              </template>
            </Column>
            <Column header="Printed"
              ><template #body="{ data }">{{
                data.printed || "-"
              }}</template></Column
            >
          </DataTable>
          <p v-if="readers?.tracking" class="pq-muted">
            "On screen" is what each person's viewer reported, so it can be
            faked or blocked, and it doesn't show that anything was understood.
            Office and email clips only show that they were opened.
          </p>
        </div>

        <Invitations :content-id="id" />

        <h2>Who has access now</h2>
        <div class="pq-band">
          <h3 class="first">Licenses</h3>
          <DataTable
            :value="access?.licenses ?? []"
            data-key="id"
            size="small"
            paginator
            :rows="10"
            :always-show-paginator="false"
          >
            <template #empty
              ><p class="pq-muted">Nobody has opened it yet.</p></template
            >
            <Column header="Person">
              <template #body="{ data }"
                >{{ data.displayName }}
                <span class="pq-muted">{{ data.email }}</span></template
              >
            </Column>
            <Column field="kind" header="Used for" />
            <Column header="Device">
              <template #body="{ data }">{{
                TIER_NAMES[data.tier as Tier]
              }}</template>
            </Column>
            <Column header="Issued"
              ><template #body="{ data }">{{
                fmtDate(data.issuedAt)
              }}</template></Column
            >
            <Column header="State">
              <template #body="{ data }"
                ><span class="pq-state" :data-state="data.state">{{
                  data.state
                }}</span></template
              >
            </Column>
            <Column header="">
              <template #body="{ data }">
                <Button
                  v-if="data.state === 'live'"
                  label="Revoke"
                  text
                  severity="danger"
                  @click="revokeLicense(data)"
                />
              </template>
            </Column>
          </DataTable>

          <h3>Shares</h3>
          <DataTable :value="access?.shares ?? []" data-key="id" size="small">
            <template #empty
              ><p class="pq-muted">Nobody has shared it on.</p></template
            >
            <Column header="From → to">
              <template #body="{ data }"
                >{{ data.sharedBy }} to {{ data.sharedTo }}</template
              >
            </Column>
            <Column header="What"
              ><template #body="{ data }">{{
                rangeText(data)
              }}</template></Column
            >
            <Column header="Note"
              ><template #body="{ data }">{{
                data.contextNote || "-"
              }}</template></Column
            >
            <Column header="Until"
              ><template #body="{ data }">{{
                fmtDate(data.notAfter)
              }}</template></Column
            >
            <Column header="State">
              <template #body="{ data }"
                ><span class="pq-state" :data-state="data.state">{{
                  data.state
                }}</span></template
              >
            </Column>
            <Column header="">
              <template #body="{ data }">
                <Button
                  v-if="data.state === 'live'"
                  label="Revoke"
                  text
                  severity="danger"
                  @click="revokeShare(data)"
                />
              </template>
            </Column>
          </DataTable>
        </div>

        <template v-if="meta.status === 'active'">
          <h2>Revoke the item</h2>
          <div class="pq-band pq-row-between">
            <p class="pq-muted danger-text">
              Ends every license and share at once and blanks every open copy.
              Use it if the content leaked or shouldn't be out there any more.
              You can't undo it.
            </p>
            <Button
              label="Revoke item…"
              severity="danger"
              outlined
              @click="revokeItem"
            />
          </div>
        </template>

        <h2>Delete the item</h2>
        <div class="pq-band pq-row-between">
          <p class="pq-muted danger-text">
            Removes it from your list and everyone else's, blanks open copies,
            and deletes its encrypted files. A record that it existed stays in
            the audit log. You can't undo it.
          </p>
          <Button
            label="Delete item…"
            severity="danger"
            outlined
            @click="deleteItem"
          />
        </div>
      </template>
    </template>
  </main>
</template>

<style scoped>
.head {
  display: flex;
  gap: 1.5rem;
  align-items: flex-start;
}
.head-text {
  flex: 1;
  min-width: 0;
}
.head h1 {
  overflow-wrap: anywhere;
}
.top {
  margin-top: 0.75rem;
}
.title-field {
  max-width: 32rem;
  margin-bottom: 1.25rem;
}
h3.first {
  margin-top: 0;
}
.revoked-note {
  color: var(--pq-danger);
  font-weight: 600;
}
.save-bar {
  position: sticky;
  bottom: 0;
  margin-top: 1rem;
  padding: 0.75rem 1.5rem;
  background: var(--pq-paper);
  border: 1px solid var(--pq-line);
  border-radius: 6px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
  flex-wrap: wrap;
  z-index: 2;
}
.save-bar.dirty {
  border-color: var(--pq-brand);
  box-shadow: 0 -3px 0 var(--pq-brand) inset;
}
.save-bar p,
.problems {
  margin: 0;
}
.problems {
  padding-left: 1.25rem;
}
.flat {
  margin: 0;
}
.danger-text {
  max-width: 60ch;
  margin: 0;
}
@media (max-width: 640px) {
  .head {
    flex-direction: column;
    gap: 0.75rem;
  }
}
</style>
