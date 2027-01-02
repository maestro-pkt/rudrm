# Word clip frame Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Word shows the viewer's number as a frame inside the locked content control, not in headers and footers.

**Architecture:** `RegionXml` wraps a clip in a borderless three-column table whose outer cells carry the number. Word opens clips with `pageMarks: true` (the agent writes no lines) and adds the number itself. The agent and server do not change.

**Tech Stack:** C# / .NET Framework 4.8, VSTO, WordprocessingML, MSTest.

**Spec:** `site/history/clip-frame-design.md`

## Global Constraints

- A short clip (one plain paragraph of at most 200 UTF-16 units, no picture, no newline) stays mid-sentence with ` [Shown to NNNNNNN]` after it.
- No number means the content is not shown.
- PowerPoint, Outlook, the viewer, the agent and the server are unchanged.
- Nothing of a clip or the number reaches the saved file.

## Review Focus

- A numbered list longer than one frame row: numbering runs on (Task 1 test).
- Columns, a table or a picture inside the frame: every cell ends in a paragraph, or Word rejects the XML (Task 1 test).
- A clip crossing a page: the number is along the top and down the sides of page 2 (Task 2 live check).
- A frame inside a cell of the person's own table: hiding the clip leaves their table whole (existing P7-102).
- A long single paragraph inserted mid-sentence: it moves to its own frame and the sentence text survives (Task 2 live check).

---

### Task 1: The frame and the short-clip rule

**Files:**

- Modify: `office-addin/Rudrm.Office.Core/RegionXml.cs`
- Test: `office-addin/Rudrm.Office.Tests/CoreTests.cs` (class `RegionXmlTests`)

**Interfaces:**

- Produces: `RegionStyle.Number` (string; null = no frame), `static bool RegionXml.IsShort(IList<ClipBlock> blocks)`; `Build`'s signature is unchanged.

- [ ] **Step 1: Write the failing tests**

```csharp
private static XmlDocument Framed(params ClipBlock[] blocks)
{
    var x = new XmlDocument();
    x.LoadXml(RegionXml.Build(blocks, new RegionStyle { Number = "5418093" }));
    return x;
}

[TestMethod]
public void TheNumberFramesTheClip()
{
    var x = Framed(new ClipBlock { Text = "secret" });
    var rows = x.GetElementsByTagName("w:tr");
    Assert.AreEqual(3, rows.Count);
    StringAssert.Contains(rows[0].InnerText, "5418093");
    StringAssert.Contains(rows[2].InnerText, "5418093");
    Assert.AreEqual("5418093secret5418093", rows[1].InnerText);
    Assert.AreEqual(1, x.GetElementsByTagName("w:tblHeader").Count);
    Assert.AreEqual(2, x.GetElementsByTagName("w:textDirection").Count);
}

[TestMethod]
public void ALongClipGetsARowPerThreeBlocksAndKeepsCounting()
{
    var x = Framed(Enumerable.Range(0, 7).Select(i => new ClipBlock { Type = "ordered", Text = "item" }).ToArray());
    Assert.AreEqual(2 + 3, x.GetElementsByTagName("w:tr").Count);
    StringAssert.Contains(x.InnerText, "7. item");
}

[TestMethod]
public void EveryCellOfAFrameEndsInAParagraph()
{
    var x = Framed(
        new ClipBlock { Text = "a", Place = new[] { 1, 0, 2 } },
        new ClipBlock { Text = "b", Cell = new[] { 1, 0, 0, 1, 1, 0, 0 } });
    foreach (XmlNode cell in x.GetElementsByTagName("w:tc")) Assert.AreEqual("w:p", cell.LastChild.Name);
}

[TestMethod]
public void OnlyOneShortPlainParagraphIsShort()
{
    Assert.IsTrue(RegionXml.IsShort(new[] { new ClipBlock { Text = new string('a', 200) } }));
    Assert.IsFalse(RegionXml.IsShort(new[] { new ClipBlock { Text = new string('a', 201) } }));
    Assert.IsFalse(RegionXml.IsShort(new[] { new ClipBlock { Text = "a\nb" } }));
    Assert.IsFalse(RegionXml.IsShort(new[] { new ClipBlock { Type = "h1", Text = "a" } }));
    Assert.IsFalse(RegionXml.IsShort(new[] { new ClipBlock { Type = "picture" } }));
    Assert.IsFalse(RegionXml.IsShort(new[] { new ClipBlock { Text = "a" }, new ClipBlock { Text = "b" } }));
}
```

- [ ] **Step 2: Run `dotnet test office-addin/Rudrm.Office.Tests`.** Expected: build fails, `Number` and `IsShort` not defined.

- [ ] **Step 3: Implement**

`IsShort`: one block, type `p` (the `ClipBlock` default), no `Place` or `Cell`, no newline, length at most 200.

`Build` with `Number != null`: an outer table with `w:tblBorders` all `nil`, grid 360 / content / 360 twips.

