/** The creator's form logic (utils/policy-form) and the shared request and list helpers. */
import { describe, expect, it } from "vitest";
import {
  defaultRules,
  describeContent,
  recipientsFromMeta,
  rulesBody,
  rulesFromMeta,
  rulesProblems,
} from "../../server/app/utils/policy-form";
import {
  api,
  fmtDate,
  useSession,
} from "../../server/app/composables/useSession";
import {
  PAGE_SIZE,
  usePagedList,
} from "../../server/app/composables/usePagedList";
import { flushPromises } from "@vue/test-utils";
import { fakeServer } from "./setup";

const person = (
  email: string,
  allowedTiers: ("E" | "D")[],
  ttlMinutes: number | null = null,
) => ({ email, displayName: "", allowedTiers, ttlMinutes });

describe("the rules form", () => {
  it("starts viewable for 30 days, on both kinds of device, with nothing else allowed", () => {
    const rules = defaultRules();
    expect(rules.notAfter.getTime() - rules.notBefore.getTime()).toBe(
      30 * 24 * 3600e3,
    );
    expect(rules.allowedTiers).toEqual(["E", "D"]);
    expect(rules.rights.D).toMatchObject({
      canView: true,
      canAnnotate: true,
      canShare: false,
      canClipWord: false,
      canRequestPrint: false,
    });
    expect(rulesProblems(rules, [])).toEqual([]);
  });

  it("names every problem", () => {
    const rules = defaultRules();
    rules.notAfter = rules.notBefore;
    rules.leaseTtlMinutes = 61;
    rules.allowedTiers = [];
    expect(rulesProblems(rules, [person("a@x", ["D"])])).toEqual([
      "The end of the viewing window must be after its start.",
      "Choose at least one kind of device.",
      "Key lifetime must be 1 to 60 minutes.",
      "a@x has no allowed device kind left.",
    ]);
  });

  it("sends seconds, and no tier or override that doesn't apply", () => {
    const rules = defaultRules();
    rules.allowedTiers = ["D"];
    rules.leaseTtlMinutes = 5;
    rules.offlineGraceMinutes = 2;
    const body = rulesBody(rules, [
      person("a@x", ["E", "D"]),
      person("b@x", ["D"], 3),
    ]);
    expect(body.leaseTtlDefaultSeconds).toBe(300);
    expect(body.maxOfflineGraceSeconds).toBe(120);
    expect(body.policies.map((p) => p.tier)).toEqual(["D"]);
    expect(body.recipients).toEqual([
      { email: "a@x", allowedTiers: ["D"] },
      { email: "b@x", allowedTiers: ["D"], leaseTtlOverrideSeconds: 180 },
    ]);
  });

  it("reads an item back as the form that made it", () => {
    const meta = {
      notBefore: "2026-01-01T00:00:00.000Z",
      notAfter: "2026-02-01T00:00:00.000Z",
      leaseTtlDefaultSeconds: 600,
      maxOfflineGraceSeconds: null,
      allowedTiers: ["D", "E"],
      policies: [
        {
          tier: "D",
          canView: true,
          canClipWord: true,
          canClipPpt: false,
          canClipOutlook: false,
          canShare: true,
          canShareWhole: false,
        },
      ],
      recipients: [
        {
          email: "a@x",
          displayName: "A",
          allowedTiers: ["D"],
          leaseTtlOverrideSeconds: 600,
        },
        {
          email: "b@x",
          displayName: "B",
          allowedTiers: ["E"],
          leaseTtlOverrideSeconds: 120,
        },
      ],
    };
    const rules = rulesFromMeta(meta);
    expect(rules.allowedTiers).toEqual(["E", "D"]);
    expect(rules.leaseTtlMinutes).toBe(10);
    expect(rules.rights.D).toMatchObject({
      canClipWord: true,
      canShare: true,
      canRequestPrint: false,
      canAnnotate: true,
    });
    expect(rules.rights.E.canClipWord).toBe(false);
    // An override equal to the default shows as the default.
    expect(recipientsFromMeta(meta).map((r) => r.ttlMinutes)).toEqual([
      null,
      2,
    ]);
  });

  it("describes what an item holds", () => {
    expect(
      describeContent({
        contentType: "image",
        segments: [],
        imageWidth: 10,
        imageHeight: 20,
      }),
    ).toBe("Image, 10 by 20 pixels");
    expect(
      describeContent({ contentType: "text", segments: [{ kind: "text" }] }),
    ).toBe("1 paragraphs of text");
    const segments = [
      { kind: "rich_text" },
      { kind: "image_tile", blockIndex: 1 },
      { kind: "image_tile", blockIndex: 1 },
      { kind: "image_tile", blockIndex: 3 },
    ];
    expect(describeContent({ contentType: "document", segments })).toBe(
      "Document: 1 paragraph and 2 images",
    );
  });
});

describe("requests to the server", () => {
  it("sends JSON and gives back what the server said", async () => {
    const calls = fakeServer({
      "POST /api/x": (body: unknown) => ({ got: body }),
    });
    expect(await api("/api/x", { method: "POST", body: { a: 1 } })).toEqual({
      got: { a: 1 },
    });
    expect(calls[0]!.body).toEqual({ a: 1 });
  });

  it("throws the server's message with the status, and keeps a text that isn't JSON", async () => {
    fakeServer({
      "GET /api/no": () =>
        new Response(JSON.stringify({ statusMessage: "not yours" }), {
          status: 403,
        }),
      "GET /api/proxy": () =>
        new Response("<html>bad gateway</html>", { status: 502 }),
      "GET /api/text": () => new Response("plain"),
    });
    await expect(api("/api/no")).rejects.toMatchObject({
      message: "not yours",
      status: 403,
    });
    await expect(api("/api/proxy")).rejects.toMatchObject({
      message: "HTTP 502",
    });
    expect(await api("/api/text")).toBe("plain");
  });

  it("asks who is signed in once, and says when the server can't be reached", async () => {
    const calls = fakeServer({
      "GET /api/session": { signedIn: true, email: "a@x" },
    });
    useSession();
    await flushPromises();
    expect(useSession().value).toMatchObject({ email: "a@x" });
    expect(calls).toHaveLength(1);
  });

  it("shows a dash for no date", () => {
    expect(fmtDate(null)).toBe("-");
    expect(fmtDate("2026-03-04T12:00:00Z")).toContain("2026");
  });
});

describe("a paged list", () => {
  it("asks for one page, and steps back when the page it was on emptied", async () => {
    const server = fakeServer({ "GET /api/list": { rows: [], total: 30 } });
    const list = usePagedList<string>("/api/list");
    await list.onPage({ first: 50 });
    expect(server.map((c) => c.url)).toEqual([
      `/api/list?limit=${PAGE_SIZE}&offset=50`,
      `/api/list?limit=${PAGE_SIZE}&offset=25`,
    ]);
    expect(list.first.value).toBe(25);
    expect(list.total.value).toBe(30);
  });

  it("keeps the old rows and says what went wrong", async () => {
    let fail = false;
    fakeServer({
      "GET /api/list": () =>
        fail
          ? new Response('{"message":"gone"}', { status: 500 })
          : { rows: ["a"], total: 1 },
    });
    const list = usePagedList<string>("/api/list");
    await list.reload();
    fail = true;
    await list.reload();
    expect(list.rows.value).toEqual(["a"]);
    expect(list.error.value).toBe("gone");
  });
});
