# Manual browser test

One procedure for checking Agora in a browser, so that two people who test two
browsers get results that can be compared. It is the procedure behind
[BROWSERS.md](BROWSERS.md). Use it to add a browser, for example Safari on a
Mac or Edge on Windows, or to repeat a check after a large change.

A full pass takes about 40 minutes.

## The rule

Chrome is the reference. Do each step in the browser under test and in Chrome
beside it, with the same account and the same data. The step passes when both
behave the same. You do not judge whether the behaviour is right, only whether
it differs.

## Before you start

1. Write down the browser, its version, its engine and the operating system.
   The version is in the browser's "About" page.
2. Start the dev stack and fill it, from the repository root:
   ```sh
   make dev-detach
   make seed
   ```
   It answers at `https://localhost:8443`. The certificate is self-signed:
   accept it once in each browser.
3. Start the demo store for the steps that need data Core does not hold yet:
   ```sh
   cd core/frontend
   USE_MOCK_DATA=true npm run dev -- -p 3988
   ```
   It answers at `http://localhost:3988`.
4. Open the developer console in both browsers and keep it open.

Accounts:

| Stack | Account | Password | Role |
|---|---|---|---|
| Dev | `admin.sonnenhof@agora.test` | `12345678` | administrator of Sonnenhof 12 |
| Dev | `owner1.sonnenhof@agora.test` | `12345678` | owner of unit 1A |
| Demo | `admin@agora.test` | `demo1234` | administrator |
| Demo | `owner@agora.test` | `demo1234` | owner |

The dev accounts come from `make seed`, see `docs/OPERATIONS.md`.

## How to mark a step

| Mark | Meaning |
|---|---|
| ✅ | The same as in Chrome |
| ⚠️ | Different, and listed under "Known differences" in `BROWSERS.md`, or of the same kind: a native control that the browser draws itself |
| ❌ | Different in what the page does, shows or allows. Take a screenshot and copy the console message |

## Steps

| # | Stack | Do | Expect |
|---|---|---|---|
| 1 | Dev | Open `/`, `/privacy`, `/terms`, `/verify`. Scroll each. Switch the language to German, then Russian | The text follows the language. The footer stays at the bottom |
| 2 | Dev | `/register`: submit the empty form, then two different passwords. Switch the language | Errors under their fields. After the switch they are in the new language |
| 3 | Dev | `/login`: a wrong password | Core's refusal as a sentence. The page stays |
| 4 | Dev | Sign in as the owner with the keyboard only: Tab between the fields, Enter | Focus is visible at every step. You land on the dashboard |
| 5 | Dev | Reload. Open a second tab on `/motions` | Still signed in, in both tabs |
| 6 | Dev | As the administrator: dashboard, Units, add a unit, open it, invite an owner, close the dialog with Escape | The dialog closes and focus returns to its button |
| 7 | Dev | Motions: create a draft with both dates, save, edit, open the publication dialog and cancel | The date fields work. Saving gives no error |
| 8 | Dev | Open a published motion and reload | Title and dates are there at once, with no loading state |
| 9 | Dev | As the owner: the bell, then Notifications. Open one notice, go back, wait ten seconds, reload | The notice leads to its motion and is still read after the reload |
| 10 | Dev | Settings: change the name and save. "Download my data". Open the account deletion dialog and cancel | The name is saved. A JSON file is saved. The account is still there |
| 11 | Dev | In Russian: save an empty name in settings, and a motion without a title | Russian errors under the fields |
| 12 | Demo | As the owner: dashboard, motions, proposals, bylaws, notifications, search | Every page opens |
| 13 | Demo | Open motion `m-1`, choose the unit, cast a ballot, then change it | A confirmation each time |
| 14 | Demo | Motions, "Past": open a sealed motion | The result block, as in Chrome |
| 15 | Both | `/verify`: paste text that is not a receipt, then choose a file that is not a receipt. If you have a receipt file, paste it and then choose it | The same answer as Chrome at each step |
| 16 | Both | Narrow the window to 768 px and to 360 px, or use the responsive mode. Open the menu and close it | No sideways scroll. The menu opens and closes |
| 17 | Both | Read the console at the end | No errors |

Steps 13 and 14 run in the demo store because the dev stack keeps voting
switched off, and only a stack with voting gives out receipts. On such a stack,
do steps 13 and 14 there, download the receipt of your unit from the sealed
motion, and use that file in step 15.

## Record the result

Copy this block, fill it, and post it as a comment on issue #333 or in the pull
request that updates `BROWSERS.md`:

```
Browser:            (name and version)
Engine:             (Blink, Gecko or WebKit)
Operating system:
Date:
Commit of main:     (git rev-parse --short origin/main)
Stacks:             dev / demo / both

| #  | Result | Note |
|----|--------|------|
| 1  |        |      |
| 2  |        |      |
| …  |        |      |
| 17 |        |      |

Bugs: (one line each, with the step number)
```

Then update `BROWSERS.md`:

1. Add the browser to the first table and to "Versions".
2. Add a section "What was checked in …" with the date, the stacks and the
   steps.
3. Put a ⚠️ that is new under "Known differences".

A ❌ gets a fix in `core/frontend`, or an issue when the fix is not small. The
browser is not listed as supported while a ❌ is open.

## The automated runs

Firefox, WebKit and Brave in `BROWSERS.md` were run through Playwright with the
same steps: its own Firefox and WebKit builds, and the installed Brave through
`executablePath`. Those runs are headless and use a fresh profile each time.
They do not replace one manual pass in the real browser: extensions, a profile
in daily use and the native controls only show there.
