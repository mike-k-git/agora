import { networkInterfaces } from "node:os";

import type { NextConfig } from "next";

/**
 * This machine's own LAN addresses, so the dev server can be opened from a
 * phone or a second computer.
 *
 * Next refuses cross-origin requests to `/_next/*` in development, and the
 * refusal is a `403` on the page's own script chunks. Nothing on screen says
 * so: the HTML still renders, so the page looks fine and is simply dead — a
 * form submits natively as a `GET` and every button does nothing.
 *
 * The addresses are read rather than written down because DHCP moves them, and
 * a stale literal here would fail in exactly the same silent way. Development
 * only — `allowedDevOrigins` has no effect on a production build.
 */
function localNetworkOrigins(): string[] {
  const networkOrigins = Object.values(networkInterfaces())
    .flat()
    .flatMap((address) =>
      address?.family === "IPv4" && !address.internal ? [address.address] : [],
    );

  return ["localhost", "127.0.0.1", ...networkOrigins];
}

const nextConfig: NextConfig = {
  /**
   * Emits `.next/standalone` — a server plus only the files tracing found it
   * needs. `Dockerfile.prod` copies that rather than the whole `node_modules`,
   * which is the difference between an image of a few hundred megabytes and
   * one comfortably over a gigabyte.
   */
  output: "standalone",

  /**
   * Without this, tracing walks up to the repository root — it finds a
   * workspace there — and the standalone output arrives nested under
   * `.next/standalone/core/frontend/`. The Docker build context is this
   * directory, so inside the image that prefix names nothing.
   */
  outputFileTracingRoot: __dirname,

  /**
   * The legal pages read their Markdown per request, in the request's language.
   * Tracing cannot follow a file name built at runtime, so it is named here.
   */
  outputFileTracingIncludes: {
    "/privacy": ["./content/legal/**"],
    "/terms": ["./content/legal/**"],
  },

  allowedDevOrigins: localNetworkOrigins(),

  /**
   * `next dev` logs every Server Action call with its arguments, and the login
   * and register actions take the password as one. The dev container's output
   * is shipped to Elasticsearch, so without this every password typed into a
   * form during development ends up in the log store. Development only — a
   * production build never logs these calls.
   */
  logging: { serverFunctions: false },
};

export default nextConfig;
