# Components

## Where a file goes

There are exactly two reasons for a folder to exist here.

**A product domain** — a section of the app's navigation: `motions`, `bylaws`,
`proposals`, `units`, `organization`, `notifications`, `settings`, `receipt`,
`legal`, `auth`. The folder exists even when it holds one file. It is a slot
that matches a section of the product, so "where is the component about
proposals" has one answer, always.

**A technical layer** — `ui` (primitives that know nothing about the domain),
`layout` (the application shell), `sidebar` (navigation).

Nothing else. In particular there are **no folders named after a kind of
component** — no `cards/`, `forms/`, `widgets/`. The kind of a component is not
what you know when you go looking for it; the thing it is about is.

The root of `components/` holds only what is used across domain boundaries.
Every file there has at least two consumers from at least two different
domains. If something in the root grows a single owner, it belongs in that
owner's folder.

## Layers

Imports go down, never up:

```
ui/          primitives, no domain knowledge
  ↑
domain       knows about a motion or a clause, not about a page
  ↑
page section a piece of one specific route
```

A file under `ui/` that imports something domain-aware is a bug.

## Single-use components are fine

Several components have exactly one consumer. That is not a smell when the
component is an extracted section of a long page — `ballot-panel`,
`motion-result`, `resident-seat` and their neighbours exist so that
`components/motions/motion-detail.tsx` stays readable instead of growing to
600 lines (and `app/(app)/motions/[motionId]/page.tsx` stays a small server
wrapper). Reuse is one reason to pull something out; readability is another.

## shadcn: what is safe to regenerate

Most files under `ui/` came from the shadcn CLI (style `base-nova`, built on
Base UI — so `render={<Link/>}`, not `asChild`). Those can be regenerated.

**These two cannot:**

- `ui/button.tsx` — carries a `loading` prop that is not in the upstream
  component. Around thirty call sites depend on it.
- `ui/card.tsx` — rewritten from scratch. The upstream card uses
  `ring-1 ring-foreground/10` and a different spacing model; this one matches
  the panels the app actually draws, and roughly twenty call sites use its
  variants.

Running `npx shadcn add button` or `add card` will overwrite both and break the
build. If either needs to be re-pulled, diff it by hand.

`ui/form-field.tsx` and `ui/spinner.tsx` are ours and have no upstream at all.
