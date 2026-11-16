import { readFileSync } from "node:fs";

const DOC = new URL("../../../backend/docs/motion-result-receipt-contract.md", import.meta.url);

export function coreExample(heading: string): unknown {
  const lines = readFileSync(DOC, "utf8").split("\n");
  const start = lines.indexOf(heading);
  if (start === -1) throw new Error(`heading not found: ${heading}`);
  let open = -1;
  for (let i = start + 1; i <= lines.length - 1; i++) {
    if (lines[i].startsWith("## ")) break;
    if (lines[i] === "```json") {
      open = i;
      break;
    }
  }
  if (open === -1) {
    throw new Error(`no JSON block under ${heading}`);
  }
  const close = lines.indexOf("```", open + 1);
  if (close === -1) {
    throw new Error(`unclosed JSON block under ${heading}`);
  }
  return JSON.parse(lines.slice(open + 1, close).join("\n"));
}
