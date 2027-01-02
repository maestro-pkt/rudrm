/**
 * @module tests/unit/setup
 * Shared mocks for server unit tests. Server utils import ../db (a live
 * Postgres pool) and ./metrics (prom-client on globalThis) at module load;
 * importing a util under test must not open a pool or read PKI files.
 * Not used at present: each test file declares the mocks it needs itself,
 * because vi.mock is hoisted within the file that contains it.
 */
import { vi } from "vitest";

/**
 * Mocks the database (every query finds nothing) and the metrics.
 * Not called at present.
 */
export function mockServerDeps() {
  vi.mock("../../server/server/db/index.ts", () => ({
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [],
            orderBy: () => ({ limit: async () => [] }),
          }),
        }),
      }),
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
