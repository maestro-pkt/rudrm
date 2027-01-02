# Visible viewer line in clipped text - implementation plan

> **Historical.** This work was built; the plan is kept as a record and its unticked boxes are not
> pending tasks. The design: [clip-text-mark-design](/history/clip-text-mark-design).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Text clipped into Word, PowerPoint or a protected email shows `Shown to NNNNNNN`, the reader's 7-digit user number.

**Architecture:** `POST /api/clip/lease` returns the caller's user number. `rudrm-agent` inserts italic paragraphs carrying it into the block list it already hands the add-ins, which need no code change.

**Tech Stack:** Nitro/h3 and Drizzle (server), Rust (`agent/`), Vitest, PowerShell Office scripts.

**Spec:** [clip-text-mark-design.md](./clip-text-mark-design.md)

## Global Constraints

- Line text is exactly `Shown to NNNNNNN` (seven digits), block type `p`, one italic mark over the whole text.
- Lines go before the first text block, after the last, and before every fifth text block between; never between two `ordered` blocks.
- A clip with no text gets no line. A missing or malformed number makes `open` fail.
- No schema change, no add-in code change, no change to picture watermarks or the browser viewer.
- Work on a branch `clip-text-mark`. The working tree already holds unrelated uncommitted changes: `git add` only the files a task names.

## Review Focus

1. A numbered list crossing the fifth block: numbering must not restart (Task 2).
2. A snippet clip: the lines go on after trimming, so they are never cut or shifted (Task 2).
3. Pictures between text blocks: reading order is unchanged and no two blocks share an index, which the add-ins reject (Task 2).
4. A lease renewal: the same input gives the same output, so Office does not redraw differently (Task 2).
5. A server without the field: the clip says why it cannot open (Task 2).

---

### Task 1: The lease reply carries the caller's number

**Files:**

