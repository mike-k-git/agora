# Privacy Policy

Version: 2026-11-30

Agora is a student project of 42 Berlin: a prototype for running votes in residential buildings. This version covers the prototype as it runs for the team and for the 42 evaluation, with test accounts and test data. It will be rewritten before the service opens to the public.

Parts of Agora are still being built. Anything marked "(not active yet)" describes how it will work once it is switched on; until then it doesn't happen.

## Who is responsible

The Agora team: Eduardo, Mikhail, Matthias and Oleksandr, students at 42 Berlin.

Contact for anything about your data: contact@agora.example

## Use made-up data only

This prototype may only hold test data. Use a made-up name and email address (for example `alice@agora.example`), and don't enter real personal data, yours or anyone else's. Accounts for real people open only with a public version of Agora, under a new version of this policy. The team may delete or reset all data at any time, without notice.

## What we store, and why

| What | Why | How long |
| --- | --- | --- |
| Your email address | To sign you in. Agora emails you after you download your data and after you delete your account. We will also send confirmation, password reset and invitation emails (not active yet). The admins of your building see your address in the list of units and on the page of your unit. In this prototype, every email goes to a test mailbox of the team and never reaches you | Until you delete your account (see Invitations). The test mailbox keeps the last 200 emails until the team replaces its container |
| Your first and last name, if you add them | To show your name to you in your account. Other members and the admins of your building don't see it | Until you delete your account or change it |
| Your password | Stored only as a salted hash (Argon2id); nobody, including the team, can read it | Until you delete your account or change it |
| Your second-factor secret and recovery codes (not active yet) | For two-factor sign-in; the recovery codes are stored only as hashes | Until you delete your account |
| Your sessions | To keep you signed in | 60 minutes without activity in the browser; at most 30 days in total |
| Your memberships: building, unit, role (owner or tenant), start and end dates | To decide what you may see and on which motions your unit may vote | Kept as the building's history (see "Deleting your account") |
| Invitations sent to you: your email, the unit and the role | To let you join a building; an invitation can be used for 7 days | Kept as the building's history, marked as used or revoked. When you delete your account, the invitations you used are deleted; an invitation you never used keeps your email address (write to us to have it removed, see "Your rights"). |
| Requests to create an organisation: its name and address | To let the platform operator approve them | Kept as the organisation's history, until the person who asked deletes their account |
| Motions, their status history and results, with the account numbers of the admins who created and published each motion | The building's record of what was decided | Kept as the building's history |
| Your unit's ballots (see "About your vote") | To count the vote and give your unit a receipt | Kept as the building's history |
| Who may vote for your unit on a motion: your account number and your unit | To accept your unit's ballot from you | Kept with the motion's record. The vote engine keeps its own copy of your account number. It removes the copy after you delete your account (not active yet, see "Deleting your account") |
| Notices about published motions, sent to each membership that may vote when the motion is published, and when you opened each one | To tell you about a new vote. The list of voters freezes later, when the vote opens, so a notice doesn't guarantee that you may vote | Kept as the building's history. When you delete your account, the times you opened them are removed |
| Technical logs of requests: time, IP address, URL, response, browser and referring page | To keep the service running and secure | Up to 14 days in the log store. The log file of each server container keeps them until the team removes or replaces the container |

We never sell your data, show you advertising, or use analytics or tracking tools.

## About your vote

- **Votes belong to units, not to people.** A unit's ballot records the unit, the choice, its weight, a random value and when it was cast; it doesn't record which person of the unit cast it. If several people may vote for a unit, the latest ballot counts.
- **Before the seal, nobody sees a tally.** Results appear only after the motion is sealed, and then to every member of the building.
- **The admin role never shows how a unit voted.** If you are an admin and also an owner or tenant, your owner or tenant role shows your own unit's receipt; your admin role shows nobody's choice.
- **Nobody is shown another unit's ballot.** The app doesn't show anyone whether another unit voted or how, and shows no totals before the seal. After the seal, the result shows the totals, including how many units voted. In a small building, or when no unit or every unit voted, those totals can still let members work out who took part, and sometimes how.
- **Your receipt** shows your unit's latest ballot and lets anyone who could vote for the unit on that motion check that it was counted in the final result.
- **What is public, and permanent.** When a vote opens and when it is sealed, a digital fingerprint (a hash) of the list of eligible units, of the ballots and of the result is written to a public blockchain (a local test chain during development, the Avalanche Fuji test network otherwise). These fingerprints contain no names, emails or choices, and they can't be removed. They let anyone check later that the recorded result wasn't changed.
- **What we can technically see.** The vote is counted on our server, which stores each unit's choice. The team, who run the server, could technically read it there; nothing in the application shows it to anyone outside the unit. The blockchain proves that the result wasn't changed after the seal; it doesn't prove that the people running the server behaved honestly before it.

## Deleting your account

You can delete your account at any time from your settings, after confirming your password. We then remove your email address, name, password, second-factor secret, sessions and admin rights at once, end your memberships, and delete the invitations you used and the requests to create an organisation that you sent. We also remove the times you opened notices, in your current and your ended memberships. The notices themselves stay. An invitation you never used keeps your email address (see the table above). In the same step, we record a request to the vote engine to remove its own link to your account. We send it only when the team switches the delivery on. The delivery is off in this prototype. Once it is on, it runs when the vote engine is reachable, so it can take a while (not active yet).

What stays: an internal account number, the dates of your memberships, the notices you received, the motions you could vote on, the motions you created or published as an admin, and your unit's votes, because they belong to the unit and to the building's record. These no longer name you, but together with your building and unit they may still identify you, so they remain personal data. A record that your account was deleted is also kept, so that a delayed or restored copy of the data can't bring your identity back. Deleting your account doesn't remove what was already written to technical logs.

You can also download a copy of your data from your settings.

## Your rights

Under the GDPR you may ask us to show you your data, correct it, delete it, limit or object to its use, or give it to you in a readable format. Write to contact@agora.example. You may also complain to the Berlin data protection authority (Berliner Beauftragte für Datenschutz und Informationsfreiheit).

We process your data to provide the service you signed up for (GDPR Art. 6(1)(b)), and to keep it secure (our legitimate interest, Art. 6(1)(f)). We make no automated decisions about you.

## Cookies and browser storage

We use three types of cookies. `session` keeps you signed in. `locale` holds the language you chose, for one year, and exists only if you choose one. `ballot-pass` lets an open ballot send your vote for 10 minutes. Each one belongs to one motion, and your browser sends it only with the ballots of that motion. Your browser can hold one for each open ballot. The page's scripts can't read any of them, and your browser sends them only to Agora. Your browser also keeps three things for Agora. It keeps your light or dark theme choice. It keeps the notices you opened until Agora accepts or rejects them. The open tab keeps each ballot it cast, with the choice, the time and a fingerprint of the ballot, until you close the tab, withdraw the ballot, sign out or delete your account. There are no other cookies, and nothing from third parties.

## Who else sees your data

Nobody outside the team, apart from the public fingerprints on the blockchain described above, and one case you start yourself: when you check a receipt on the test network, at `/verify` or with "Verify vote" on a sealed motion, your browser asks a public Avalanche server for the record of the motion in the Agora contract and for the transaction that wrote it. That server sees your IP address, the identifier of the motion and the hash of the transaction. The receipt file itself stays in your browser. Otherwise, fonts are served by Agora itself and the pages load nothing from other sites.

## Age

You must be at least 16 years old to create an account.

## Changes

If this policy changes, the new version is published here with a new date.
