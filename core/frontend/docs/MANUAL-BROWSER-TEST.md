# Manual browser test

One procedure for checking Agora in a browser, so that two people who test two
browsers get results that can be compared. It is the procedure behind
[BROWSERS.md](BROWSERS.md). Use it to add a browser, for example Safari on a
Mac or Edge on Windows, or to repeat a check after a large change.

A full pass takes about 40 minutes.

## The rule

Do each step in the browser under test and in Chrome beside it, with the same
account and the same data. A step passes on two conditions, and both must hold:

1. It gives the result in the step's column. This catches a fault that every
   browser shares: if Chrome gets it wrong too, the step still fails.
2. It gives the same result as in Chrome. This catches a fault of one browser.

Each step gets two marks, and each mark is either checked or not:

| Mark | Checked `[x]` when | Left unchecked `[ ]` when |
|---|---|---|
| Works | The step gives the result in its "Works" column, and the same result as in Chrome: the same action is possible, it ends the same way, and the same message or error appears | Something cannot be done, ends another way, or shows another message, in this browser or in both. Also when the console shows an error |
| Looks | The page matches the step's "Looks" column, and looks the same as in Chrome: the same layout, the same text, nothing cut off, overlapping or missing | Anything is placed, sized, cut or drawn otherwise, in this browser or in both |

One exception for "Looks". A control that the browser draws itself, such as a
date field, a select arrow or a file button, never looks the same in two
browsers. `BROWSERS.md` lists these under "Known differences". Check the mark
when that is the only difference, and name it in the note.

Every unchecked mark needs a note: what you did, what you expected, what Chrome
showed and what this browser showed. Add a screenshot, and the console message
if there is one. When Chrome gets it wrong too, say so: that is a bug of the
app, not of the browser, and it still blocks the step.

## Before you start

1. Write down the browser, its version, its engine and the operating system.
   The version is in the browser's "About" page.
2. Use a `main` that holds every feature the steps check. Step 9 needs the
   notifications page of #365, merged on 2026-11-14. Step 18 needs the
   deletion rule of #403, step 19 the server-rendered pages of #402. After a
   change to Core, rebuild the stack (`make dev-detach` builds the images first):
   ```sh
   git switch main && git pull
   git merge-base --is-ancestor bd8626a HEAD && echo "has #365"
   ```
3. Start the dev stack and fill it, from the repository root:
   ```sh
   make dev-detach
   make seed
   ```
   It answers at `https://localhost:8443`. The certificate is self-signed:
   accept it once in each browser.
4. Start the demo store for the steps that need data Core does not hold yet:
   ```sh
   cd core/frontend
   USE_MOCK_DATA=true npm run dev -- -p 3988
   ```
   It answers at `http://localhost:3988`.
5. Open the developer console in both browsers and keep it open.

Accounts:

| Stack | Account | Password | Role |
|---|---|---|---|
| Dev | `admin.sonnenhof@agora.test` | `12345678` | administrator of Sonnenhof 12 |
| Dev | `owner1.sonnenhof@agora.test` | `12345678` | owner of unit 1A |
| Demo | `admin@agora.test` | `demo1234` | administrator |
| Demo | `owner@agora.test` | `demo1234` | owner |

The dev accounts come from `make seed`, see `docs/OPERATIONS.md`.

## Steps

