import type { NextConfig } from "next";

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
};

export default nextConfig;
