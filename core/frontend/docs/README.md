# Frontend documentation

Each document answers a different question.

| Read this | When you want to know |
|---|---|
| [RUNNING.md](./RUNNING.md) | **How to run it and what you should see.** Two modes, what works against a real Core, and the acceptance checklist. Read this first if something looks broken |
| [FRONTEND-ARCHITECTURE.md](./FRONTEND-ARCHITECTURE.md) | **How this app is built.** Structure, the BFF model, the request lifecycle, the access model, the conventions. Start here |
| [INTEGRATION-STATUS.md](./INTEGRATION-STATUS.md) | **What is wired to Core today, and what could go wrong.** Endpoint by endpoint, known limits, what each side does next |
| [BACKEND-CONTRACT.md](./BACKEND-CONTRACT.md) | **What this app needs from Core.** The rules every endpoint follows, and what is still owed |
| [SSR.md](./SSR.md) | **What the server renders, and how to show it.** Public pages, crawler files, the motion page, and the one rule that keeps a render from signing anyone out |
| [FORM-VALIDATION.md](./FORM-VALIDATION.md) | **What each form accepts, and whether Core agrees.** Field by field, on all three levels. |
| [DESIGN-SYSTEM.md](./DESIGN-SYSTEM.md) | **What every screen is built from.** Colour tokens with their contrast, type, icons, spacing, and the components with their variants |
| [BROWSERS.md](./BROWSERS.md) | **Which browsers are supported and tested.** Versions, checks and known engine differences |
| [MANUAL-BROWSER-TEST.md](./MANUAL-BROWSER-TEST.md) | **How to run the manual browser checklist.** Steps, seeded accounts and how to record results |

Accepted contracts owned by Core live with Core, and win over anything here:
`core/backend/docs/motion-frontend-handoff.md` for motions,
`core/backend/docs/resident-ballot-route-candidate.md` for ballots, and
`core/backend/docs/motion-result-receipt-contract.md` for results and receipts.

Everything here is written in English so the whole team can read it. All of them
are kept current by hand: if you change behaviour these describe, change them
in the same commit.
