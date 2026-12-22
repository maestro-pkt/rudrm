// server/utils/boot-log.ts: replaying a device's TCG boot log against its quote
// and judging the boot settings (site/history/tpm-attestation-design.md). The
// log is the client's; only what replays to the quoted PCRs may be believed.
import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EV, bootConfigEvent, bootLog, bootQuote, goodBoot, secureBootEvent } from "../lib/tpm.mjs";

const { evaluateBootLog } = await import("../../server/server/utils/boot-log.ts");

const judge = (events: any[]) => evaluateBootLog(bootLog(events), bootQuote(events));
const [secureBoot, separator, config] = goodBoot();

describe("boot policy", () => {
  it("passes a normal boot", () => {
    expect(judge(goodBoot())).toEqual([]);
  });

  for (const [what, events] of [
    ["Secure Boot is off", [secureBootEvent(false), config]],
    ["boot debugging is on", [secureBoot, bootConfigEvent({ bootDebugging: true })]],
    ["kernel debugging is on", [secureBoot, bootConfigEvent({ kernelDebug: true })]],
    ["test signing is on", [secureBoot, bootConfigEvent({ testSigning: true })]],
    ["code integrity is off", [secureBoot, bootConfigEvent({ codeIntegrity: false })]],
    ["a later event claims Secure Boot is back on", [secureBootEvent(false), secureBootEvent(true), config]],
    ["one of two measurements is unsafe", [secureBoot, config, bootConfigEvent({ testSigning: true })]],
  ] as const) {
    it(`fails when ${what}`, () => {
      expect(judge([...events]).length).toBeGreaterThan(0);
    });
  }

  it("fails closed when a setting was never measured", () => {
    expect(judge([secureBoot, bootConfigEvent({ testSigning: undefined })])).toContain("test signing was not measured");
    expect(judge([config])).toContain("Secure Boot was not measured");
    expect(judge([secureBoot, separator])).toContain("code integrity was not measured");
  });

  it("fails when a quote leaves out the PCRs the policy reads", () => {
    const events = goodBoot();
    expect(() => evaluateBootLog(bootLog(events), bootQuote(events, [0, 2, 4]))).toThrow(/PCR/);
  });
});

describe("forged boot logs", () => {
  it("refuses a log that does not replay to the quoted PCRs", () => {
    expect(() => evaluateBootLog(bootLog(goodBoot()), { ...bootQuote(goodBoot()), pcrDigest: randomBytes(32) }))
      .toThrow(/does not match/);
  });

  // The digest is what the TPM saw. Rewriting the body or the type keeps the replay intact.
  it("refuses an event whose body was rewritten", () => {
    const real = bootConfigEvent({ testSigning: true });
    const measured = [secureBoot, config, real];
    const lying = [secureBoot, config, { ...config, digest: digestOf(real) }];
    expect(() => evaluateBootLog(bootLog(lying), bootQuote(measured))).toThrow(/altered/);
  });

  it("refuses an unsafe event disguised as another type", () => {
    const real = bootConfigEvent({ testSigning: true });
    const disguised = { ...real, type: EV.separator, body: Buffer.alloc(4), digest: digestOf(real) };
    expect(() => evaluateBootLog(bootLog([secureBoot, config, disguised]), bootQuote([secureBoot, config, real])))
      .toThrow(/altered/);
  });

  // Body and digest are the real ones, so the replay is intact; only the label lies.
  it("judges an event by what was measured, not by the type it claims", () => {
    const unsafeConfig = bootConfigEvent({ testSigning: true });
    const offBoot = secureBootEvent(false);
    for (const [events, reason] of [
      [[secureBoot, config, { ...unsafeConfig, type: EV.separator }], "test signing is on"],
      [[offBoot, config, { ...secureBoot }], "Secure Boot is off"],
      [[{ ...offBoot, type: EV.eventTag }, secureBoot, config], "Secure Boot is off"],
    ] as const) {
      expect(judge([...events])).toContain(reason);
    }
  });

  it("does not take Secure Boot from a value measured after the separator", () => {
    expect(judge([separator, secureBoot, config])).toContain("Secure Boot was not measured");
  });

  it("refuses truncated and oversized logs", () => {
    const log = bootLog(goodBoot());
    for (const bad of [log.subarray(0, log.length - 3), Buffer.alloc(0), Buffer.alloc(2 * 1024 * 1024)]) {
      expect(() => evaluateBootLog(bad, bootQuote(goodBoot()))).toThrow(/boot log/);
    }
  });
});

function digestOf(event: { body: Buffer }) {
  return createHash("sha256").update(event.body).digest();
}
