# Browser support

Chrome is required by the subject. The minor module "Support for additional
browsers" asks for full compatibility with at least two more.

| Browser | Engine | State |
|---|---|---|
| Chrome | Blink | Required. The reference for every check |
| Firefox | Gecko | Supported and checked |
| Brave | Blink, as Chrome | Supported and checked |
| Safari | WebKit | Supported and checked, by hand on macOS |
| Edge | Blink, as Chrome | Not checked yet. To confirm who on the team has a Windows device with Edge |

Firefox and Safari are the two browsers we name for the module: each runs its
own engine (Gecko and WebKit), so together with Chrome (Blink) every major
engine is covered. Brave is checked as well, for its Shields. Edge shares
Chrome's engine and adds nothing to the count.

Anyone can add a browser with [MANUAL-BROWSER-TEST.md](MANUAL-BROWSER-TEST.md):
the same steps, the same accounts and the same way to record the result.

## Versions

| Browser | Tested version | How |
|---|---|---|
| Chrome | Chromium 158 | Playwright, headless |
| Firefox | Firefox 159 | Playwright, headless |
| Brave | Brave 157 (Chromium 157) | Playwright driving the installed browser, headless |
| Safari | Safari 26.5 on macOS 26 | By hand, the dev stack and the demo store |
| WebKit | WebKit 27.2 | Playwright, headless, the engine of Safari 26 |

The stack sets the floor. Tailwind CSS v4 needs Chrome 111, Firefox 128 and
Safari 16.4 or newer. Older versions are not supported.

## Result

The two marks are those of [MANUAL-BROWSER-TEST.md](MANUAL-BROWSER-TEST.md):
"Works" is what the page does, "Looks" is how it is laid out. Each is checked
against the step's expected result and against Chrome.

| Browser | Works | Looks | Basis |
|---|---|---|---|
| Firefox 159 | [x] | [x] | Automated, dev stack and demo mode |
| Brave 157 | [x] | [x] | Automated, dev stack and demo mode |
| WebKit 27.2 | [x] | [x] | Automated, demo mode only |
| Safari 26.5 | [x] | [x] | By hand, dev stack and demo mode, after two fixes (see below) |
| Edge | not run | not run | |

In the automated runs "Looks" comes from a layout audit of every page and
dialog at 1280, 768 and 360 px: sideways overflow, overlapping elements and cut
text, compared with Chromium. No person compared the screens side by side. A
manual pass adds that.

## What was checked in Firefox

Against Chromium, on the dev stack through nginx and in demo mode, on 2026-11-06:

- Every page in English and German at 1280, 768 and 360 px, in the resident
  and the administrator panel, with every dialog the pages open.
- Sign-in, sign-up validation, Core's refusals, the language switcher, and each
  form's field errors, in German and Russian.
- Units: adding one, inviting an owner, the invite dialog with a long address.
- Motions: a draft with both dates, saved, edited, and its publication dialog.
  The motion form's field errors in Russian.
- The receipt check on `/verify`: a pasted receipt, an uploaded file and a file
  that is not a receipt. Both browsers give the same answer at every step.
- Keyboard: the tab order on sign-in, signing in without a mouse, a dialog that
  takes focus, closes on Escape and returns focus to its button.
- The console stays clean on the dev stack tour.

Nothing needed a fix.

## What was checked in WebKit, the engine of Safari

Against Chromium, in demo mode, on 2026-11-07, with the same checklist: the
public pages, both registration forms in English and German, sign-in by
keyboard, the resident and administrator panels, units and the invite dialog,
a motion draft with dates, its publication dialog, the settings form and the
account deletion dialog, the Russian field errors, `/verify` with a pasted
receipt, an uploaded file and a file that is not a receipt, and the pages at
768 and 360 px with the navigation menu.

Both engines give the same answer at every step. Nothing needed a fix.

## What was checked in Safari

