/**
 * No cookies at all, unless a test that needs a signed-in request sets
 * `globalThis.testCookies` to a `Map`.
 *
 * A test can hold one call: `globalThis.testCookiesHold` is asked on each call and
 * may answer a promise, which the store then waits for, as Next's own may.
 */
export function cookies() {
  const store = {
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
  const wait = globalThis.testCookiesHold?.();
  return wait ? wait.then(() => store) : store;
}

/** No request headers, unless a test sets `globalThis.testHeaders` to an object. */
export function headers() {
  return new Headers(globalThis.testHeaders ?? {});
}