- Top row: one cell spanning 3, `w:tblHeader` (Word repeats it on each page), the number repeated `max(1, (int)(Width / 60))` times with three spaces between, centered.
- One row per content group: each column run, each table run, and each run of at most 3 flow blocks. `trHeight` 600 `atLeast`. Left cell `textDirection btLr`, right `tbRl`, both `vAlign center`, no cell margins, the number once. The middle cell holds the group.
- Bottom row: as the top, without `tblHeader`.
- Number text: size 14 half-points, color `808080`, spacing 0.
- The content width passed down is `Width - 36 - 11` points.
- Follow the outer table with `AfterTable`; make sure every cell ends in `w:p`.
- `Flow`'s ordered-list counter moves to a `ref int` parameter so it runs across rows.

- [ ] **Step 4: Run the tests again.** Expected: all pass, the earlier `RegionXmlTests` unchanged.

- [ ] **Step 5: Commit** `feat(office): frame a clip with the viewer's number`

### Task 2: Word uses the frame

**Files:**

- Modify: `office-addin/Rudrm.Word/ClipManager.cs`, `office-addin/Rudrm.Word/Rudrm.Word.csproj`
- Delete: `office-addin/Rudrm.Word/PageMarks.cs`
- Modify: `office-addin/Rudrm.Word.Live/LayoutCheck.cs`, `office-addin/Rudrm.Word.Live/FakeAgent.cs`
- Modify: `tests/manual/word-phase7.ps1` (P7-53)

**Interfaces:**

- Consumes: `RegionStyle.Number`, `RegionXml.IsShort`, `AgentClient.Open(package, pageMarks: true)`.
- Produces: `WriteBlocks(Word.Document doc, Word.ContentControl cc, IList<ClipBlock> blocks, string number)`; `AddRegion(Word.Document doc, Word.Range at, ClipPackage pkg, bool ownParagraph)`; `LiveClip.NewInline` (bool).

- [ ] **Step 1: Change the live checks first**

In `LayoutCheck.cs`, drop `MarkCount` and every P7-103 and mark-deletion check, and check instead:

```csharp
var frame = doc.Tables[1];
Check("P7-99 the number frames the clip, inside the region", frame.Range.InRange(cc.Range) && frame.Range.Text.Contains(Number));
Check("P7-99 nothing in headers or footers", doc.Sections[1].Headers[Word.WdHeaderFooterIndex.wdHeaderFooterPrimary].Shapes.Count == 0);
```

The column and table checks move one level down (`frame.Tables[1]`, `frame.Tables[2]`), and table counts in the file rise accordingly (count outer tables: one per copy). Add two cases, both inserted mid-sentence: one short paragraph (`Tables.Count == 0`, text contains `[Shown to 5418093]`), and one 600-character paragraph (one frame; "Before the clip" and "and after it" both survive). Save a page picture of a clip long enough to cross a page. In `FakeAgent.cs`, add `["viewerNumber"] = "5418093"` to the default reply.

- [ ] **Step 2: Build and run** `Rudrm.Word.Live.exe --layout <scratch folder>` with Word closed. Expected: the new P7-99 checks FAIL.

- [ ] **Step 3: Implement**

- `OpenAsync` calls `Open(package, true)`.
- `Render`: a null `ViewerNumber` reverts the clip ("the agent sent no viewer number") before anything is written.
- `WriteBlocks`: a paragraph-level region sets `RegionStyle.Number`; an inline one appends ` [Shown to N]` to the `RichLayout` text.
- `AddRegion`'s own-paragraph branch is chosen by `ownParagraph`; `InsertAsync` passes `segments > 1`, `InsertCopy` passes `!IsShort(clip.Paragraphs)` (or the segment count while hidden).
- A new single-segment insert sets `NewInline`. On its first successful render, if `!IsShort`, delete the inline control with its contents and re-add it at the same place with `ownParagraph: true`, inside `KeepInside`'s protection. Clear the flag either way. A clip reopened from a file is never converted.
- Remove `PageMarks.cs`, its `Compile` entry, `MarkPages` and both `PageMarks` calls; update the file header comments.
- `word-phase7.ps1` P7-53: a viewer number is in the shown text (`\d{7}`), and that same number is in no part of the saved file.

- [ ] **Step 4: Run the live check again.** Expected: every line PASS. Look at the page pictures: number on all four sides, including page 2. If the sides are missing or clipped on page 2, adjust row grouping or height in `RegionXml` and rerun.

- [ ] **Step 5: Run** `dotnet test office-addin/Rudrm.Office.Tests`, then commit `fix(word): frame protected content with the viewer's number, not header marks`

### Task 3: Docs

**Files:** `site/verify/test-plan.md` (P7-35, P7-53, P7-95 to P7-105; P7-103 removed), `site/install/office-addins.md`, `site/security/threat-model.md` (T-14), `site/history/clip-text-mark-design.md`, `site/history/clip-frame-design.md` (status: built), `office-addin/README.md`, `CLAUDE.md` (the clip "Viewer line" paragraph).

- [ ] **Step 1:** Replace every statement that Word marks pages or writes "Shown to" lines with the frame behavior from the spec. Record only the checks that were run.
- [ ] **Step 2:** Run `cd site && npm run docs:build`. Expected: success, no dead links.
- [ ] **Step 3:** Commit `docs: Word frames clips with the viewer's number`
