# Design system

The parts every screen of Agora is built from: colours, type, icons, spacing and
components. For the minor module "Custom-made design system with reusable
components, including a proper color palette, typography, and icons (minimum 10
reusable components)".

A screen never sets a colour, a font or a radius of its own. It uses a token or
a component from this document. That keeps every screen consistent in two themes
and three languages, and a change made here changes every screen.

The gallery at `/components` shows the system on one page, in production too:
every colour token in both themes with what it is for, the contrast of each
text pair, the four faces and the type scale, the radii, the icons, and the
primitives in every variant and state: buttons, badges, cards, the form
fields, the states and a dialog. A switch on the page shows it light or dark.
It needs no session and holds no data, and it is kept out of search engines
(`noindex`). The shared app components, such as `RecordCard` and `OrgBadge`,
and the `NotBuiltState` are not in it: they are seen on the app's own pages,
the notifications page and the dashboard among them.

## The design file

`design/agora-design-system.figcraft` is the same system as a design file, for
designers. It opens in FigCraft, an open-source design tool (MIT or Apache-2.0),
and it can be exported to `.fig` for Figma or to a Penpot archive.

| Page | Holds |
|---|---|
| Cover | What the system is for, its rules, where the truth lives |
| Foundations | A palette of ten colours, each with a light and a dark value; the 28 roles of `globals.css`, grouped, each pointing at a palette colour in a Light and a Dark mode; the contrast of each pair; the four faces and the text styles; the radii; the icons; the layout and breakpoints |
| Components | Button, Badge, Card, Input, Switch, Tabs, Dialog, Dropdown menu, Skeleton, Spinner, Form field, Screen state, Record card and OrgBadge, with their variants and states: hover, focus, disabled and loading for Button, hover and focus for an interactive Card. A dark preview of the same instances |
| Lookbook | Motions at 1280, 768 and 390 px, a motion with its ballot, the phone with its menu open, and Sign in, built only from instances. The Dark copies are the same frames with the colour collection in its Dark mode. The frames are linked as a prototype with two flows, desktop and phone |
| Code map | Each component and token next to its file |
| Flows | The life of a motion, from draft to a verified receipt, and the resident's path through it on a desktop and on a phone |

The code stays the source of truth. The colour and radius variables were made
from `src/lib/design-tokens.ts`, and `tests/unit/design-file.test.ts` opens the
file and fails when a colour differs from `globals.css` in either theme, when a
token is missing on either side, when a role has a colour of its own instead of
a palette colour, or when a radius is no longer the multiple of
`--radius` that the CSS says. `derived/*` variables are the alpha mixes the
classes use, such as `bg-destructive/10`, and are not compared. `design/pdf/`
holds each page as a PDF, for reading without FigCraft.

## Colour

Tokens are CSS variables in `src/app/globals.css`, defined twice: `:root` for
the light theme and `.dark` for the dark one. Tailwind reads them through
`@theme inline`, so `bg-primary` or `text-muted-foreground` always means the
current theme's value. The theme follows the system setting and can be chosen
in the header (`components/layout/theme-toggle.tsx`).

The palette is our own: a warm paper background and a deep green, chosen for an
app about a shared building, where the screens should read as a calm document
rather than a dashboard.

| Token | Light | Dark | Used for |
|---|---|---|---|
| `background` | `#F8F6F0` | `#0E1512` | The page |
| `foreground` | `#1C2620` | `#E9E5D8` | Body text |
| `card` | `#FFFFFF` | `#16211B` | Cards, dialogs, menus |
| `primary` | `#1E7A4E` | `#34A66C` | The one main action of a screen, links, focus |
| `primary-foreground` | `#FFFFFF` | `#0E1512` | Text on `primary` |
| `secondary`, `muted` | `#EEEAE0` | `#1B2620` | Quiet surfaces: tabs, subtle cards |
| `muted-foreground` | `#5E6C63` | `#93A398` | Secondary text, hints, dates |
| `accent` | `#E6F0E9` | `#1A2B22` | An item that needs attention: an unread notice, the active menu entry |
| `destructive` | `#B23A2E` | `#E36255` | Deleting, errors |
| `warning` | `#9A6410` | `#D79733` | A state to watch: a vote closing soon |
| `warning-foreground` | `#FFFFFF` | `#0E1512` | Text on `warning` |
| `border`, `input` | `#E1DED2` | `#243128` | Lines and field borders |
| `ring` | `#1E7A4E` | `#34A66C` | The focus ring |