By hand on a Mac, Safari 26.5 on macOS 26, against the dev stack through nginx
and the demo store, on 2026-11-26, with the steps of
[MANUAL-BROWSER-TEST.md](MANUAL-BROWSER-TEST.md):

- The public pages, `/privacy`, `/terms` and `/verify` in English, German and
  Russian; sign-in with a wrong password and by keyboard.
- As an owner: every page, a reload and a second tab. As the administrator: a
  unit added, an owner invited, and the invitation taken by a new account that
  registered through the link.
- Motions: the list and a motion, a reload with no loading state. In the demo
  store a ballot cast and changed, and a sealed motion's result.
- `/verify` with text and a file that are not a receipt.
- Deleting a building: refused, with the reason, for Sonnenhof 12 and Harbour
  Lane 7, which have or had residents; done for a new building with units and
  no residents.
- JavaScript off: the dashboard, Motions, Units and Settings show their
  content, and at 360 px the links under the header open the pages.
- 768 and 360 px, the menu opened and closed; the console at the end.

Two faults were found and fixed in this branch:

- **A hydration mismatch in every list with dates.** The server wrote
  "4 Dec 2026, 09:31 UTC", Safari "4 Dec 2026 at 09:31 UTC": engines join a
  date and a time with their own words. `formatDateTime` now formats the two
  apart and joins them itself, and a test that plays Safari's formatter holds
  it (`src/lib/format.ts`).
- **Focus rings cut off in the sidebar**, in every browser, found in Brave:
  the sidebar clips what overflows, so the wordmark's ring showed only its
  bottom edge and the links lost an edge. The rings are drawn inside the
  element now (`ring-inset`, `src/components/sidebar/`).

Not checked: a receipt. The dev stack runs with voting on now
(`docker-compose.dev.yml`), so it can be checked there.

Open, not a browser difference: right after a building is deleted, the
settings page asks once more for the building list before it leaves, and Core
answers 403. The console shows it; the page goes on to the welcome page.

## What was checked in Brave

Against Chromium, in demo mode, on 2026-11-13:

- Every page in English and German at 1280, 768 and 360 px, in the resident
  and the administrator panel, with every dialog the pages open. Both browsers
  report the same layout findings.
- The language switcher from English to German to Russian, the sign-up form's
  field errors, and signing in with the keyboard only.
- The motion list and a motion's page, opening a notification so it reads as
  read, and the account data download from settings.
- `/verify` with text that is not a receipt.
- A dialog that takes focus, closes on Escape and returns focus to its button.
- No sideways scroll at 360 px, and a clean console.

Both browsers give the same answer at every step. Nothing needed a fix.

On the dev stack through nginx and the WAF, on 2026-11-14, with a fresh profile
and the default Shields:

- Sign-in sets the session cookie. The session holds after a reload and in a
  second tab.
- The account data download from settings saves the file.
- `/verify` answers text that is not a receipt.
- The notifications page lists the notices.
- The language choice holds after a reload.
- The console stays clean, and Shields blocks no request of the app.

Both browsers give the same answer at every step.

Not checked: Brave with a profile in daily use, where Shields may be set
stricter than the default.

## Browser differences the app handles

Where browsers differ, and what the app does about it. Each row names the place
in the code, so it can be shown.

