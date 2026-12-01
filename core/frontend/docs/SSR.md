# Server-side rendering

What the server renders before any JavaScript runs, why, and how to show it.
Module: "Server-Side Rendering (SSR) for improved performance and SEO" (minor), #334.

## What the server renders

| Where | What arrives in the first HTML | Why |
|---|---|---|
| Public pages: `/`, `/login`, `/register`, `/privacy`, `/terms`, `/verify` | The whole page, in the request's language. Server components only: `'use client'` is banned in `(marketing)/` | Search engines and link previews read it. The page is usable before the bundle loads |
| Every page | `<title>`, description, Open Graph (`og:title`, `og:url`, `og:locale`, `og:site_name`), all in the request's language | Link previews in chat apps and search results |
| `/robots.txt`, `/sitemap.xml` | Public pages may be indexed. The app, `/welcome`, `/join` and `/api` may not | A crawler that follows a link into the app only meets a sign-in |
| Signed-in layout | The session, read from the cookie and handed to the client tree | No page renders without an identity, and no round trip asks who the viewer is |
| A motion's page, `/motions/{id}` | Title, status, dates, text and, for an open motion, the ballot panel | The heaviest read of the app, and the one a resident opens from a notice. No loading state, no second request |
| Every other signed-in page | Its data, as the screen first shows it: see the table below | The page is complete without JavaScript, and the browser does not ask again for what the HTML already holds |

Absolute URLs in metadata, the sitemap and robots.txt start from the address the
browser used: `X-Forwarded-Host` and `X-Forwarded-Proto` from nginx, `Host` without it
(`src/lib/metadata.ts`).

## How the motion page works

```
GET /motions/{id}
  page.tsx (server)
    readMotionForRender(id)          src/lib/api/motion-render.ts
      session? token good for 60 s more?   no → null
      readMotion(viewer, id, { accessToken })   the same mapper the BFF route uses
      any failure → null
    (demo mode also prefetches motionShowroom via prefetchForRender)
    <RenderedQueries queries={…}>    src/components/rendered-queries.tsx
      QueryClient.setQueryData(["motions", "detail", id], motion)
      <HydrationBoundary state={dehydrate(queryClient)}>
        <MotionDetail motionId={id} />  client component, unchanged useQuery
```

`MotionDetail` reads the motion through TanStack Query as before. With the server's
copy in the cache it renders at once and does not ask again until the data is stale.
With no server copy it loads through `GET /api/motions/{id}`, with its own loading
and error states. So the server can only make the first paint fuller, never wrong.

### Two rules that keep it safe

1. **A render never refreshes the session.** Core rotates refresh credentials and
   revokes the whole family when one is spent twice. A render cannot write cookies, so
   a refresh there would spend the credential and lose its successor, and the
   browser's next request would sign the viewer out. `peekLiveAccessToken` reads the
   stored access token and returns it only with a minute or more left. Otherwise the
   server skips the read and the browser's Route Handler refreshes as usual. The
   signed-in pages run their reads inside `withRenderCredential`
   (`src/lib/auth/session.ts`). There, however deep the read, `upstreamAuth` and the
   auth provider hand out that token and nothing else, and `getUpstreamCredential`,
   the one function that refreshes, returns null before it reads the session. So no
   code path can refresh during a render, or use any token but the render's.
2. **The server's clock and zone never decide what the browser shows.** The server
   runs in UTC, the viewer rarely does. Until hydration, dates render in UTC and say
   so ("1 Dec 2026, 10:30 UTC"). After it, they switch to the viewer's zone and to
   relative phrases (`src/components/relative-time.tsx`). The ballot's "voting has
   closed" switch (`useHasPassed`) is false on the server for the same reason. Core
   refuses a late ballot by its own clock regardless.

## The signed-in pages

Each `page.tsx` under `(app)` is a server component. It names the queries its
screen reads first, `prefetchForRender` (`src/lib/api/render.ts`) answers them
with the same reads the Route Handlers run (`src/lib/api/reads.ts` and the
modules it sits beside), and `RenderedQueries` puts the answers in the query
cache. The screen itself is the client component next to the page
(`*-screen.tsx`), unchanged: its `useQuery` finds the data on the first render.

| Page | Read on the server | Only in the browser |
|---|---|---|
| Header of every page | The bell's unread count | |
| `/dashboard` | The building counts (admin panel); the summary (demo store) | |
| `/motions` | The first page of "Active" for the building in use | Other tabs, "Load more", the building chooser when every building is selected |
| `/motions/{id}/edit`, `/motions/new` | The draft; the proposal a motion starts from | Saving |
| `/bylaws`, `/bylaws/{id}` (demo store) | The clauses in force; one clause | Repealed clauses |
| `/proposals`, `/proposals/{id}` (demo store) | The open proposals; one proposal | Archived ones, reactions |
| `/units`, `/units/{id}` | The directory; one unit | Adding, inviting, deleting |
| `/notifications` | The first page | "Load more", marking read |
| `/settings` | Profile, access, the building requests | Saving, export, deletion |
| `/organization-settings` | The building's name and address | Saving, deletion |
| `/search?q=` (demo store) | The results | |
| `/welcome` | The building requests | Sending a request, claiming an invite |

Each read follows the two rules above, and runs only when the screen would ask
for it (the same `enabled` rule: a resident's dashboard does not read the
building counts). A read that fails is left out, and that one part of the page
loads in the browser as before, with its own loading and error states.

"(demo store)": the section has no Core endpoint and redirects to the dashboard
on a Core stack (`src/lib/demo-only.ts`).

Measured on 25-11-2026, on the dev stack as the owner and the administrator of
Sonnenhof 12, and in the demo store for the demo-only sections: every page answers
with its content and no loading state, the browser sends no `GET /api/...` on load,
and with JavaScript off a page shows 95 to 100% of the words it shows with
JavaScript on. What is missing is relative time ("10 days ago"), which waits for
the browser's clock (rule 2). At a desktop width the sidebar links work without
JavaScript.

## How to show it

On the dev stack (`https://localhost:8443`), signed in:

1. **Source of the page.** Open a motion, then *View page source* (Ctrl+U). The
   motion's title is in the `<h1>` of the HTML the server sent.
2. **JavaScript off.** In DevTools, *Disable JavaScript*, then reload a motion. Title,
   dates and text are still there. So are the public pages, in the browser's language.
3. **No second request.** DevTools *Network*, reload a motion: no
   `GET /api/motions/{id}` on load.
4. **Crawler files.** `curl -k https://localhost:8443/robots.txt` and
   `curl -k https://localhost:8443/sitemap.xml`.
5. **Link preview.** `curl -k -H 'Accept-Language: de' https://localhost:8443/login | grep og:`
   shows `og:locale` `de_DE` and the German title.

## Limits

- Only what a screen shows first is read on the server. A tab, a filter, "Load more"
  or a building chosen on the page loads in the browser.
- Dialogs, menus, tabs and every form submit need JavaScript. With it off, the
  content is readable and the links work.
- On a narrow screen the sidebar is a panel the menu button slides in, which is
  JavaScript. With it off, a row of the sidebar's links shows under the header
  instead (`NoScriptNav`, inside `<noscript>`, so a browser running JavaScript never
  shows it). The building and panel switchers are not in it. The layout holds at
  390 px.
- Search engines never see a motion. It sits behind a session, and robots.txt closes
  the app. Server rendering here is for speed, not for indexing.
- A token with less than a minute left means a browser-side load for that one view.
  The next page load renders on the server again.
