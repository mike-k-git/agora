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
    QueryClient.setQueryData(["motions", "detail", id], motion)
    <HydrationBoundary state={dehydrate(...)}>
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
   server skips the read and the browser's Route Handler refreshes as usual.
2. **The server's clock and zone never decide what the browser shows.** The server
   runs in UTC, the viewer rarely does. Until hydration, dates render in UTC and say
   so ("1 Dec 2026, 10:30 UTC"). After it, they switch to the viewer's zone and to
   relative phrases (`src/components/relative-time.tsx`). The ballot's "voting has
   closed" switch (`useHasPassed`) is false on the server for the same reason. Core
   refuses a late ballot by its own clock regardless.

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

- The motion list and the other signed-in screens still load their data in the
  browser. Their inputs (building, tab, filters) are chosen on the client.
- Search engines never see a motion. It sits behind a session, and robots.txt closes
  the app. Server rendering here is for speed, not for indexing.
- A token with less than a minute left means a browser-side load for that one view.
  The next page load renders on the server again.
