/**
 * @module tests/unit/refusals.test
 * Which refusals are audited, and the flood limit (utils/refusals.ts).
 */
import { describe, expect, it } from "vitest";
import {
  PER_PERSON,
  refusalLimiter,
  refusedRoute,
  WINDOW_MS,
} from "../../server/server/utils/refusals";

describe("refusals", () => {
  it("names the action and where the item is, for POSTs to rights routes only", () => {
    expect(refusedRoute("POST", "/api/license")).toEqual({
      action: "open",
      source: "contentId",
    });
    expect(refusedRoute("POST", "/api/clip/lease")).toEqual({
      action: "open",
      source: "licenseId",
    });
    expect(refusedRoute("POST", "/api/share?x=1")).toEqual({
      action: "share",
      source: "contentId",
    });
    expect(refusedRoute("POST", "/api/clip")).toEqual({
      action: "clip",
      source: "contentId",
    });
    expect(refusedRoute("POST", "/api/clip/read")).toEqual({
      action: "clip",
      source: "ref",
    });
    expect(refusedRoute("POST", "/api/clip/redeem")).toEqual({
      action: "clip",
      source: "grantId",
    });
    expect(refusedRoute("POST", "/api/print-requests/abc/use")).toEqual({
      action: "print",
      source: "printId",
    });
    expect(refusedRoute("GET", "/api/share")).toBeUndefined();
    expect(refusedRoute("POST", "/api/content")).toBeUndefined();
    expect(refusedRoute("POST", "/api/license/abc/revoke")).toBeUndefined();
  });

  it("lets one person's repeat through once per window, and caps different ones", () => {
    const allow = refusalLimiter();
    expect(allow("u", "a", 0)).toBe("record");
    expect(allow("u", "a", 1)).toBe("drop");
    expect(allow("v", "a", 1)).toBe("record");
    expect(allow("u", "a", WINDOW_MS)).toBe("record");
    for (let i = 1; i < PER_PERSON; i++)
      expect(allow("u", `b${i}`, WINDOW_MS)).toBe("record");
    expect(allow("u", "one too many", WINDOW_MS)).toBe("full");
    expect(allow("u", "and another", WINDOW_MS)).toBe("drop");
  });
});
