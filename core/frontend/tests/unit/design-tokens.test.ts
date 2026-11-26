import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  COLOR_TOKENS,
  NON_TEXT_PAIRS,
  TEXT_PAIRS,
  contrastRatio,
  tokenHex,
  type Theme,
} from "@/lib/design-tokens";

const css = readFileSync(new URL("../../src/app/globals.css", import.meta.url), "utf8");

/** The `--name: #RRGGBB` declarations of one block of `globals.css`. */
function declared(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `globals.css has a ${selector} block`);
  const body = css.slice(start, css.indexOf("}", start));
  return new Map(
    [...body.matchAll(/--([\w-]+):\s*(#[0-9A-Fa-f]{6})\s*;/g)].map(([, name, hex]) => [
      name,
      hex.toUpperCase(),
    ]),
  );
}

describe("the colour tokens", () => {
  for (const [theme, selector] of [
    ["light", ":root"],
    ["dark", ".dark"],
  ] as const) {
    test(`match globals.css in the ${theme} theme, both ways`, () => {
      const inCss = declared(selector);
      for (const token of COLOR_TOKENS) {
        assert.equal(inCss.get(token.name), token[theme].toUpperCase(), token.name);
      }
      const named = new Set(COLOR_TOKENS.map((token) => token.name));
      for (const name of inCss.keys()) assert.ok(named.has(name), `${name} is in the table`);
    });
  }

  for (const theme of ["light", "dark"] as Theme[]) {
    test(`every text pair reaches WCAG AA (4.5:1) in the ${theme} theme`, () => {
      for (const [text, surface] of TEXT_PAIRS) {
        const ratio = contrastRatio(tokenHex(text, theme), tokenHex(surface, theme));
        assert.ok(ratio >= 4.5, `${text} on ${surface}: ${ratio.toFixed(2)}`);
      }
    });

    test(`the focus ring reaches 3:1 in the ${theme} theme`, () => {
      for (const [shape, surface] of NON_TEXT_PAIRS) {
        const ratio = contrastRatio(tokenHex(shape, theme), tokenHex(surface, theme));
        assert.ok(ratio >= 3, `${shape} on ${surface}: ${ratio.toFixed(2)}`);
      }
    });
  }

  test("the contrast formula gives WCAG's own end points", () => {
    assert.equal(contrastRatio("#000000", "#FFFFFF"), 21);
    assert.equal(contrastRatio("#777777", "#777777"), 1);
  });

  test("an unknown token is an error, not a silent pass", () => {
    assert.throws(() => tokenHex("brand", "light"));
  });
});
