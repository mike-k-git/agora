# Browser support

Chrome is required by the subject. Firefox and Safari are the two additional
browsers we support, for the minor module "Support for additional browsers".
Brave is checked as well. It is built on Chromium, so it shares Chrome's engine
and is not counted as one of the two.

## Versions

| Browser | Tested version | How |
|---|---|---|
| Chrome | Chromium 158 | Playwright, headless |
| Firefox | Firefox 159 | Playwright, headless |
| Safari | WebKit 27.2 | Playwright, headless, the engine of Safari 26 |
| Brave | Brave 157 | Playwright driving the installed browser, headless |

The stack sets the floor. Tailwind CSS v4 needs Chrome 111, Firefox 128 and
Safari 16.4 or newer. Older versions are not supported.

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

## What was checked in Safari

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

Not checked: Brave with its Shields against the dev stack through nginx. The
headless run uses a fresh profile on plain HTTP, where Shields has nothing to
block.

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

## Checklist for a browser

Run it on the dev stack, or in demo mode for the parts that need no Core.

1. `/`, `/privacy`, `/terms`, `/verify`: content, footer, the language switcher.
2. `/register`: submit empty, then with mismatched passwords. The errors appear
   under their fields. Switch the language: the errors follow.
3. `/login`: a wrong password gives Core's refusal. Then sign in.
4. Resident panel: dashboard, motions, a motion, proposals, bylaws, notifications,
   search, settings.
5. Administrator panel: units, add a unit, open it, invite an owner, close the
   dialog with Escape. Organization settings.
6. Motions: create a draft with both dates, edit it, open the publication dialog.
7. Settings: change the name and save. Open the account deletion dialog and
   cancel it.
8. `/verify`: paste a receipt, then upload the same file.
9. At 360 px wide: no sideways scroll, the menu opens and closes.
10. Keyboard only: tab through sign-in and one dialog. Focus is always visible.
11. The console has no errors.
