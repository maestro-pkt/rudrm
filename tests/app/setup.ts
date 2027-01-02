/**
 * @module tests/app/setup
 * What Nuxt would import into the app's files by itself: Vue's functions, the app's composables and
 * form helpers, and stand-ins for the router, toasts and confirm dialogs that a test can inspect.
 */
import { config } from "@vue/test-utils";
import * as vue from "vue";
import { afterEach, beforeEach, vi } from "vitest";
import * as session from "../../server/app/composables/useSession";
import * as draft from "../../server/app/composables/useDraft";
import * as events from "../../server/app/composables/useDrmEvents";
import * as paged from "../../server/app/composables/usePagedList";
import * as policy from "../../server/app/utils/policy-form";

/** What the page under test did with the app around it. Reset before each test. */
export const app = {
  route: vue.reactive({
    query: {} as Record<string, string>,
    params: {} as Record<string, string>,
    path: "/",
  }),
  pushed: [] as Record<string, string>[],
  navigated: [] as string[],
  toasts: [] as { severity: string; summary: string; detail?: string }[],
  confirms: [] as any[],
};
// Templates name the same things, and don't see globals.
config.global.mocks = { ...policy, fmtDate: session.fmtDate };
const state = new Map<string, vue.Ref>();

const nuxt = {
  useState: <T>(key: string, init: () => T) => {
    if (!state.has(key)) state.set(key, vue.ref(init()));
    return state.get(key) as vue.Ref<T>;
  },
  useRoute: () => app.route,
  useRouter: () => ({
    push: (to: { query: Record<string, string> }) => {
      app.pushed.push(to.query);
      app.route.query = to.query;
    },
    replace: (to: { query: Record<string, string> }) => {
      app.route.query = to.query;
    },
  }),
  navigateTo: (to: string) => app.navigated.push(to),
  useToast: () => ({
    add: (t: (typeof app.toasts)[number]) => app.toasts.push(t),
  }),
  useConfirm: () => ({ require: (c: unknown) => app.confirms.push(c) }),
  useHead: () => {},
  definePageMeta: () => {},
};

beforeEach(() => {
  state.clear();
  app.route.query = {};
  app.route.params = {};
  for (const list of [app.pushed, app.navigated, app.toasts, app.confirms])
    list.length = 0;
  for (const source of [vue, nuxt, session, events, draft, paged, policy]) {
    for (const [name, value] of Object.entries(source))
      vi.stubGlobal(name, value);
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A fetch that answers from a table of "METHOD /path" (the query left off), and records calls. */
export function fakeServer(
  routes: Record<string, unknown | ((body: any) => unknown)>,
) {
  const calls: { method: string; url: string; body: any }[] = [];
  vi.stubGlobal(
    "fetch",
    async (url: string, init: { method?: string; body?: string } = {}) => {
      const method = init.method ?? "GET";
      const body = init.body ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });
      const key = `${method} ${url.split("?")[0]}`;
      if (!(key in routes))
        return new Response(
          JSON.stringify({ statusMessage: `no route ${key}` }),
          { status: 404 },
        );
      const route = routes[key];
      const answer =
        typeof route === "function"
          ? await (route as (b: any) => unknown)(body)
          : route;
      return answer instanceof Response
        ? answer
        : new Response(JSON.stringify(answer), { status: 200 });
    },
  );
  return calls;
}
