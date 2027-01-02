/**
 * @module composables/usePagedList
 * A list the server pages (?limit&offset, answers { rows, total }). Drives a
 * lazy PrimeVue DataTable: bind `rows`, `total`, `first`, `size`, and call
 * `onPage` from its @page event. `reload()` refetches the current page;
 * if it emptied from under us it steps back to the new last page.
 */
/** Rows per page (matches DEFAULT_PAGE_SIZE in server/utils/paging.ts). */
export const PAGE_SIZE = 25;

/**
 * A server-paged list binding for a lazy DataTable.
 * Called by: pages/content/index.vue and pages/inbox.vue (one per list).
 * @param path - list endpoint returning { rows, total } (no query string).
 * @returns reactive rows/total/first/error plus reload/onPage/size for the table.
 */
export function usePagedList<T>(path: string) {
  const rows = ref<T[] | null>(null);
  const total = ref(0);
  const first = ref(0);
  const error = ref("");

  /**
   * Fetch the current page. A failure keeps the old rows and sets `error`.
   * Called by: onPage(), and the pages: on mount, on Refresh, and after a change.
   */
  async function reload() {
    try {
      let page = await api<{ rows: T[]; total: number }>(
        `${path}?limit=${PAGE_SIZE}&offset=${first.value}`,
      );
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
  /**
   * Go to another page.
   * Called by: PrimeVue DataTable, on its @page event.
   * @param e - the event; `first` is the index of the page's first row
   */
  function onPage(e: { first: number }) {
    first.value = e.first;
    return reload();
  }
  return { rows, total, first, error, reload, onPage, size: PAGE_SIZE };
}
