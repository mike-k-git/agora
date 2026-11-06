/**
 * No cookies at all, unless a test that needs a signed-in request sets
 * `globalThis.testCookies` to a `Map`.
 */
export function cookies() {
  return {
    get(name) {
      const value = globalThis.testCookies?.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set(name, value, options) {
      globalThis.testCookies?.set(name, value);
      globalThis.testCookieOptions?.set(name, options);
    },
    delete(name) {
      globalThis.testCookies?.delete(name);
    },
  };
}

/** No request headers, unless a test sets `globalThis.testHeaders` to an object. */
export function headers() {
  return new Headers(globalThis.testHeaders ?? {});
}
