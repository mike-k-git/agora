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
    set(name, value) {
      globalThis.testCookies?.set(name, value);
    },
    delete(name) {
      globalThis.testCookies?.delete(name);
    },
  };
}

export function headers() {
  return new Headers();
}
