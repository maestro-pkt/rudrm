/**
 * @module tests/unit/annotation-events.test
 * server/utils/annotations.ts, the leak tracer's match job (leak-trace.ts) and event delivery
 * (events.ts) against a real schema (unit/pg.ts). The KMS and object store are stubbed. Integration
 * coverage: tests/api/p19-annotations.test.ts, p22-leak-trace.test.ts.
 */
import { EventEmitter } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { eq } from "../../server/node_modules/drizzle-orm/index.js";
import {
  db,
  inHours,
  makeContent,
  makeLicense,
  makeUser,
  schema,
} from "./pg.ts";

const objects = new Map<string, Buffer>();
vi.mock("../../server/server/db/index.ts", async () => ({
  db: (await import("./pg.ts")).db,
}));
/** The stub KMS "wraps" a key by writing it in base64. */
vi.mock("../../server/server/utils/kms.ts", () => ({
  unwrapKey: async (wrapped: string) => Buffer.from(wrapped, "base64"),
  wrapKey: async (key: Buffer) => key.toString("base64"),
}));
vi.mock("../../server/server/utils/s3.ts", () => ({
  getObject: async (key: string) => objects.get(key)!,
}));

const annotations = await import("../../server/server/utils/annotations.ts");
const { matchJob, TRACE_LIMITS } =
  await import("../../server/server/utils/leak-trace.ts");
const events = await import("../../server/server/utils/events.ts");
const { aesGcmDecrypt, aesGcmEncrypt } =
  await import("../../server/server/utils/aes-gcm.ts");
const { ANNOTATION_LIMITS } =
  await import("../../server/shared/annotations.ts");

const refused = (statusCode: number, statusMessage: RegExp) =>
  expect.objectContaining({
    statusCode,
    statusMessage: expect.stringMatching(statusMessage),
  });
const note = (segment: string) => ({
  k: "note" as const,
  side: "l" as const,
  color: "amber" as const,
  text: "secret note",
  at: { s: segment, o: 0 },
  dy: 0,
});

/** Whether `data` is accepted by the shared format; the tests below rely on it. */
const { annotationProblem } =
  await import("../../server/shared/annotations.ts");

describe("parseChanges", () => {
  const seg = randomUUID();
  const put = (data: unknown = note(seg), id: string = randomUUID()) => ({
    put: [{ id, data }],
  });

  it("takes changes about leased segments, with lower-case ids", () => {
    expect(annotationProblem(note(seg))).toBeFalsy();
    const id = randomUUID();
    expect(
      annotations.parseChanges(put(note(seg), id.toUpperCase()), [seg]).put[0]!
        .id,
    ).toBe(id);
    expect(annotations.parseChanges(undefined, [seg])).toEqual({
      put: [],
      remove: [],
    });
  });

  it.each([
    ["no arrays", { put: 1 }, /arrays/],
    [
      "too many at once",
      { put: Array.from({ length: ANNOTATION_LIMITS.batch + 1 }) },
      /at most/,
    ],
    ["no UUID", { remove: [{ id: "x", rev: 1 }] }, /UUID/],
    [
      "the same id twice",
      (() => {
        const id = randomUUID();
        return {
          remove: [
            { id, rev: 1 },
            { id, rev: 1 },
          ],
        };
      })(),
      /twice/,
    ],
    [
      "a segment outside the lease",
      put(note(randomUUID())),
      /outside this lease/,
    ],
    [
      "a deletion without a revision",
      { remove: [{ id: randomUUID() }] },
      /revision/,
    ],
    ["an unknown kind", put({ k: "x" }), /./],
  ])("refuses %s", (_what, body, message) => {
    expect(() => annotations.parseChanges(body, [seg])).toThrow(
      refused(400, message),
    );
  });
});

