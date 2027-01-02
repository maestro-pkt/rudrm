# Trace a leak

If a screenshot of protected content turns up somewhere, an admin can find out whose copy it is.

## Do it

1. Open **Admin**, then **Trace a leak**.
2. Choose the picture: PNG, JPEG or WebP, up to 20 MB. Use the best copy you can get, and don't
   resize or edit it.
3. If it shows a lot besides the content, drag a box around one picture or passage.
4. If you know which item it is, search for it by title. You can leave this empty if the numbers
   around the text are readable: the server then finds the item itself.
5. Press **Trace**. It takes up to two minutes, and one trace runs at a time.

The picture isn't kept. The result is written to the audit log as `leak.traced`, with the picture's
SHA-256.

## What it looks for

| Mark         | Where                                                                                                 | Needs the item |
| ------------ | ----------------------------------------------------------------------------------------------------- | -------------- |
| Hidden mark  | In every picture, a pattern too faint to see. In text, each letter is moved by a fiftieth of its size | Yes            |
| Morse code   | Under the lines of text: user number and view code take turns                                         | No             |
| Side numbers | Down both sides of the text, as `4821937-301544`                                                      | No             |

The six digits after the user number are the **view code**. They are random and new each time someone
opens an item, so they stand for one person, one item and one moment.

## What the result means

| Result          | Meaning                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Strong evidence | The hidden mark is this person's. The chance of a false match is under 1 in 10,000                                        |
| Good evidence   | Number and code match one opening by this person. Someone who saw their screen could copy both                            |
| Weak evidence   | Only a user number was found. Anyone can draw one                                                                         |
| Altered or fake | This server never issued that number and code together. The person isn't cleared: they could have changed their own marks |
| Conflicting     | The marks don't agree with each other, so nobody is named                                                                 |
| Inconclusive    | No mark could be read. The picture may still come from a viewer                                                           |

A result shows **whose copy leaked, not who leaked it**: an unlocked screen or a stolen computer gives
the same result. Whoever runs the server could make anyone's mark, so don't treat a result as proof by
itself.

## When it finds nothing

- Drag a box around a single picture, or around whole lines of text. The hidden mark in text needs about
  300 characters.
- Below about half the original size, the side numbers aren't read.
- A photo of a screen or a print may be too poor.
- A small part of a picture that repeats itself, such as an empty grid, may fit in several places. Use
  a larger part.
- Bold, italic and heading text, and letters outside plain ASCII, carry no hidden mark that can be read.
- If the item was deleted, its originals are gone and only the visible marks can be read.
- Content shown before 29 December 2026 has no hidden mark and no view code. Its Morse can still give a
  user number, which is weak evidence.
- Retyped text carries no marks at all.
