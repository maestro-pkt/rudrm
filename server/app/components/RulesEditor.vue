<script setup lang="ts">
/**
 * @module components/RulesEditor
 * RulesEditor: the policy form for one item — viewable window, lease TTL,
 * offline grace, allowed tiers, and the per-tier rights matrix. Bound two-way
 * (`v-model`) to a `RulesForm` owned by the create page (`pages/content/new.vue`)
 * or the item page (`pages/content/[id].vue`); this component owns no
 * persistence.
 *
 * Data flow: purely local edits; no `/api` calls and no certificate handling.
 * The parent validates (`rulesProblems`) and submits (`rulesBody`).
 * Lifecycle/hydration: the two `DatePicker`s are wrapped in `<ClientOnly>`
 * because SSR renders in the container's UTC timezone while the browser uses
 * the viewer's local timezone — rendering them server-side caused hydration
 * mismatches (see the template comments). All other fields are timezone-free
 * and render identically on both sides.
 */
// Window, key lifetime, device kinds and per-kind rights for one item.
const rules = defineModel<RulesForm>({ required: true });
defineProps<{ contentType?: "text" | "image" | "document" }>();

/**
 * Add or remove a tier in `rules.allowedTiers`, re-ordered to `TIER_ORDER` so
 * the stored list (and everything derived from it) has a stable order.
 * Called by: Vue, on a device checkbox changing.
 * @param t tier being toggled
 * @param on true to allow the tier, false to remove it
 */
function toggleTier(t: Tier, on: boolean) {
  const set = new Set(rules.value.allowedTiers);
  if (on) set.add(t);
  else set.delete(t);
  rules.value.allowedTiers = TIER_ORDER.filter((x) => set.has(x));
}

const allRights = (t: Tier) =>
  RIGHT_LABELS.every(([k]) => rules.value.rights[t][k]);
/** Tick every right for one device, or untick them all if they are already ticked. */
function setAll(t: Tier) {
  const on = !allRights(t);
  for (const [k] of RIGHT_LABELS) rules.value.rights[t][k] = on;
}
</script>

<template>
  <div class="rules">
    <div class="pq-grid">
      <div class="pq-field">
        <label for="nb">Viewable from</label>
        <!-- Browser only: the server renders in its own time zone (UTC in the container), which made hydration mismatch. -->
        <ClientOnly
          ><DatePicker
            v-model="rules.notBefore"
            input-id="nb"
            show-time
            hour-format="24"
            show-icon
        /></ClientOnly>
      </div>
      <div class="pq-field">
        <label for="na">Viewable until</label>
        <!-- Browser only: the server renders in its own time zone (UTC in the container), which made hydration mismatch. -->
        <ClientOnly
          ><DatePicker
            v-model="rules.notAfter"
            input-id="na"
            show-time
            hour-format="24"
            show-icon
        /></ClientOnly>
      </div>
      <div class="pq-field">
        <label for="ttl">Key lifetime</label>
        <InputNumber
          v-model="rules.leaseTtlMinutes"
          input-id="ttl"
          :min="1"
          :max="60"
          suffix=" min"
          show-buttons
        />
        <small
          >How long a viewer's keys last before they must be renewed. Revocation
          also takes effect at once.</small
        >
      </div>
      <div class="pq-field">
        <label for="grace">Offline grace</label>
        <InputNumber
          v-model="rules.offlineGraceMinutes"
          input-id="grace"
          :min="0"
          :max="10080"
          suffix=" min"
        />
        <small>Reserved for offline Office use; not enforced yet.</small>
      </div>
    </div>

    <h3>Devices it can be opened on</h3>
    <div class="tiers">
      <div v-for="t in TIER_ORDER" :key="t" class="tier">
        <Checkbox
          :input-id="`tier-${t}`"
          binary
          :model-value="rules.allowedTiers.includes(t)"
          @update:model-value="(v: boolean) => toggleTier(t, v)"
        />
        <label :for="`tier-${t}`">
          <strong>{{ TIER_NAMES[t] }}</strong>
          <span class="pq-muted">{{ TIER_HELP[t] }}</span>
        </label>
      </div>
    </div>

    <h3>What people can do, by device</h3>
    <div class="rights-wrap">
      <table class="rights">
        <thead>
          <tr>
            <th scope="col">Action</th>
            <th v-for="t in rules.allowedTiers" :key="t" scope="col">
              <span>{{ TIER_NAMES[t] }}</span>
              <Button
                :label="allRights(t) ? 'Clear all' : 'Select all'"
                size="small"
                text
                :aria-label="`${allRights(t) ? 'Clear all' : 'Select all'}, ${TIER_NAMES[t]}`"
                @click="setAll(t)"
              />
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="[k, label] in RIGHT_LABELS" :key="k">
            <th scope="row">{{ label }}</th>
            <td v-for="t in rules.allowedTiers" :key="t">
              <Checkbox
                v-model="rules.rights[t][k]"
                binary
                :aria-label="`${label}, ${TIER_NAMES[t]}`"
              />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p
      v-if="contentType === 'image' || contentType === 'document'"
      class="pq-muted note"
    >
      Copying into Word or PowerPoint takes the text, its formatting and the
      pictures (at most 10 pictures and 25 MB), each picture with the clipper's
      visible watermark.
    </p>
  </div>
</template>

<style scoped>
.tiers {
  display: grid;
  gap: 0.75rem;
}
.tier {
  display: flex;
  gap: 0.75rem;
  align-items: flex-start;
}
.tier label {
  display: flex;
  flex-direction: column;
  cursor: pointer;
}
.rights-wrap {
  overflow-x: auto;
}
.rights {
  border-collapse: collapse;
}
.rights thead th span {
  display: block;
}
.rights th,
.rights td {
  padding: 0.5rem 0.75rem;
  text-align: center;
  border-bottom: 1px solid var(--pq-line);
}
.rights thead th {
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--pq-steel);
}
.rights tbody th {
  text-align: left;
  font-weight: 600;
}
.note {
  font-size: 0.9rem;
}
</style>
