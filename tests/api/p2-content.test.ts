/**
 * @module tests/api/p2-content.test
 * site/verify/test-plan.md phase 2 - content pipeline. P2-10 (RustFS web console)
 * stays manual; P2-09 checks the same thing through the S3 API.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  CONTAINERS,
  FIXTURES,
  fixture,
  http,
  makePng,
  emails,
} from "../lib/drm.mjs";
import {
  createContent,
  dockerAvailable,
  expectStatus,
  getJson,
  s3RootEnv,
} from "./util";

/** The text item the first tests look at. */
let content: Awaited<ReturnType<typeof createContent>>;

beforeAll(async () => {
  content = await createContent("alice", "text-basic.json");
  // image-basic.json embeds this picture, so it must exist before a test reads that fixture.
  const png = join(FIXTURES, "test-image.png");
  if (!existsSync(png)) writeFileSync(png, makePng(1200, 800));
});

describe("P2 text content", () => {
  it("P2-01 creates an active item with 4 text_paragraph segments", () => {
    expect(content.status).toBe("active");
    expect(content.segments.map((s) => s.kind)).toEqual(
      Array(4).fill("text_paragraph"),
    );
  });

  it("P2-02 a device cert can't create content", async () => {
    expectStatus(
      await http(
        "device-01",
        "POST",
        "/api/content",
        fixture("text-basic.json"),
      ),
      401,
      "a user client certificate is required to create content",
    );
  });

  it("P2-03 recipient tiers must be a subset of the item's", async () => {
    expectStatus(
      await http(
        "alice",
        "POST",
        "/api/content",
        fixture("bad-recipient-tier.json"),
      ),
      400,
      `recipient ${emails.bob()}: tier E is not in the item's allowedTiers`,
    );
  });

  it("P2-04 window must be ordered", async () => {
    expectStatus(
      await http("alice", "POST", "/api/content", fixture("bad-window.json")),
      400,
      "notAfter must be after notBefore",
    );
  });

  it("P2-05 TTL bounds", async () => {
    expectStatus(
      await http("alice", "POST", "/api/content", fixture("bad-ttl.json")),
      400,
      "leaseTtlDefaultSeconds must be between 60 and 3600",
    );
  });

  it("P2-09 a recipient's lease TTL override outside 60-3600 is a 400, not a 500", async () => {
    for (const leaseTtlOverrideSeconds of [59, 3601]) {
      const body = fixture("text-basic.json");
      body.recipients = [
        { email: emails.bob(), allowedTiers: ["D"], leaseTtlOverrideSeconds },
      ];
      expectStatus(
        await http("alice", "POST", "/api/content", body),
        400,
        "leaseTtlOverrideSeconds must be between 60 and 3600",
      );
    }
  });

  it("P2-06 the creator sees recipients", async () => {
    const meta = await getJson("alice", `/api/content/${content.id}`);
    expect(meta.accessVia).toBe("creator");
    expect(meta.recipients).toHaveLength(1);
  });

  it("P2-07 an addressed recipient sees their own tiers, not the recipient list", async () => {
    const meta = await getJson("bob", `/api/content/${content.id}`);
    expect(meta.accessVia).toBe("recipient");
    expect(meta.yourAllowedTiers).toEqual(["D"]);
    expect(meta.recipients).toBeUndefined();
  });

  it("P2-08 an unaddressed user gets 403", async () => {
    expectStatus(
      await http("carol", "GET", `/api/content/${content.id}`),
      403,
      "not addressed on this content",
    );
  });

  it.skipIf(!dockerAvailable())(
    "P2-09 segments are ciphertext at rest in RustFS",
    () => {
      const blob = execFileSync(
        "docker",
        [
          "run",
          "--rm",
          "--network",
          CONTAINERS.network("store"),
          ...s3RootEnv(),
          "amazon/aws-cli",
          "--endpoint-url",
          "https://rustfs:9000",
          "s3",
          "cp",
          `s3://drm-content/content/${content.id}/segments/0`,
          "-",
        ],
        { env: { ...process.env, MSYS_NO_PATHCONV: "1" }, maxBuffer: 1 << 20 },
      );
      expect(blob.length).toBeGreaterThan(28); // iv + tag + ciphertext
      expect(blob.includes(Buffer.from("Paragraph one"))).toBe(false);
    },
    120_000,
  );
});

