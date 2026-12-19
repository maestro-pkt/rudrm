// A list the server pages (?limit&offset, answers { rows, total }). Drives a
// lazy PrimeVue DataTable: bind `rows`, `total`, `first`, `size`, and call
// `onPage` from its @page event. `reload()` refetches the current page.
export const PAGE_SIZE = 25;

export function usePagedList<T>(path: string) {
  const rows = ref<T[] | null>(null);
  const total = ref(0);
  const first = ref(0);
  const error = ref("");

  async function reload() {
    try {
      let page = await api<{ rows: T[]; total: number }>(`${path}?limit=${PAGE_SIZE}&offset=${first.value}`);
      // The last page emptied (items removed elsewhere): step back to the new last one.
      if (page.rows.length === 0 && page.total > 0 && first.value > 0) {
        first.value = Math.floor((page.total - 1) / PAGE_SIZE) * PAGE_SIZE;
        page = await api(`${path}?limit=${PAGE_SIZE}&offset=${first.value}`);
      }
      rows.value = page.rows;
      total.value = page.total;
      error.value = "";
    } catch (e) {
      error.value = (e as Error).message;
    }
  }
  function onPage(e: { first: number }) {
    first.value = e.first;
    return reload();
  }
  return { rows, total, first, error, reload, onPage, size: PAGE_SIZE };
}
