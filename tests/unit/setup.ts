// Shared mocks for server unit tests. Server utils import ../db (a live
// Postgres pool) and ./metrics (prom-client on globalThis) at module load;
// importing a util under test must not open a pool or read PKI files.
// vi.mock hoisting means each test file calls mockServerDeps() before
// dynamically importing the util it exercises.
import { vi } from "vitest";

export function mockServerDeps() {
  vi.mock("../../server/server/db/index.ts", () => ({
    db: {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [], orderBy: () => ({ limit: async () => [] }) }) }) }),
      transaction: async (fn: (t: unknown) => unknown) => fn({}),
      execute: async () => [],
      insert: () => ({ values: async () => {} }),
    },
  }));
  vi.mock("../../server/server/utils/metrics.ts", () => ({
    metrics: () => ({ auditEvents: { inc: () => {} } }),
    timed: (_op: string, fn: () => unknown) => fn(),
  }));
}