| Difference | Browsers | What the app does | Where |
|---|---|---|---|
| Cookies set by another site are blocked (Safari's Intelligent Tracking Prevention, Brave's Shields) | Safari, Brave, Firefox | The browser only ever talks to this app. Core's tokens live in this app's own httpOnly cookie, and the BFF calls Core server-side, so no cookie is ever third-party. The session cookie is `SameSite=Lax`, the ballot pass `SameSite=Strict` | `src/lib/auth/session.ts`, `src/lib/api/ballot-pass.ts`, `docs/FRONTEND-ARCHITECTURE.md` |
| Requests to other sites can be blocked (Brave's Shields) | Brave | The pages make no request to another site: the fonts are served by the app (`next/font`), and there is no analytics or CDN. The one exception is `/verify`, which reads the public chain node. Shields at the default blocked nothing (checked 14-11) | `src/app/layout.tsx`, `src/lib/receipt/chain.ts` |
| A preload hint that arrives after the stylesheet is reported as "preloaded but not used" | Firefox | No font is preloaded. The stylesheet loads each face a page draws, and the text shows in the fallback meanwhile (#375) | `src/app/layout.tsx` |
| The clear button of a search field sits against the border and ignores the padding | Safari, Chrome (WebKit and Blink) | The native button is hidden (`::-webkit-search-cancel-button`), and the app draws its own | `src/components/layout/app-header.tsx` |
| The mobile address bar changes the height of the screen | Safari on iOS, Chrome on Android | The app shell and the dialogs use the dynamic viewport unit (`dvh`), so nothing is hidden behind the bar | `src/components/layout/app-shell.tsx`, `src/components/ui/dialog.tsx` |
| The clipboard API exists only on HTTPS and `localhost` | All | The copy button calls `navigator.clipboard?.writeText`, so on plain HTTP it does nothing instead of failing. The invite link stays on screen as text to copy by hand | `src/components/units/resident-seat.tsx` |
| Not every browser supports every new CSS feature: the blur behind a dialog, a text box that grows with its text, balanced line breaks | Older Firefox and Safari | Each is an addition, never a requirement. The blur is applied only where `backdrop-filter` is supported; a text box keeps its minimum height and can be resized; text wraps as usual | `src/components/ui/dialog.tsx`, `src/components/ui/textarea.tsx`, `text-pretty` and `text-balance` in the pages |
| Dates and times are written by each browser's own formatter, and the server runs in UTC | All | Until the page is interactive, dates render in UTC and say so. Then they switch to the viewer's time zone. The server's clock never decides what the browser shows, so no browser sees a mismatch | `src/components/relative-time.tsx`, `src/lib/format.ts`, `docs/SSR.md` |
| A date and a time are joined with the engine's own words: Safari writes "4 Dec 2026 at 09:31", Chrome and Node "4 Dec 2026, 09:31" | Safari | The app formats the date and the time apart and joins them itself, so the server's text equals every browser's at hydration. Found in the Safari pass (2026-11-26) | `src/lib/format.ts`, `tests/unit/format.test.ts` |
| The oldest browsers lack features the styles are built on (cascade layers, `color-mix`, `@property`) | Safari before 16.4, Firefox before 128, Chrome before 111 | These are the supported minimum versions. They come from Tailwind CSS v4, which generates these features, and are stated in "Versions" above | `@import "tailwindcss"` in `src/app/globals.css`; `color-mix` in `src/components/ui/button.tsx` |
| The receipt check needs 64-bit integers and hashing in the browser | All | `BigInt` and the audited `@noble` libraries, written in plain JavaScript, so every engine computes the same bytes. No browser crypto API with gaps between engines | `src/lib/receipt/verify.ts` |

## Known differences

These follow the browser and are not bugs:

- The date and time fields of a motion use the browser's own control. The
  separators, the calendar icon and the picker look different in each browser.
- The arrow of a native select differs slightly.
- Text is smoothed differently, so a line can be a few pixels longer or
  shorter. Long titles that are cut with an ellipsis are cut in every browser.
- When `/verify` cannot reach the blockchain node, Safari also logs the failed
  request in the console as an access control error. The page gives the same
  answer: "Unable to verify".
- Safari moves Tab between fields and buttons only, and skips links, unless
  Settings, Advanced, "Press Tab to highlight each item" is on, or Option-Tab
  is used. Sidebar links and cards are links, so a plain Tab passes them by.
- With JavaScript off, the language and account menus in the header do not
  open: they are menus drawn by script. The pages, the links and the reading
  all work without it.