describe("annotation layers", () => {
  async function setup(rights = {}) {
    const user = await makeUser();
    const item = await makeContent(user.id, {}, rights);
    const seg = randomUUID();
    const save = (
      changes: Partial<Parameters<typeof annotations.saveChanges>[3]>,
    ) =>
      annotations.saveChanges(item.id, user.id, "D", {
        put: [],
        remove: [],
        ...changes,
      });
    const open = async (segments = [seg]) => {
      const layer = (await annotations.findLayer(item.id, user.id))!;
      const dek = Buffer.from(layer.wrappedDek, "base64");
      return JSON.parse(
        aesGcmDecrypt(
          dek,
          await annotations.readLayer(layer, segments),
        ).toString(),
      ) as { id: string; rev: number }[];
    };
    return { user, item, seg, save, open };
  }

  it("is made by the first save, stored encrypted, and revised in place", async () => {
    const { user, item, seg, save, open } = await setup();
    expect(await save({ remove: [{ id: randomUUID(), rev: 1 }] })).toEqual({
      layerId: null,
      revs: {},
      keptUntil: null,
    });
    const id = randomUUID();
    expect((await save({ put: [{ id, data: note(seg) }] })).revs).toEqual({
      [id]: 1,
    });
    expect((await save({ put: [{ id, data: note(seg) }] })).revs).toEqual({
      [id]: 2,
    });
    const [row] = await db
      .select()
      .from(schema.annotations)
      .where(eq(schema.annotations.id, id));
    expect(Buffer.from(row!.ciphertext, "base64").toString()).not.toContain(
      "secret note",
    );
    expect(await open()).toMatchObject([{ id, rev: 2 }]);
    // What the lease doesn't cover isn't sent.
    expect(await open([randomUUID()])).toEqual([]);
    // A deletion of an older revision leaves the newer one.
    await save({ remove: [{ id, rev: 1 }] });
    expect(await open()).toHaveLength(1);
    await save({ remove: [{ id, rev: 2 }] });
    expect(await open()).toEqual([]);
    expect(await annotations.deleteLayer(item.id, user.id)).toBe(true);
    expect(await annotations.deleteLayer(item.id, user.id)).toBe(false);
  });

  it("refuses when annotating is off or the item is deleted", async () => {
    const off = await setup({ canAnnotate: false });
    await expect(
      off.save({ put: [{ id: randomUUID(), data: note(off.seg) }] }),
    ).rejects.toEqual(refused(403, /isn't allowed/));
    const gone = await setup();
    await db
      .update(schema.content)
      .set({ deletedAt: new Date() })
      .where(eq(schema.content.id, gone.item.id));
    await expect(
      gone.save({ put: [{ id: randomUUID(), data: note(gone.seg) }] }),
    ).rejects.toEqual(refused(404, /not found/));
  });

  it("keeps a layer for the retention time from its last view, then purges it", async () => {
    expect(annotations.retentionDays("7")).toBe(7);
    for (const bad of ["", "0", "-1", "x"])
      expect(annotations.retentionDays(bad)).toBe(90);
    const { user, item, seg, save } = await setup();
    await save({ put: [{ id: randomUUID(), data: note(seg) }] });
    const layer = (await annotations.findLayer(item.id, user.id))!;
    expect(await annotations.layersKeptUntil(user.id, [item.id])).toEqual(
      new Map([[item.id, annotations.keptUntil(layer.lastAccessedAt)]]),
    );
    expect(await annotations.layersKeptUntil(user.id, [])).toEqual(new Map());
    await db
      .update(schema.annotationLayers)
      .set({ lastAccessedAt: inHours(-24 * 91) })
      .where(eq(schema.annotationLayers.id, layer.id));
    expect(await annotations.findLayer(item.id, user.id)).toBeUndefined();
    expect(await annotations.purgeExpiredLayers()).toBe(1);
    await save({ put: [{ id: randomUUID(), data: note(seg) }] });
    expect(
      await db.transaction((tx) => annotations.deleteItemLayers(item.id, tx)),
    ).toBe(1);
  });
});

describe("the leak tracer's match job", () => {
  it("names everyone who opened the item and gathers its words and pictures", async () => {
    const [creator, reader, never] = await Promise.all([
      makeUser(),
      makeUser(),
      makeUser(),
    ]);
    const item = await makeContent(creator.id);
    await makeLicense(item.id, reader.id);
    await makeLicense(item.id, reader.id);
    const dek = randomBytes(32);
    const seg = (
      segmentIndex: number,
      kind: "text_paragraph" | "rich_text" | "page_text" | "image_tile",
      plain: string,
      extra = {},
    ) => {
      objects.set(
        `${item.id}-${segmentIndex}`,
        aesGcmEncrypt(dek, Buffer.from(plain)),
      );
      return {
        contentId: item.id,
        segmentIndex,
        kind,
        objectKey: `${item.id}-${segmentIndex}`,
        wrappedDek: dek.toString("base64"),
        sizeBytes: 1,
        ...extra,
      };
    };
    const tile = (i: number, blockIndex: number, left: number) =>
      seg(i, "image_tile", "PNG!", {
        blockIndex,
        tileLeft: left,
        tileTop: 0,
        tileWidth: 512,
        tileHeight: 100,
      });
    await db.insert(schema.segments).values([
      seg(0, "text_paragraph", "plain words"),
      seg(
        1,
        "rich_text",
        JSON.stringify({
          b: "p",
          t: "rich words",
          m: [],
          n: [[0, "a footnote"]],
        }),
      ),
      seg(2, "page_text", JSON.stringify({ header: "head", footer: "" })),
      tile(3, 3, 0),
      tile(4, 3, 512),
    ]);
    const { job, parts, left } = await matchJob(item.id);
    expect(job.candidates.map((c) => c.id)).toEqual([reader.id]);
    expect(job.candidates.map((c) => c.id)).not.toContain(never.id);
    expect(job.words.map((w) => w.text)).toEqual([
      "plain",
      "words",
      "rich",
      "words",
      "a",
      "footnote",
      "head",
    ]);
    expect(job.pictures).toEqual([
      {
        block: 3,
        width: 1024,
        height: 100,
        tiles: [
          { left: 0, top: 0, bytes: 4 },
          { left: 512, top: 0, bytes: 4 },
        ],
      },
    ]);
    expect(parts).toHaveLength(2);
    expect(left).toBe(0);

    // Over the limit a picture is left out whole.
    const limit = TRACE_LIMITS.originalBytes;
    try {
      (TRACE_LIMITS as { originalBytes: number }).originalBytes = 3;
      expect(await matchJob(item.id)).toMatchObject({
        left: 1,
        parts: [],
        job: { pictures: [] },
      });
    } finally {
      (TRACE_LIMITS as { originalBytes: number }).originalBytes = limit;
    }
  });
});

describe("events", () => {
  it("caps a person's open streams", () => {
    const user = randomUUID();
    const stops = Array.from({ length: events.SSE_MAX_PER_USER }, () =>
      events.subscribe(user, () => {})!,
    );
    expect(events.subscribe(user, () => {})).toBeNull();
    stops.forEach((stop) => stop());
    expect(events.connectionCount(user)).toBe(0);
  });

  it("delivers through a row and NOTIFY, sealing draft text on the way", async () => {
    const connection = Object.assign(new EventEmitter(), {
      query: vi.fn(async () => {}),
      release: vi.fn(),
    });
    const connect = vi.fn(async () => connection);
    Object.assign(db.$client, { connect });
    await events.listen();
    await events.listen();
    expect(connect).toHaveBeenCalledOnce();
    expect(connection.query).toHaveBeenCalledWith("LISTEN drm_events");

    const user = randomUUID();
    const got: unknown[] = [];
    const stop = events.subscribe(user, (e) => got.push(e))!;
    const wrappedDek = randomBytes(32).toString("base64");
    /** Publishes, then plays the NOTIFY that the row's id would arrive in; returns the stored row. */
    async function through(event: Parameters<typeof events.publish>[1]) {
      await db.delete(schema.drmEvents);
      events.publish(user, event);
      const row = await vi.waitFor(async () => {
        const [made] = await db.select().from(schema.drmEvents);
        expect(made).toBeDefined();
        return made!;
      });
      const before = got.length;
      connection.emit("notification", { payload: row.id });
      await vi.waitFor(() => expect(got.length).toBe(before + 1));
      return JSON.stringify(row.notice);
    }
    await through({ type: "revoke", licenseId: "l", contentId: "c" });
    const stored = await through({
      type: "draft",
      draftId: "d",
      update: "SECRET",
      wrappedDek,
    } as never);
    expect(stored).not.toContain("SECRET");
    expect(got[1]).toMatchObject({ update: "SECRET" });
    await through({
      type: "draft",
      draftId: "d",
      update: "x".repeat(300_000),
      wrappedDek,
    } as never);
    expect(got[2]).toEqual({ type: "draft", draftId: "d", reload: true });
    stop();

    // A lost connection is opened again.
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    connection.emit("error", new Error("gone"));
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2), {
      timeout: 3000,
    });
    expect(connection.release).toHaveBeenCalledWith(true);
    log.mockRestore();
  });
});