| # | Stack | Do | Works: check when | Looks: check when |
|---|---|---|---|---|
| 1 | Dev | Open `/`, `/privacy`, `/terms`, `/verify`. Scroll each. Switch the language to German, then Russian | Each page opens, and the text changes with the language | The footer stays at the bottom, and no text runs out of its column |
| 2 | Dev | `/register`: submit the empty form, then two different passwords. Switch the language | The form is refused both times. After the switch the errors are in the new language | Each error sits under its own field |
| 3 | Dev | `/login`: a wrong password | Core's refusal appears as a sentence, and the page stays | The message is inside the form, not over it |
| 4 | Dev | Sign in as the owner with the keyboard only: Tab between the fields, Enter. In Safari, Tab skips links unless Option-Tab is used | You land on the dashboard without using the mouse | The focus ring is visible on every field and on the button |
| 5 | Dev | Reload. Open a second tab on `/motions` | Still signed in, in both tabs | The page is complete after the reload, with no flash of the sign-in page |
| 6 | Dev | As the administrator: dashboard, Units, add a unit, open it, invite an owner, close the dialog with Escape | The unit and the invite are created. Escape closes the dialog, and focus returns to its button | The dialog is centred and fully inside the window |
| 7 | Dev | Motions: create a draft with both dates, save, edit, open the publication dialog and cancel | The draft saves, the edit saves, and the dialog cancels | The form is laid out as in Chrome. The date fields are a known difference |
| 8 | Dev | Open a published motion and reload | Title, dates and text are there at once | No loading state appears before them |
| 9 | Dev | As the owner: the bell, then Notifications. Open one notice, go back, wait ten seconds, reload | The notice leads to its motion and is still read after the reload | The bell shows its number, and a read notice loses its highlight |
| 10 | Dev | Settings: change the name and save. "Download my data". Open the account deletion dialog and cancel | The name is saved, a JSON file is saved, and the account is still there | The sections and both dialogs are laid out as in Chrome |
| 11 | Dev | In Russian: save an empty name in settings, and a motion without a title | Both are refused with a Russian error | The errors sit under their fields and are not cut |
| 12 | Demo | As the owner: dashboard, motions, proposals, bylaws, notifications, search | Every page opens and lists its records | The cards, badges and lists are laid out as in Chrome |
| 13 | Demo | Open motion `m-1`, choose the unit, cast a ballot, then change it | A confirmation appears each time, and the choice shown is the last one | The ballot panel is laid out as in Chrome |
| 14 | Demo | Motions, "Past": open a sealed motion | The result with its numbers is shown | The result block is laid out as in Chrome |
| 15 | Both | `/verify`: paste text that is not a receipt, then choose a file that is not a receipt. If you have a receipt file, paste it and then choose it | The same answer as Chrome at each step | The verdict is laid out as in Chrome. The file button is a known difference |
| 16 | Both | Narrow the window to 768 px and to 360 px, or use the responsive mode. Open the menu and close it | The menu opens and closes, and every link in it works | No sideways scroll, and nothing overlaps |
| 17 | Both | Read the console at the end | No errors | Not applicable: leave it out |
| 18 | Dev | As the administrator: Organization settings, the deletion section, in English and in Russian | The section states which buildings can be deleted. Sonnenhof 12 has residents, so the delete button is disabled and a sentence says why | The section is laid out as in Chrome, and the disabled button looks disabled |
| 19 | Dev | Turn JavaScript off (Safari 17 and later: Develop, Developer Settings, Disable JavaScript; Firefox: `about:config`, `javascript.enabled`). Reload the dashboard, Motions, Units, Settings. At 360 px, use the links under the header | Each page shows its content, with no loading placeholder, and the links open the pages | The pages are laid out as with JavaScript, without the dialogs and menus |

Steps 13 and 14 run in the demo store because the dev stack keeps voting
switched off, and only a stack with voting gives out receipts. On such a stack,
do steps 13 and 14 there, download the receipt of your unit from the sealed
motion, and use that file in step 15.

## Record the result

Copy this block, fill it, and post it as a comment on issue #333 or in the pull
request that updates `BROWSERS.md`. Put an `x` in the brackets for a checked
mark.

```
Browser:            (name and version)
Engine:             (Blink, Gecko or WebKit)
Operating system:
Date:
Commit of main:     (git rev-parse --short origin/main)
Stacks:             dev / demo / both

| #  | Works | Looks | Note |
|----|-------|-------|------|
| 1  | [ ]   | [ ]   |      |
| 2  | [ ]   | [ ]   |      |
| 3  | [ ]   | [ ]   |      |
| 4  | [ ]   | [ ]   |      |
| 5  | [ ]   | [ ]   |      |
| 6  | [ ]   | [ ]   |      |
| 7  | [ ]   | [ ]   |      |
| 8  | [ ]   | [ ]   |      |
| 9  | [ ]   | [ ]   |      |
| 10 | [ ]   | [ ]   |      |
| 11 | [ ]   | [ ]   |      |
| 12 | [ ]   | [ ]   |      |
| 13 | [ ]   | [ ]   |      |
| 14 | [ ]   | [ ]   |      |
| 15 | [ ]   | [ ]   |      |
| 16 | [ ]   | [ ]   |      |
| 17 | [ ]   | n/a   |      |
| 18 | [ ]   | [ ]   |      |
| 19 | [ ]   | [ ]   |      |

Unchecked marks: (one line each: the step, what was expected, what Chrome showed, what this browser showed)
```

Then update `BROWSERS.md`:

1. Add the browser to the first table and to "Versions".
2. Add a section "What was checked in …" with the date, the stacks and the
   steps.
3. Add a difference of a browser-drawn control that is not listed yet to
   "Known differences".

An unchecked mark gets a fix in `core/frontend`, or an issue when the fix is
not small. The browser is not listed as supported while a mark is unchecked.

## The automated runs

Firefox, WebKit and Brave in `BROWSERS.md` were run through Playwright with the
same steps: its own Firefox and WebKit builds, and the installed Brave through
`executablePath`. Those runs are headless and use a fresh profile each time.
They do not replace one manual pass in the real browser: extensions, a profile
in daily use and the native controls only show there.
