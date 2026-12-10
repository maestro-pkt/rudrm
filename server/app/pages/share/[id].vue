<script setup lang="ts">
// Share with… (plan.md §8): pass on all or part of an item you can open,
// with a note. The server caps it to your own access (tier, range, time).
const route = useRoute();
const id = computed(() => String(route.params.id));
const toast = useToast();

const meta = ref<any>(null);
const loadError = ref("");
type DirUser = { email: string; displayName: string };
const people = ref<DirUser[]>([]);
const to = ref<DirUser | null>(null);
const tier = ref<Tier | null>(null);
const whole = ref(false);
const from = ref(1);
const until = ref(1);
const note = ref("");
const busy = ref(false);
const error = ref("");

onMounted(async () => {
  try {
    meta.value = await api(`/api/content/${id.value}`);
    people.value = await api<DirUser[]>("/api/users/directory");
    tier.value = tiers.value[0]?.tier ?? null;
    const r = meta.value.yourShareRange;
    if (r?.kind === "range") {
      from.value = r.startIndex + 1;
      until.value = r.endIndex + 1;
    } else {
      until.value = Math.min(meta.value.segments.length, 1);
    }
  } catch (e) {
    loadError.value = (e as Error).message;
  }
});

/** Tiers you hold where the rights allow some kind of sharing. */
const tiers = computed(() =>
  (meta.value?.policies ?? [])
    .filter((p: any) => meta.value.yourAllowedTiers.includes(p.tier) && (p.canShare || p.canShareWhole))
    .map((p: any) => ({ tier: p.tier as Tier, label: TIER_NAMES[p.tier as Tier], canShare: p.canShare, canShareWhole: p.canShareWhole })),
);
const rights = computed(() => tiers.value.find((t: any) => t.tier === tier.value));
const partWord = computed(() => ({ image: "tile", text: "paragraph" } as Record<string, string>)[meta.value?.contentType] ?? "part");
const count = computed(() => meta.value?.segments.length ?? 0);
const ownRange = computed(() => meta.value?.yourShareRange);
const minPart = computed(() => (ownRange.value?.kind === "range" ? ownRange.value.startIndex + 1 : 1));
const maxPart = computed(() => (ownRange.value?.kind === "range" ? ownRange.value.endIndex + 1 : count.value));

watch(rights, (r) => {
  if (r && !r.canShareWhole) whole.value = false;
  if (r && !r.canShare) whole.value = true;
});

const problems = computed(() => {
  const out: string[] = [];
  if (!to.value) out.push("Choose who to share with.");
  if (!tier.value) out.push("Choose a device kind.");
  if (!whole.value && !(from.value >= minPart.value && until.value <= maxPart.value && from.value <= until.value)) {
    out.push(`Pick ${partWord.value}s between ${minPart.value} and ${maxPart.value}, first before last.`);
  }
  return out;
});

async function share() {
  busy.value = true;
  error.value = "";
  try {
    await api("/api/share", {
      method: "POST",
      body: {
        contentId: id.value,
        sharedToEmail: to.value!.email,
        tier: tier.value,
        contextNote: note.value.trim() || undefined,
        range: whole.value ? { kind: "whole" } : { kind: "range", startIndex: from.value - 1, endIndex: until.value - 1 },
      },
    });
    toast.add({ severity: "success", summary: "Shared", detail: `${to.value!.displayName} will find it under "Shared with me".`, life: 5000 });
    await navigateTo(meta.value.isCreator ? `/content/${id.value}` : "/inbox");
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="pq-page narrow">
    <p v-if="loadError" class="pq-error">Couldn't open this item: {{ loadError }}</p>
    <p v-else-if="!meta" class="pq-muted">Loading…</p>
    <template v-else>
      <h1>Share "{{ meta.title }}"</h1>
      <p class="pq-lede">
        They get the same protections you have, never more: your devices, your part of it, and only
        until your own access ends. You can revoke the share later.
      </p>
      <p v-if="tiers.length === 0" class="pq-band pq-error">The rules on this item don't let you share it.</p>
      <div v-else class="pq-band">
        <div class="pq-field">
          <label id="to-label">Share with</label>
          <Select v-model="to" aria-labelledby="to-label" :options="people" option-label="displayName" filter
                  :filter-fields="['displayName', 'email']" placeholder="Choose a person">
            <template #option="{ option }">{{ option.displayName }} <span class="pq-muted">&nbsp;{{ option.email }}</span></template>
          </Select>
        </div>
        <div class="pq-field gap">
          <label id="tier-label">On</label>
          <SelectButton v-model="tier" :options="tiers" option-value="tier" option-label="label" :allow-empty="false" aria-labelledby="tier-label" />
        </div>
        <div class="pq-field gap">
          <label id="what-label">What</label>
          <SelectButton v-model="whole" aria-labelledby="what-label" :allow-empty="false" option-value="v" option-label="l"
                        :options="[{ v: false, l: `Some ${partWord}s`, disabled: !rights?.canShare }, { v: true, l: 'All of it', disabled: !rights?.canShareWhole }]"
                        option-disabled="disabled" />
          <div v-if="!whole" class="range">
            <label for="from">{{ partWord[0].toUpperCase() + partWord.slice(1) }}s</label>
            <InputNumber v-model="from" input-id="from" :min="minPart" :max="maxPart" show-buttons />
            <label for="until">to</label>
            <InputNumber v-model="until" input-id="until" :min="minPart" :max="maxPart" show-buttons />
            <span class="pq-muted">of {{ count }}</span>
          </div>
          <small>Open the item in the viewer to see which {{ partWord }} is which.</small>
        </div>
        <div class="pq-field gap">
          <label for="note">Note</label>
          <Textarea id="note" v-model="note" rows="3" auto-resize maxlength="500" placeholder="Why you're sharing it, shown next to it in their list" />
        </div>
        <ul v-if="problems.length" class="pq-muted problems"><li v-for="p in problems" :key="p">{{ p }}</li></ul>
        <p v-if="error" class="pq-error" role="alert">Not shared: {{ error }}</p>
        <div class="pq-actions">
          <Button label="Share" :disabled="problems.length > 0" :loading="busy" @click="share" />
          <NuxtLink :to="meta.isCreator ? `/content/${id}` : '/inbox'"><Button label="Cancel" severity="secondary" text /></NuxtLink>
        </div>
      </div>
    </template>
  </main>
</template>

<style scoped>
.narrow { max-width: 48rem; }
.gap { margin-top: 1.25rem; }
.range { display: flex; gap: 0.75rem; align-items: center; flex-wrap: wrap; margin-top: 0.5rem; }
.range label { font-weight: 400; }
.range :deep(input) { width: 5rem; }
.problems { padding-left: 1.25rem; }
</style>
