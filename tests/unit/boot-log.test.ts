/**
 * @module tests/unit/boot-log.test
 * server/utils/boot-log.ts: replaying a device's TCG boot log against its quote
 * and judging the boot settings (site/history/tpm-attestation-design.md). The
 * log is the client's; only what replays to the quoted PCRs may be believed.
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  EV,
  bootAuthority,
  bootConfigEvent,
  bootLog,
  bootQuote,
  dbVariable,
  goodBoot,
  secureBootEvent,
} from "../lib/tpm.mjs";

const { evaluateBootLog } =
  await import("../../server/server/utils/boot-log.ts");

/**
 * The verdict on a log that is quoted honestly.
 * Called by: the "boot policy" tests and the "forged boot logs" tests.
 */
const judge = (events: any[]) =>
  evaluateBootLog(bootLog(events), bootQuote(events));
/** The events of a normal boot, in order, for tests that replace one. */
const [secureBoot, separator, authority, config, closed] = goodBoot();
/**
 * A normal boot, except that Windows measured `events` as its settings.
 * Called by: the "boot policy" tests.
 */
const windows = (...events: any[]) => [
  secureBoot,
  separator,
  authority,
  ...events,
  closed,
];

describe("boot policy", () => {
  it("passes a normal boot", () => {
    expect(judge(goodBoot())).toEqual([]);
  });

  for (const [what, events] of [
    ["Secure Boot is off", [secureBootEvent(false), ...goodBoot().slice(1)]],
    ["boot debugging is on", windows(bootConfigEvent({ bootDebugging: true }))],
    ["kernel debugging is on", windows(bootConfigEvent({ kernelDebug: true }))],
    ["test signing is on", windows(bootConfigEvent({ testSigning: true }))],
    [
      "code integrity is off",
      windows(bootConfigEvent({ codeIntegrity: false })),
    ],
    [
      "a later event claims Secure Boot is back on",
      [secureBootEvent(false), ...goodBoot()],
    ],
    [
      "one of two measurements is unsafe",
      windows(config, bootConfigEvent({ testSigning: true })),
    ],
  ] as const) {
    it(`fails when ${what}`, () => {
      expect(judge([...events]).length).toBeGreaterThan(0);
    });
  }

  it("fails closed when a setting was never measured", () => {
    expect(judge(windows(bootConfigEvent({ testSigning: undefined })))).toEqual(
      ["test signing was not measured"],
    );
    expect(judge(goodBoot().slice(1))).toContain(
      "Secure Boot was not measured",
    );
    expect(judge(windows())).toContain("code integrity was not measured");
  });

  // Anything running after boot can extend PCR 12. Only what was there when Windows closed it counts.
  it("takes no setting measured after PCR 12 was closed, or from a PCR never closed", () => {
    for (const events of [
      [secureBoot, separator, authority, closed, config],
      [secureBoot, separator, authority, config],
    ]) {
      expect(judge(events)).toContain("test signing was not measured");
    }
  });

  // Otherwise another system could boot with Secure Boot on and write PCR 12 itself.
  it("wants the first thing started after the firmware to be authorized by Windows", () => {
    const stranger = bootAuthority(
      Buffer.from("some other certificate authority"),
    );
    for (const events of [
      [secureBoot, separator, config, closed],
      [secureBoot, authority, separator, config, closed],
      [secureBoot, separator, stranger, authority, config, closed],
    ]) {
      expect(judge(events)).toEqual([
        "the boot manager was not authorized by Windows",
      ]);
    }
  });

  // One Windows authority is not enough: whatever else was let in can write the rest.
  it("accepts no other authority anywhere, and nothing ahead of the boot manager's", () => {
    const stranger = bootAuthority(
      Buffer.from("some other certificate authority"),
    );
    const odd = {
      pcr: 7,
      type: EV.eventTag,
      body: Buffer.from("something else"),
    };
    for (const events of [
      [secureBoot, separator, authority, stranger, config, closed],
      [secureBoot, stranger, separator, authority, config, closed],
      [
        secureBoot,
        { ...stranger, type: EV.variableConfig },
        separator,
        authority,
        config,
        closed,
      ],
      [secureBoot, separator, odd, authority, config, closed],
    ]) {
      expect(judge(events)).toEqual([
        "the boot manager was not authorized by Windows",
      ]);
    }
  });

  // A db hash entry that starts 30 00 00 00 reads as a 48-byte signature list.
  it("cannot be talked out of an authority by the bytes of its hash", () => {
    const hash = Buffer.alloc(32);
    hash.writeUInt32LE(48, 0);
    const sneaky = {
      ...dbVariable(Buffer.concat([Buffer.alloc(16), hash])),
      type: 0x800000e0,
    };
    for (const events of [
      [secureBoot, separator, authority, sneaky, config, closed],
      [secureBoot, sneaky, separator, authority, config, closed],
    ]) {
      expect(judge(events)).toEqual([
        "the boot manager was not authorized by Windows",
      ]);
    }
  });

  it("does not take the measurement of db itself for an authority", () => {
    // EFI_SIGNATURE_LIST: type GUID, list size, header size, entry size, one entry.
    const list = Buffer.concat([
      Buffer.alloc(16, 1),
      Buffer.alloc(12),
      Buffer.alloc(48),
    ]);
    list.writeUInt32LE(list.length, 16);
    list.writeUInt32LE(48, 24);
    expect(
      judge([
        secureBoot,
        dbVariable(list),
        separator,
        authority,
        config,
        closed,
      ]),
    ).toEqual([]);
  });

  it("fails when a quote leaves out the PCRs the policy reads", () => {
    const events = goodBoot();
    expect(() =>
      evaluateBootLog(bootLog(events), bootQuote(events, [0, 2, 4])),
    ).toThrow(/PCR/);
  });
});