describe("P2 image content", () => {
  it("P2-11/P2-12 a 1200x800 image becomes 6 tiles on a 512px grid", async () => {
    const image = await createContent("alice", "image-basic.json");
    expect(image.segments.map((s) => s.kind)).toEqual(
      Array(6).fill("image_tile"),
    );
    const meta = await getJson("bob", `/api/content/${image.id}`);
    const tiles = meta.segments
      .map(
        (s: any) => `${s.tileLeft},${s.tileTop} ${s.tileWidth}x${s.tileHeight}`,
      )
      .sort();
    expect(tiles).toEqual([
      "0,0 512x512",
      "0,512 512x288",
      "1024,0 176x512",
      "1024,512 176x288",
      "512,0 512x512",
      "512,512 512x288",
    ]);
  });
});

describe("P2 metadata", () => {
  /**
   * The text fixture with this `metadata`.
   * Called by: P2-20 and P2-22.
   */
  const body = (metadata: unknown) => ({
    ...fixture("text-basic.json"),
    metadata,
  });

  it("P2-20 tag:value metadata is trimmed, stored and returned to a recipient", async () => {
    const r = await http(
      "alice",
      "POST",
      "/api/content",
      body([{ tag: " Author ", value: "A. Lice " }]),
    );
    expectStatus(r, 200);
    const meta = await getJson("bob", `/api/content/${r.data.id}`);
    expect(meta.metadata).toEqual([{ tag: "Author", value: "A. Lice" }]);
  });

  it("P2-21 an item without metadata returns an empty list", async () => {
    expect(
      (await getJson("alice", `/api/content/${content.id}`)).metadata,
    ).toEqual([]);
  });

  it("P2-22 a blank tag, a non-list and an oversize value are refused", async () => {
    expectStatus(
      await http(
        "alice",
        "POST",
        "/api/content",
        body([{ tag: " ", value: "x" }]),
      ),
      400,
    );
    expectStatus(
      await http("alice", "POST", "/api/content", body({ tag: "a" })),
      400,
    );
    expectStatus(
      await http(
        "alice",
        "POST",
        "/api/content",
        body([{ tag: "a", value: "x".repeat(1001) }]),
      ),
      400,
    );
  });
});

describe("P2 failed creation", () => {
  it.skipIf(!dockerAvailable())(
    "P2-23 a creation the database refuses leaves no blobs behind (T-31)",
    async () => {
      // Read from RustFS's disk, and only inside folders that appear during the test: listing or
      // counting a well-used test bucket takes minutes.
      const rustfs = (script: string) =>
        execFileSync(
          "docker",
          [
            "exec",
            CONTAINERS.rustfs,
            "sh",
            "-c",
            `cd /data/drm-content/content && ${script}`,
          ],
          { encoding: "utf8" },
        )
          .split("\n")
          .filter(Boolean);
      const folders = () => rustfs("ls");
      const blobs = (names: string[]) =>
        names.length
          ? rustfs(`find ${names.join(" ")} -name xl.meta`).length
          : 0;
      const added = (since: string[]) =>
        folders().filter((f) => !since.includes(f));
      const body = fixture("text-basic.json", { title: "refused" });

      const start = folders();
      expectStatus(await http("alice", "POST", "/api/content", body), 200);
      expect(blobs(added(start))).toBe(4); // the control: stored blobs are seen
      const before = folders();
      // The same tier twice breaks the policies' unique index, after the segments are uploaded.
      const res = await http("alice", "POST", "/api/content", {
        ...body,
        policies: [{ tier: "D" }, { tier: "D" }],
      });
      expectStatus(res, 500);
      expect(blobs(added(before))).toBe(0);
    },
    120_000,
  );
});
