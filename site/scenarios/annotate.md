# 16 · Annotate an item

Bob is stage managing. He opens the script Alice sent him, presses **Annotate**, and writes on it. Only he sees what he adds. It is there each time he opens the item, and it is still there if his access runs out and Alice later gives him more time.

![Bob's script with a highlight, notes in both margins, blank space with a note in it, a callout and a circle](/scenarios/annotate.png)

## What Bob can do

| Tool                                                | How                                                                                                                        |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Highlight**, **Underline**                        | Select text, then press the tool. It stays on for the next selection                                                       |
| **Callout**                                         | A label with an arrow. Select text or click a point. Drag the label to move it                                             |
| **Left note**, **Right note**                       | Beside the selected text, or the line he clicks. The margin opens by itself                                                |
| **Insert space**                                    | Click between two lines. Drag its lower edge for more lines, and write or draw in it. On a picture, only above or below it |
| **Pen**, **Arrow**, **Circle**, **Box**, **Eraser** | Draw anywhere, margins included                                                                                            |
| **Left margin**, **Right margin**                   | Add or remove space beside the item. Drag the outer edge to resize it                                                      |

Click a note to edit it. Select anything else to move it, recolor it, or press Delete. Ctrl+Z and Ctrl+Y undo and redo. **List** jumps to each annotation, **Hide** shows the item without them, and **Delete all…** removes them for good.

Everything saves by itself about a second after a change.

Text keeps the same line breaks on every screen, so a drawing stays on its words. On a small screen the page is scaled down to fit.

## What Alice controls

Each tier's rules have **Annotate**, on by default. Turning it off stops new annotations. People can still see the ones they made. Alice can't see anyone's annotations, or whether there are any.

## When Bob's access ends

The page goes blank as usual, and what he was typing is saved first. He can't open his annotations without access to the item. **Shared with me** shows how long they are kept:

![The closed item in Shared with me, with the date Bob's annotations are kept until](/scenarios/annotate-kept.png)

They are deleted:

- 90 days after Bob last opened the item (`ANNOTATION_RETENTION_DAYS` in [Settings](/configure/settings)). This also applies while he still has access.
- when Alice deletes the item. Revoking it doesn't delete them.
- when Bob deletes them.

Database backups keep deleted ones until the backup itself expires.

## Printing

An approved [print](/scenarios/print) asks whether to **Include my annotations**. Annotations never allow a print by themselves.

## Behind the scenes

**One encrypted layer per person and item.** `annotation_layers` holds a key wrapped by the KMS. `annotations` holds one encrypted row per annotation, with its position, because notes quote the item (`server/server/utils/annotations.ts`). The layer belongs to the person, so it survives a new certificate.

**The key comes with the lease.** `POST /api/lease` adds the layer's key, wrapped like a segment key, and restarts the 90 days. In Tier E the agent holds it, like the others.

**Reading needs a live lease, saving allows 2 minutes more.** A half-written note is saved even as access ends. The answer to a save never contains content.

**Places are words, not pixels.** Each annotation is tied to a segment and a character offset. Nothing is added to the item's own text, so clips and shares still count the same characters.

The routes are in the [API reference](/reference/api#annotations). Risks are T-49 in the [threat model](/security/threat-model).

Related: [Extension request](/scenarios/extend), [Print requests](/scenarios/print).
