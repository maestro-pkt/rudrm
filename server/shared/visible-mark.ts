/**
 * @module shared/visible-mark
 * The shapes of the visible marks around text: Morse timing and the side digits. The viewer draws
 * them (app/utils/text-watermark.ts) and the leak tracer reads them (server/utils/visible-trace.ts),
 * so both take them from here. A change makes leaks from before it harder to read.
 */

/** International Morse: every digit is five symbols. */
export const MORSE_DIGITS: Record<string, string> = {
  "0": "-----",
  "1": ".----",
  "2": "..---",
  "3": "...--",
  "4": "....-",
  "5": ".....",
  "6": "-....",
  "7": "--...",
  "8": "---..",
  "9": "----.",
};

/** Morse timing in units: dot 1, dash 3, gap inside a digit 1, between digits 3, between repeats 7. */
export const MORSE_GAP = { symbol: 1, digit: 3, repeat: 7 };

/** Marks of a string of digits as [start, length] in units, and the units until it repeats. */
export function morseMarks(digits: string): {
  marks: [number, number][];
  units: number;
} {
  const marks: [number, number][] = [];
  let x = 0;
  const all = [...digits].filter((d) => MORSE_DIGITS[d]);
  all.forEach((d, i) => {
    [...MORSE_DIGITS[d]!].forEach((sym, j) => {
      const w = sym === "." ? 1 : 3;
      marks.push([x, w]);
      x += w + (j < 4 ? MORSE_GAP.symbol : 0); // j is 4 on a digit's last symbol
    });
    x += i < all.length - 1 ? MORSE_GAP.digit : MORSE_GAP.repeat;
  });
  return { marks, units: x };
}

/**
 * The side digits, as lines in a box 6 wide and 8 high. Drawn, not text: the shapes of a system
 * font differ from one computer to the next, so the tracer couldn't know what to look for.
 */
export const DIGIT_PATHS: Record<string, string> = {
  "0": "M3 0L5 1L6 3V5L5 7L3 8L1 7L0 5V3L1 1Z",
  "1": "M1 2L3 0V8M1 8H5",
  "2": "M0 2L1 0H5L6 2L5 4L0 8H6",
  "3": "M0 0H6L3 3H4L6 5L5 7L3 8L0 7",
  "4": "M5 8V0L0 5H6",
  "5": "M6 0H1L0 4L3 3L5 4L6 6L5 7L3 8L0 7",
  "6": "M5 0L2 1L0 4V6L1 8H5L6 6L5 4H1L0 5",
  "7": "M0 0H6L2 8",
  "8": "M1 0H5L6 2L5 4H1L0 6L1 8H5L6 6L5 4H1L0 2Z",
  "9": "M1 8L4 7L6 4V2L5 0H1L0 2L1 4H5L6 3",
  "-": "M1 4H5",
};
export const DIGIT = { width: 6, height: 8, pitch: 12, stroke: 1.5 };
/** Blank space after the number in the side strip, with a dot in the middle; the strip is this wide. */
export const SIDE = { gap: 36, width: 21 };