The same tokens are data in `src/lib/design-tokens.ts`, with what each is for.
A unit test (`tests/unit/design-tokens.test.ts`) reads `globals.css` and fails
when the two disagree, and fails when a text pair below drops under AA or the
focus ring under 3:1. The gallery computes its contrast table from that data.

Contrast, by the WCAG 2.1 formula. Every pair in this table passes AA for normal text (4.5:1):

| Pair | Light | Dark |
|---|---|---|
| `foreground` on `background` | 14.4 | 14.7 |
| `foreground` on `card` | 15.6 | 13.1 |
| `muted-foreground` on `background` | 5.1 | 7.0 |
| `muted-foreground` on `muted` | 4.6 | 5.9 |
| `primary-foreground` on `primary` | 5.3 | 6.0 |
| `primary` on `background` | 4.9 | 6.0 |
| `destructive` on `background` | 5.5 | 5.4 |
| `destructive` on `card` | 5.9 | 4.8 |
| `warning-foreground` on `warning` | 5.0 | 7.4 |

Borders (`border`, `input`) are 1.25:1 on the light background and 1.36:1 on
the dark one. They separate areas and carry no meaning: a field is identified by
its label and its fill, and its focus by the ring, which reaches 4.9:1 and 6.0:1.

## Type

Four faces, loaded with `next/font` in `src/app/layout.tsx`:

| Role | Face | Token | Used for |
|---|---|---|---|
| Interface | Plus Jakarta Sans | `font-sans`, `font-heading` | Everything by default |
| Cyrillic | Manrope | `--font-cyrillic` | Russian. Plus Jakarta Sans has no Cyrillic, so the stack falls through to Manrope, and a browser downloads it only for a page with Cyrillic letters |
| Document | Source Serif 4 | `font-doc` | The text of a motion and of a bylaw clause, and the difference view of an amendment: the parts that read as a legal document |
| Code | Geist Mono | `font-mono` | Invitation codes, receipt fields, identifiers |

Sizes follow Tailwind's scale. Headings use `font-heading font-semibold`: page
titles `text-2xl`, section titles `text-sm`. Body text is `text-sm`, hints and
dates `text-xs text-muted-foreground`. Long text uses `text-pretty`, and user
text that can hold long words uses `wrap-anywhere`.

## Icons

One set: Lucide (`lucide-react`). 66 icons across 46 files. Rules:

- An icon next to a label is decoration and carries `aria-hidden`.
- An icon alone in a button gets an `aria-label` on the button.
- Size comes from the parent: a button sizes its icon, elsewhere `size-4`.

## Shape and space

- Radius: one base, `--radius: 0.75rem`. `rounded-sm` to `rounded-4xl` are
  multiples of it, so a change of the base changes every corner.
- Spacing: Tailwind's 4 px scale. Inside a card `gap-3` or `gap-4`, between
  sections `gap-8`.
- Widths: a page sits in `PageContainer`. Reading pages use `max-w-3xl`.
- Breakpoints: every screen works from 360 px. The sidebar becomes a menu
  below `lg` (1024 px): a 256 px panel that slides in over a
  `bg-foreground/30` overlay. From `sm` (640 px) the page padding grows from
  `px-4 py-6` to `px-6 py-8`.
- Form text is `text-base` (16 px) below `md` and `text-sm` above, so iOS Safari
  does not zoom into a field on focus.
- Buttons: 32 px high by default (`h-8`, icon buttons `size-8`), 28 px for
  `sm`, 24 px for `xs`. None is below the 24 px that WCAG 2.2 asks of a target.