describe("forged boot logs", () => {
  it("refuses a log that does not replay to the quoted PCRs", () => {
    expect(() =>
      evaluateBootLog(bootLog(goodBoot()), {
        ...bootQuote(goodBoot()),
        pcrDigest: randomBytes(32),
      }),
    ).toThrow(/does not match/);
  });

  // The digest is what the TPM saw. Rewriting the body or the type keeps the replay intact.
  it("refuses an event whose body was rewritten", () => {
    const real = bootConfigEvent({ testSigning: true });
    const measured = [secureBoot, config, real];
    const lying = [secureBoot, config, { ...config, digest: digestOf(real) }];
    expect(() => evaluateBootLog(bootLog(lying), bootQuote(measured))).toThrow(
      /altered/,
    );
  });

  it("refuses an unsafe event disguised as another type", () => {
    const real = bootConfigEvent({ testSigning: true });
    const disguised = {
      ...real,
      type: EV.separator,
      body: Buffer.alloc(4),
      digest: digestOf(real),
    };
    expect(() =>
      evaluateBootLog(
        bootLog([secureBoot, config, disguised]),
        bootQuote([secureBoot, config, real]),
      ),
    ).toThrow(/altered/);
  });

  // Body and digest are the real ones, so the replay is intact; only the label lies.
  it("judges an event by what was measured, not by the type it claims", () => {
    const unsafeConfig = bootConfigEvent({ testSigning: true });
    const offBoot = secureBootEvent(false);
    for (const [events, reason] of [
      [
        [secureBoot, config, { ...unsafeConfig, type: EV.separator }],
        "test signing is on",
      ],
      [[offBoot, config, { ...secureBoot }], "Secure Boot is off"],
      [
        [{ ...offBoot, type: EV.eventTag }, secureBoot, config],
        "Secure Boot is off",
      ],
    ] as const) {
      expect(judge([...events])).toContain(reason);
    }
  });

  it("does not take Secure Boot from a value measured after the separator", () => {
    expect(judge([separator, secureBoot, authority, config, closed])).toContain(
      "Secure Boot was not measured",
    );
  });

  it("refuses truncated and oversized logs", () => {
    const log = bootLog(goodBoot());
    for (const bad of [
      log.subarray(0, log.length - 3),
      Buffer.alloc(0),
      Buffer.alloc(2 * 1024 * 1024),
    ]) {
      expect(() => evaluateBootLog(bad, bootQuote(goodBoot()))).toThrow(
        /boot log/,
      );
    }
  });
});

/**
 * An event's SHA-256, as an honest log states it.
 * Called by: the "forged boot logs" tests.
 */
function digestOf(event: { body: Buffer }) {
  return createHash("sha256").update(event.body).digest();
}
