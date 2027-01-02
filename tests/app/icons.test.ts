/**
 * @module tests/app/icons.test
 * Every `pi pi-<name>` the app names has a picture: without a rule the button shows nothing.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const app = path.resolve(import.meta.dirname, "../../server/app");

it("has a rule for each icon used", () => {
  const css = readFileSync(path.join(app, "assets/icons.css"), "utf8");
  const used = new Set<string>();
  for (const file of readdirSync(app, {
    recursive: true,
    encoding: "utf8",
  }).filter((f) => /\.(vue|ts)$/.test(f))) {
    for (const [, name] of readFileSync(path.join(app, file), "utf8").matchAll(
      /\bpi pi-([a-z-]+)/g,
    ))
      used.add(name!);
  }
  expect(used.size).toBeGreaterThan(0);
  expect([...used].filter((name) => !css.includes(`.pi-${name} {`))).toEqual(
    [],
  );
});