## Components

### Primitives: `src/components/ui/`

They know nothing about motions or buildings. They are built on Base UI
(`@base-ui/react`) for keyboard and focus behaviour, and styled with the tokens
above through `class-variance-authority`. The first versions came from the
shadcn registry (`components.json`, style `base-nova`). The variants listed
here are what the app uses, several of them added for it.

| Component | File | Variants and props |
|---|---|---|
| Button | `button.tsx` | `variant`: `default`, `outline`, `secondary`, `ghost`, `destructive`, `link`. `size`: `xs`, `sm`, `default`, `lg`, `icon`. `loading`: shows a spinner and disables the button |
| Badge | `badge.tsx` | `variant`: `default`, `secondary`, `destructive`, `outline`, `ghost`, `link` |
| Card | `card.tsx` | `variant`: `default`, `subtle`, `muted`, `accent`, `destructive`, `dashed`. `padding`: `none`, `sm`, `default`, `lg`. `interactive`: hover and focus for a card that is a link |
| Dialog | `dialog.tsx` | Title, description, footer, close. Takes focus, closes on Escape, returns focus to its trigger |
| Dropdown menu | `dropdown-menu.tsx` | Items, radio items (the language switcher), separators |
| Tabs | `tabs.tsx` | `variant`: `default`, `line` |
| Input, Textarea, Label | `input.tsx`, `textarea.tsx`, `label.tsx` | The field states: focus, invalid, disabled |
| Switch | `switch.tsx` | On and off, keyboard operable |
| Spinner | `spinner.tsx` | Used by `Button loading` and `LoadingState` |
| Skeleton | `skeleton.tsx` | A placeholder of the shape about to load |

### Forms: `src/components/ui/form-field.tsx`

Written for this app. One wrapper for every field, so that a label, a hint and
an error always sit in the same place and are wired to the field for screen
readers (`aria-describedby`, `aria-invalid`).

| Component | Does |
|---|---|
| `FormField` | Label, hint and error around any control |
| `FormInput`, `FormTextarea`, `FormSelect`, `FormCheckbox` | The field types, with `react-hook-form`'s `register` |
| `FormError` | The error of a whole form, announced to screen readers |

Field errors are dictionary entries, so they change with the language, also on
a form that already shows them. The rules are in `docs/FORM-VALIDATION.md`.

### Shared app components: `src/components/`

Written for this app, each used by at least two sections:

| Component | File | Does |
|---|---|---|
| `PageContainer`, `PageHeader`, `Section` | `page-header.tsx` | The frame of every page: width, title, description, actions, titled sections |
| `RecordCard` with `RecordMeta`, `RecordTitle`, `RecordBody`, `RecordNote`, `RecordFooter` | `record-card.tsx` | The card for one record: a motion, a notice, a proposal, a search result. The whole card can be a link. Its tone is a `Card` variant, `accent` for an unread notice |
| `LoadingState`, `EmptyState`, `ErrorState`, `NotBuiltState` | `states.tsx` | The four states of any list or page, the same everywhere. `ErrorState` offers a retry |
| `MotionStatusBadge`, `MotionTypeBadge`, `ClauseStatusBadge`, `NotificationTypeBadge`, `SearchTypeBadge` | `badges.tsx` | A status always has the same colour and the same words |
| `OrgBadge` | `org-badge.tsx` | Which building a record belongs to, when a list spans several |
| `DateTime`, `RelativeTime` | `relative-time.tsx` | Dates in the reader's language and time zone, without a mismatch between the server and the browser |

## Rules for a new screen

1. Colours, fonts and radii only through tokens. No hex value in a component.
2. A page starts with `PageContainer` and `PageHeader`.
3. A list shows `LoadingState`, `EmptyState` or `ErrorState` while it has no
   items.
4. A form uses the `Form*` components and gets its messages from the
   dictionary.
5. A new primitive goes to `ui/` only when it knows nothing about the domain.
   `src/components/README.md` says where every other file goes.
