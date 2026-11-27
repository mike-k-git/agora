/**
 * The colour tokens of the design system, as data.
 *
 * `src/app/globals.css` is where the app reads them; this table is what the
 * gallery at `/components` shows and what the tests check. A test parses
 * `globals.css` and fails when the two disagree, so the table cannot drift from
 * the colours on screen.
 *
 * `role` says what a token is for, in the words a designer would use.
 */
export type ColorToken = {
  name: string;
  light: string;
  dark: string;
  role: string;
};

export const COLOR_TOKENS: readonly ColorToken[] = [
  { name: "background", light: "#F8F6F0", dark: "#0E1512", role: "The page. Warm paper in light, deep green-black in dark" },
  { name: "foreground", light: "#1C2620", dark: "#E9E5D8", role: "Body text" },
  { name: "card", light: "#FFFFFF", dark: "#16211B", role: "Panels that hold content" },
  { name: "card-foreground", light: "#1C2620", dark: "#E9E5D8", role: "Text on a panel" },
  { name: "popover", light: "#FFFFFF", dark: "#16211B", role: "Menus and dialogs" },
  { name: "popover-foreground", light: "#1C2620", dark: "#E9E5D8", role: "Text in a menu or dialog" },
  { name: "primary", light: "#1E7A4E", dark: "#34A66C", role: "The one action of a screen, links, focus" },
  { name: "primary-foreground", light: "#FFFFFF", dark: "#0E1512", role: "Text on a primary button" },
  { name: "secondary", light: "#EEEAE0", dark: "#1B2620", role: "Secondary buttons" },
  { name: "secondary-foreground", light: "#1C2620", dark: "#E9E5D8", role: "Text on a secondary button" },
  { name: "muted", light: "#EEEAE0", dark: "#1B2620", role: "Quiet surfaces: table heads, skeletons" },
  { name: "muted-foreground", light: "#5E6C63", dark: "#93A398", role: "Hints, metadata, timestamps" },
  { name: "accent", light: "#E6F0E9", dark: "#1A2B22", role: "Hover and the selected item" },
  { name: "accent-foreground", light: "#1C2620", dark: "#E9E5D8", role: "Text on an accent surface" },
  { name: "destructive", light: "#B23A2E", dark: "#E36255", role: "Deleting and errors, as text and outline" },
  { name: "warning", light: "#9A6410", dark: "#D79733", role: "Something needs attention, nothing is wrong yet" },
  { name: "warning-foreground", light: "#FFFFFF", dark: "#0E1512", role: "Text on a warning surface" },
  { name: "border", light: "#E1DED2", dark: "#243128", role: "Dividers and panel edges" },
  { name: "input", light: "#E1DED2", dark: "#243128", role: "Edges of form fields" },
  { name: "ring", light: "#1E7A4E", dark: "#34A66C", role: "The focus ring" },
  { name: "sidebar", light: "#F8F6F0", dark: "#16211B", role: "The navigation column" },
  { name: "sidebar-foreground", light: "#1C2620", dark: "#E9E5D8", role: "Navigation text" },
  { name: "sidebar-primary", light: "#1E7A4E", dark: "#34A66C", role: "Primary action in the navigation" },
  { name: "sidebar-primary-foreground", light: "#FFFFFF", dark: "#0E1512", role: "Text on it" },
  { name: "sidebar-accent", light: "#E6F0E9", dark: "#1A2B22", role: "The current page in the navigation" },
  { name: "sidebar-accent-foreground", light: "#1C2620", dark: "#E9E5D8", role: "Its text" },
  { name: "sidebar-border", light: "#E1DED2", dark: "#243128", role: "The navigation's edge" },
  { name: "sidebar-ring", light: "#1E7A4E", dark: "#34A66C", role: "Focus in the navigation" },
];

/**
 * Text on a surface, as the screens use them. Each must reach WCAG AA for normal
 * text, 4.5:1, in both themes; the tests hold it to that.
 */
export const TEXT_PAIRS: readonly (readonly [text: string, surface: string])[] = [
  ["foreground", "background"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["primary-foreground", "primary"],
  ["secondary-foreground", "secondary"],
  ["muted-foreground", "muted"],
  ["muted-foreground", "background"],
  ["muted-foreground", "card"],
  ["accent-foreground", "accent"],
  ["primary", "background"],
  ["primary", "card"],
  ["destructive", "background"],
  ["destructive", "card"],
  ["warning-foreground", "warning"],
  ["sidebar-foreground", "sidebar"],
  ["sidebar-accent-foreground", "sidebar-accent"],
];

/** Shapes that are not text but must be seen: WCAG 1.4.11 asks 3:1. */
export const NON_TEXT_PAIRS: readonly (readonly [shape: string, surface: string])[] = [
  ["ring", "background"],
  ["ring", "card"],
];

export type Theme = "light" | "dark";

export function tokenHex(name: string, theme: Theme): string {
  const token = COLOR_TOKENS.find((candidate) => candidate.name === name);
  if (!token) throw new Error(`No colour token named ${name}.`);
  return token[theme];
}

/** Relative luminance of an sRGB colour, as WCAG 2 defines it. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio of two `#RRGGBB` colours, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}
