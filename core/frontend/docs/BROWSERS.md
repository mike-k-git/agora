# Browser support

Chrome is required by the subject. The minor module "Support for additional
browsers" asks for full compatibility with at least two more.

| Browser | Engine | State |
|---|---|---|
| Chrome | Blink | Required. The reference for every check |
| Firefox | Gecko | Supported and checked |
| Brave | Blink, as Chrome | Supported and checked |
| Safari | WebKit | The engine is checked through Playwright's WebKit build. Safari itself on macOS is not checked yet |
| Edge | Blink, as Chrome | Not checked yet. To confirm who on the team has a Windows device with Edge |

Firefox and Brave are the two browsers we name for the module. The subject
counts browsers and lists "Firefox, Safari, Edge, etc.", and Edge shares
Chrome's engine as Brave does. Counted by engine instead, Brave adds nothing to
Chrome, and the second browser would have to be Safari. That is why the WebKit
run below stays in this document, and why a run in Safari on a Mac is the next
check to add.

Anyone can add a browser with [MANUAL-BROWSER-TEST.md](MANUAL-BROWSER-TEST.md):
the same steps, the same accounts and the same way to record the result.

## Versions

| Browser | Tested version | How |
|---|---|---|
| Chrome | Chromium 158 | Playwright, headless |
| Firefox | Firefox 159 | Playwright, headless |
| Brave | Brave 157 (Chromium 157) | Playwright driving the installed browser, headless |
| Safari | WebKit 27.2 | Playwright, headless, the engine of Safari 26 |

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
| Safari | not run | not run | |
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

## Known differences

These follow the browser and are not bugs:

- The date and time fields of a motion use the browser's own control. The
  separators, the calendar icon and the picker look different in each browser.
- The arrow of a native select differs slightly.
- Text is smoothed differently, so a line can be a few pixels longer or
  shorter. Long titles that are cut with an ellipsis are cut in every browser.
- Dates are written by the browser's own formatter: Safari writes
  "5 Jan 2027 at 10:00" where Chrome writes "5 Jan 2027, 10:00".
- When `/verify` cannot reach the blockchain node, Safari also logs the failed
  request in the console as an access control error. The page gives the same
  answer: "Unable to verify".
