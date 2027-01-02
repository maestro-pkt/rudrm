/**
 * @module composables/useDraft
 * The co-written draft behind pages/content/new.vue when its address has `?draft=<id>`: loads it,
 * keeps the title and page setup shared with the others (the text is shared by the editor itself),
 * and leaves when the draft is gone.
 */
import type { Ref } from "vue";
import type { PageInput } from "../../shared/page";
import { refreshDraftInvites } from "~/composables/useDrmEvents";
import { openDraft, type DraftSession } from "~/utils/draft-sync";

export function useDraft(
  title: Ref<string>,
  html: Ref<string>,
  page: Ref<PageInput | null>,
) {
  const route = useRoute();
  const router = useRouter();
  const toast = useToast();
  const draft = shallowRef<DraftSession | null>(null);
  /** What a draft just started is to be filled with. */
  const seed = ref("");
  const loading = ref(false);
  const draftError = ref("");
  /** Bumped when members change, since `info()` is not reactive. */
  const revision = ref(0);
  const blank = JSON.stringify(page.value);

  const draftId = computed(() =>
    typeof route.query.draft === "string" ? route.query.draft : "",
  );
  const mayProtect = computed(
    () => !draftId.value || !!draft.value?.info().isOwner,
  );

  /** Leaves the draft (it stays on the server). */
  function forget() {
    draft.value?.close();
    draft.value = null;
  }
  function gone() {
    if (draft.value?.info().isOwner) return; // the owner is the one who removes it, and knows
    forget();
    toast.add({
      severity: "info",
      summary: "The draft is closed",
      detail: "Its owner protected or deleted it, or removed you.",
      life: 8000,
    });
    void navigateTo("/content");
  }

  async function open(id: string) {
    loading.value = true;
    try {
      const session = await openDraft(id, gone, (m) => (draftError.value = m));
      // The address moved on while this loaded: a slower draft must not take the editor over.
      if (id !== draftId.value) return session.close();
      const meta = session.doc.getMap<unknown>("meta");
      const read = () => {
        if (meta.has("title")) title.value = meta.get("title") as string;
        if (meta.has("page"))
          page.value = JSON.parse(meta.get("page") as string);
      };
      if (meta.size === 0) {
        // new: what is on the page becomes the draft
        if (!title.value) title.value = session.info().title;
        meta.set("title", title.value);
        meta.set("page", JSON.stringify(page.value));
      } else {
        read();
      }
      meta.observe(read);
      draft.value = session;
      void refreshDraftInvites(); // opening it took it off the badge
    } catch (e) {
      draftError.value = (e as Error).message;
    } finally {
      loading.value = false;
    }
  }

  watch(title, (value) => {
    const meta = draft.value?.doc.getMap<unknown>("meta");
    if (!meta || meta.get("title") === value) return;
    meta.set("title", value);
    void draft.value!.rename(value);
  });
  watch(
    page,
    (value) => {
      const meta = draft.value?.doc.getMap<unknown>("meta");
      const next = JSON.stringify(value);
      if (meta && meta.get("page") !== next) meta.set("page", next);
    },
    { deep: true },
  );

  let starting = false;
  /** Turns what is on the page into a draft others can be invited to. */
  async function startDraft() {
    if (starting) return; // a double click would make two drafts
    starting = true;
    try {
      const { id } = await api<{ id: string }>("/api/drafts", {
        method: "POST",
        body: { title: title.value },
      });
      seed.value = html.value;
      await router.replace({ query: { ...route.query, draft: id } });
    } catch (e) {
      draftError.value = (e as Error).message;
    } finally {
      starting = false;
    }
  }

  onMounted(() => {
    watch(
      draftId,
      (id, was) => {
        if (id === draft.value?.id) return;
        forget();
        draftError.value = "";
        if (was) {
          // from a draft to an empty page
          title.value = html.value = seed.value = "";
          page.value = JSON.parse(blank);
        }
        if (id) void open(id);
      },
      { immediate: true },
    );
  });
  onBeforeUnmount(forget);

  return {
    draft,
    draftId,
    seed,
    loading,
    mayProtect,
    draftError,
    revision,
    startDraft,
    forget,
  };
}