- Modify: `server/server/api/clip/lease.post.ts` (the final `return`, and the route's header comment)
- Modify: `tests/lib/drm.mjs` (`clipLease`)
- Test: `tests/api/p14-outlook.test.ts`

**Interfaces:**

- Produces: the reply of `POST /api/clip/lease` gains `userNumber: string`; `clipLease()` returns it as `userNumber`.

- [ ] **Step 1: Write the failing test** (after P14-08)

```ts
it("P14-09 the lease names the reader, not the sender, by user number", async () => {
  const res = await read("alice", `${id}:0-0`);
  expectStatus(res, 200);
  const l = await clipLease(dev, deviceKeyFor(), res.data.licenseId, [
    res.data.segments[0].segmentId,
  ]);
  expect(l.userNumber).toBe(
    psql(`select user_number from users where email = '${emails.alice()}'`),
  );
  expect(l.userNumber).toMatch(/^[1-9][0-9]{6}$/);
});
```

- [ ] **Step 2: Return the field from the helper**

In `clipLease`, add `userNumber: res.data.userNumber` beside `trim` in the success result.

- [ ] **Step 3: Run it and see it fail**

Run, with the test stack of `tests/README.md` up: `cd tests && npx vitest run api/p14-outlook.test.ts`
Expected: P14-09 fails, `undefined` is not the number. P14-01 to P14-08 pass.

- [ ] **Step 4: Implement**

In `lease.post.ts`, read `users.userNumber` for `user.userId` (the authenticated caller, never anything from the body) and return `{ ...lease, trim, userNumber }`.

- [ ] **Step 5: Run it and see it pass**

Same command. Expected: P14-01 to P14-09 pass.

- [ ] **Step 6: Commit**

```bash
git add server/server/api/clip/lease.post.ts tests/lib/drm.mjs tests/api/p14-outlook.test.ts
git commit -m "feat: return the reader's user number with a clip lease"
```

---

### Task 2: The agent adds the lines

**Files:**

- Modify: `agent/src/clip.rs` (`LeaseResponse`, `open`, one new function, `mod tests`)

**Interfaces:**

- Consumes: `userNumber` from Task 1.
- Produces: `LeaseResponse.user_number: Option<String>` and
  `fn add_viewer_lines(paragraphs: &mut Vec<Paragraph>, pictures: &mut [Picture], user_number: Option<&str>) -> Result<(), String>`.

**Numbering:** when there is text, every existing paragraph and picture index `n` becomes `2n + 1`. A line before block `n` gets `2n`; the line after the last text block `m` gets `2m + 2`. `paragraphs` stays sorted by index.

- [ ] **Step 1: Write the failing tests** (in `mod tests`)

```rust
/// Text blocks 0.. of the given kinds.
fn blocks(kinds: &[&str]) -> Vec<Paragraph> {
    kinds.iter().enumerate()
        .map(|(i, k)| Paragraph { index: i as u32, text: format!("t{i}"), kind: k.to_string(), marks: Vec::new() })
        .collect()
}

/// The indexes of the inserted lines.
fn lines(p: &[Paragraph]) -> Vec<u32> {
    p.iter().filter(|b| b.text == "Shown to 4821093").map(|b| b.index).collect()
}

#[test]
fn viewer_lines_go_first_last_and_every_fifth() {
    let mut p = blocks(&["p"; 7]);
    add_viewer_lines(&mut p, &mut [], Some("4821093")).unwrap();
    assert_eq!(lines(&p), [0, 10, 14]);
    assert_eq!(p.iter().map(|b| b.index).collect::<Vec<_>>(), [0, 1, 3, 5, 7, 9, 10, 11, 13, 14]);
    assert_eq!((p[0].kind.as_str(), p[0].marks.clone()), ("p", vec![(0, 16, "i".to_string())]));
}

#[test]
fn viewer_lines_never_split_a_numbered_list() {
    let mut p = blocks(&["p", "p", "p", "p", "ordered", "ordered", "ordered", "p"]);
    add_viewer_lines(&mut p, &mut [], Some("4821093")).unwrap();
    assert_eq!(lines(&p), [0, 14, 16]);
}

#[test]
fn viewer_lines_keep_pictures_in_order() {
    let mut p = blocks(&["p"]);
    let mut pics = [Picture { index: 1, tiles: Vec::new() }];
    add_viewer_lines(&mut p, &mut pics, Some("4821093")).unwrap();
    assert_eq!(lines(&p), [0, 2]);
    assert_eq!((p[1].index, pics[0].index), (1, 3));
}

#[test]
fn viewer_lines_go_on_after_a_snippet_is_trimmed() {
    let mut p = blocks(&["p", "p", "p"]);
    p[1].text = "abcdef".into();
    apply_trim(&mut p, Trim { start_index: 1, start_offset: 2, end_index: 1, end_offset: 4 });
    add_viewer_lines(&mut p, &mut [], Some("4821093")).unwrap();
    assert_eq!(p.iter().map(|b| b.text.as_str()).collect::<Vec<_>>(), ["Shown to 4821093", "cd", "Shown to 4821093"]);
}

#[test]
fn viewer_lines_are_the_same_on_every_renewal() {
    let run = || {
        let mut p = blocks(&["p"; 12]);
        add_viewer_lines(&mut p, &mut [], Some("4821093")).unwrap();
        p.iter().map(|b| (b.index, b.text.clone())).collect::<Vec<_>>()
    };
    assert_eq!(run(), run());
}

#[test]
fn viewer_lines_skip_a_clip_without_text() {
    let mut pics = [Picture { index: 0, tiles: Vec::new() }];
    let mut p = Vec::new();
    add_viewer_lines(&mut p, &mut pics, Some("4821093")).unwrap();
    assert!(p.is_empty());
    assert_eq!(pics[0].index, 0);
}

#[test]
fn viewer_lines_refuse_a_missing_or_bad_number() {
    for bad in [None, Some(""), Some("123456"), Some("12345678"), Some("12a4567")] {
        let err = add_viewer_lines(&mut blocks(&["p"]), &mut [], bad).unwrap_err();
        assert_eq!(err, "the server sent no viewer number; update the RUDRM server");
    }
}
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd agent && cargo test viewer_lines`
Expected: compile error, `add_viewer_lines` not found.

- [ ] **Step 3: Implement**

Add `user_number: Option<String>` to `LeaseResponse` (its `camelCase` rename maps `userNumber`). Write `add_viewer_lines`: check the number first, return early when `paragraphs` is empty, otherwise renumber and rebuild the list. A line that falls between two `ordered` blocks waits for the next gap that does not. In `open`, call it with `?` after `apply_trim` and before `last_lease` is updated.

- [ ] **Step 4: Run all agent tests**

Run: `cd agent && cargo test`
Expected: all pass, including the seven new ones.

- [ ] **Step 5: Commit**

```bash
git add agent/src/clip.rs
git commit -m "feat: show the reader's user number in clipped text"
```

---

### Task 3: Office checks and documentation

**Files:**

- Modify: `tests/manual/word-phase7.ps1`, `tests/manual/ppt-phase7.ps1`
- Modify: `site/verify/test-plan.md`, `site/security/threat-model.md`, `site/public/message-flows.html`, `office-addin/README.md`, `CLAUDE.md`
- Modify: `site/history/clip-text-mark-design.md` (status line)

- [ ] **Step 1: Add one scripted row per app**

`P7-53 viewer line` (Word) and `P7-54 viewer line` (PowerPoint), in the style of the rows around them: PASS when the shown clip text matches `Shown to \d{7}` and the unzipped saved file does not.

- [ ] **Step 2: Run both against a live stack with the rebuilt agent**

Run: `pwsh tests/manual/word-phase7.ps1 -ContentId $CLIP`, then the PowerPoint script the same way (setup in `site/verify/test-plan.md` phase 7).
Expected: every row PASS, including P7-53 and P7-54. If Office or the test registry setting is unavailable, record the rows as not run.

- [ ] **Step 3: Update the pages**

- Test plan: rows P7-53, P7-54, P14-09, and a hand row P14-26 (the line shows in the Outlook window).
- Threat model, T-14: clipped text now carries a visible user number; it is deterrence, an older agent omits it, and it can be cropped or retyped away. Status stays Open.
- Message flows: the `/api/clip/lease` reply includes the user number.
- `office-addin/README.md` and the clip section of `CLAUDE.md`: the agent adds the lines; upgrade the server before the MSI.
- Design status: built, with the date and which checks ran.

- [ ] **Step 4: Check the site builds**

Run: `cd site && npm run docs:build`
Expected: success, no dead links.

- [ ] **Step 5: Commit**

```bash
git add tests/manual/word-phase7.ps1 tests/manual/ppt-phase7.ps1 site/verify/test-plan.md site/security/threat-model.md site/public/message-flows.html office-addin/README.md CLAUDE.md site/history/clip-text-mark-design.md site/history/clip-text-mark-plan.md
git commit -m "docs: record the viewer line in clipped text"
```
