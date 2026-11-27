# Design file

`agora-design-system.figcraft` is Agora's design system as a design file. `docs/DESIGN-SYSTEM.md` describes the system; this folder holds the file.

- **Open:** FigCraft 0.18.1 or later (<https://github.com/storytold/figcraft>, MIT or Apache-2.0). File ▸ Export can write `.fig` for Figma (experimental) or a Penpot archive.
- **Read without FigCraft:** `pdf/`, one PDF per page.
- **Check against the code:** `npm test` runs `tests/unit/design-file.test.ts`. It fails when a colour or radius variable differs from `src/app/globals.css`.

Fonts: Plus Jakarta Sans, Manrope, Source Serif 4 and Geist Mono, all from Google Fonts. Without them FigCraft shows a fallback face and keeps the names.
