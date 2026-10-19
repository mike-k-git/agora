# Privacy Policy

Version: 2026-10-20

Agora is a student project of 42 Berlin: a prototype for running votes in residential buildings. This version covers the prototype as it runs for the team and for the 42 evaluation, with test accounts and test data. It will be rewritten before the service opens to the public.

## Who is responsible

The Agora team: Eduardo, Mikhail, Matthias and Oleksandr, students at 42 Berlin.

Contact for anything about your data: contact@agora.example

## Please don't enter real personal data

This prototype is meant to be used with test data. Use an email address you are comfortable sharing with the team, and don't enter anyone else's personal data. The team may delete or reset all data at any time, without notice.

## What we store, and why

| What | Why | How long |
| --- | --- | --- |
| Your email address | To sign you in, and to send account emails (confirmation, password reset, invitations, data requests) | Until you delete your account |
| Your name, if you add one | To show who you are to the members of your building | Until you delete your account or change it |
| Your password | Stored only as a salted hash (Argon2id); nobody, including the team, can read it | Until you delete your account or change it |
| Your second-factor secret and recovery codes | For two-factor sign-in; the recovery codes are stored only as hashes | Until you delete your account |
| Your sessions | To keep you signed in | 60 minutes without activity in the browser; at most 30 days in total |
| Your memberships: building, unit, role (owner or tenant), start and end dates | To decide what you may see and on which motions your unit may vote | Kept as the building's history (see "Deleting your account") |
| Invitations sent to you: your email, the unit and the role | To let you join a building | Until used, revoked or expired (7 days) |
| Requests to create an organisation: its name and address | To let the platform operator approve them | Kept as the organisation's history |
| Motions, their status history and results | The building's record of what was decided | Kept as the building's history |
| Your unit's ballots (see "About your vote") | To count the vote and give your unit a receipt | Kept as the building's history |
| Technical logs of requests: time, address, URL, response | To keep the service running and secure | 14 days |

We never sell your data, show you advertising, or use analytics or tracking tools.

## About your vote

- **Votes belong to units, not to people.** A unit's ballot records the unit, the choice, its weight and a random value; it doesn't record which person of the unit cast it. If several people may vote for a unit, the latest ballot counts.
- **Before the seal, nobody sees a tally.** Results appear only after the motion is sealed, and then to every member of the building.
- **No admin sees how a unit voted.** The building's admins see who took part, not what anyone chose.
- **Your receipt** shows your unit's latest ballot and lets anyone on the unit check that it was counted in the final result.
- **What is public, and permanent.** When a vote opens and when it is sealed, a digital fingerprint (a hash) of the list of eligible units, of the ballots and of the result is written to a public blockchain (a local test chain during development, the Avalanche Fuji test network otherwise). These fingerprints contain no names, emails or choices, and they can't be removed. They let anyone check later that the recorded result wasn't changed.
- **What we can technically see.** The vote is counted on our server, which stores each unit's choice. The team, who run the server, could technically read it there; nothing in the application shows it to anyone. The blockchain proves that the result wasn't changed after the seal; it doesn't prove that the people running the server behaved honestly before it.

## Deleting your account

You can delete your account at any time from your settings, after confirming your password. We then remove your email address, name, password, second-factor secret, sessions and admin rights at once, and end your memberships. What stays, without your name or email: an internal account number, the dates of your memberships, and your unit's votes, because they belong to the unit and to the building's record. A record that your account was deleted is also kept, so that a delayed or restored copy of the data can't bring your identity back.

You can also download a copy of your data from your settings.

## Your rights

Under the GDPR you may ask us to show you your data, correct it, delete it, limit or object to its use, or give it to you in a readable format. Write to contact@agora.example. You may also complain to the Berlin data protection authority (Berliner Beauftragte für Datenschutz und Informationsfreiheit).

We process your data to provide the service you signed up for (GDPR Art. 6(1)(b)), and to keep it secure (our legitimate interest, Art. 6(1)(f)). We make no automated decisions about you.

## Cookies and browser storage

We use one cookie, `session`, which keeps you signed in. It can't be read by the page's scripts and is sent only to Agora. We also save your light or dark theme choice in your browser. There are no other cookies, and nothing from third parties.

## Who else sees your data

Nobody outside the team, apart from the public fingerprints on the blockchain described above. Fonts are served by Agora itself; the page loads nothing from other sites.

## Age

You must be at least 16 years old to create an account.

## Changes

If this policy changes, the new version is published here with a new date.
