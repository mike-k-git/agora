import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

/**
 * The design file (`design/agora-design-system.figcraft`) holds the colour and
 * radius variables a designer works with. This test opens it and holds them to
 * `globals.css`, so the file cannot show a colour the app does not use.
 * The roles of "Agora colour" point at the ten colours of "Agora palette" per
 * theme; the test follows those aliases to the colour itself.
 */
const css = readFileSync(new URL("../../src/app/globals.css", import.meta.url), "utf8");
const archive = readFileSync(new URL("../../design/agora-design-system.figcraft", import.meta.url));

/** One file of a zip archive, stored or deflated. Enough for a `.figcraft`. */
function unzip(zip: Buffer, name: string): string {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, "the design file is a zip archive");
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left -= 1) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extra = zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    if (zip.toString("utf8", at + 46, at + 46 + nameLength) === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const body = zip.subarray(start, start + size);
      return (method === 0 ? body : inflateRawSync(body)).toString("utf8");
    }
    at += 46 + nameLength + extra;
  }
  throw new Error(`${name} is not in the design file`);
}

type Rgba = { r: number; g: number; b: number; a: number };
type Value = { type: string; value: Rgba | number | string };
type Variable = { id: string; name: string; collection: string; values: Record<string, Value> };
type Collection = { id: string; name: string; modes: { id: string; name: string }[] };
const { variables } = JSON.parse(unzip(archive, "document.json")) as {
  variables: { collections: Collection[]; variables: Variable[] };
};

/** A value, following aliases: a role points at a palette colour, which has one mode. */
function resolve(value: Value, seen = 0): Rgba | number {
  if (value.type !== "alias") return value.value as Rgba | number;
  assert.ok(seen < 8, "an alias chain ends");
  const target = variables.variables.find((v) => v.id === value.value);
  assert.ok(target, `alias ${String(value.value)} points at a variable`);
  return resolve(Object.values(target.values)[0], seen + 1);
}

const hex = ({ r, g, b }: Rgba) =>
  `#${[r, g, b].map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("").toUpperCase()}`;

function declared(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  const body = css.slice(start, css.indexOf("}", start));
  return new Map([...body.matchAll(/--([\w-]+):\s*(#[0-9A-Fa-f]{6})\s*;/g)].map(([, n, h]) => [n, h.toUpperCase()]));
}

function collection(name: string) {
  const found = variables.collections.find((c) => c.name === name);
  assert.ok(found, `the design file has the collection "${name}"`);
  return { ...found, variables: variables.variables.filter((v) => v.collection === found.id) };
}

describe("the design file", () => {
  const colour = collection("Agora colour");

  for (const [mode, selector] of [
    ["Light", ":root"],
    ["Dark", ".dark"],
  ] as const) {
    test(`its ${mode} colours are the ${selector} colours of globals.css, both ways`, () => {
      const modeId = colour.modes.find((m) => m.name === mode)?.id;
      assert.ok(modeId, `the colour collection has a ${mode} mode`);
      const inCss = declared(selector);
      const own = colour.variables.filter((v) => !v.name.startsWith("derived/"));
      for (const v of own) {
        assert.equal(hex(resolve(v.values[modeId]) as Rgba), inCss.get(v.name), `${v.name} (${mode})`);
      }
      const inFile = new Set(own.map((v) => v.name));
      for (const name of inCss.keys()) assert.ok(inFile.has(name), `${name} is in the design file`);
    });
  }

  test("every role points at the palette: ten colours a theme, no colour of its own", () => {
    const palette = collection("Agora palette");
    const ids = new Set(palette.variables.map((v) => v.id));
    for (const theme of ["light", "dark"]) {
      assert.equal(palette.variables.filter((v) => v.name.startsWith(`${theme}/`)).length, 10, theme);
    }
    for (const v of colour.variables.filter((x) => !x.name.startsWith("derived/"))) {
      for (const value of Object.values(v.values)) {
        assert.ok(value.type === "alias" && ids.has(String(value.value)), `${v.name} points at the palette`);
      }
    }
  });

  test("its radii are multiples of --radius, as in globals.css", () => {
    const base = Number(/--radius:\s*([\d.]+)rem/.exec(css)?.[1]) * 16;
    const radius = collection("Agora radius");
    const modeId = radius.modes[0].id;
    const px = (n: string) => {
      const found = radius.variables.find((v) => v.name === n);
      assert.ok(found, `${n} is in the design file`);
      return resolve(found.values[modeId]) as number;
    };
    assert.equal(px("radius"), base);
    for (const [, name, factor] of css.matchAll(/--(radius-\w+):\s*calc\(var\(--radius\) \* ([\d.]+)\)/g)) {
      assert.ok(Math.abs(px(name) - base * Number(factor)) < 0.01, `${name}`);
    }
    for (const [, name] of css.matchAll(/--(radius-\w+):\s*var\(--radius\)/g)) assert.equal(px(name), base, name);
  });
});
