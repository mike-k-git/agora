import { getSafeErrorMetadata } from "./middleware/log-safety";

/** Application ownership of listeners, background admission and the borrowed pool.
 * stop() may only bound a wait. Every owner must also retain its actual drain.
 * No timeout here implies permission to disconnect a still-borrowed pool.
 */
export interface ApplicationBackgroundOwner {
  start(): void;
  stop(): Promise<unknown>;
  drain(): Promise<void | "settled" | "incomplete">;
}

export function createApplicationLifecycle(options: {
  http: { listen(): Promise<unknown>; close(): Promise<unknown> };
  database: { disconnect(): Promise<void> };
  owners: readonly ApplicationBackgroundOwner[];
  logger: { error(fields: object, message: string): void };
}) {
  // Bind once: caller mutation cannot replace an owner during shutdown.
  const owners = options.owners.map((owner) => ({
    start: owner.start.bind(owner), stop: owner.stop.bind(owner), drain: owner.drain.bind(owner),
  }));
  const listen = options.http.listen.bind(options.http);
  const close = options.http.close.bind(options.http);
  const disconnect = options.database.disconnect.bind(options.database);
  let stopped = false;
  let starting: Promise<void> | undefined;
  let listening: Promise<unknown> | undefined;
  let stopping: Promise<"closed" | "incomplete"> | undefined;
  function report(stage: string, error?: unknown): void {
    try { options.logger.error({ stage, ...getSafeErrorMetadata(error) }, "Core application lifecycle failed"); }
    catch { /* Diagnostic failure must not interrupt signalling or cleanup. */ }
  }
  function invoke<T>(action: () => Promise<T>): Promise<T> {
    try { return Promise.resolve(action()); } catch (error) { return Promise.reject(error); }
  }

  function shutdown(): Promise<"closed" | "incomplete"> {
    stopped = true;
    if (stopping) return stopping;
    const result = Promise.withResolvers<"closed" | "incomplete">();
    stopping = result.promise;
    // Signal every owner in this turn, before waiting for any promise.
    const stops = owners.map((owner) => invoke(owner.stop));
    const drains = owners.map((owner) => invoke(owner.drain));
    // A signal during listen must also close the eventual listener. Never start
    // workers after that signal. Close HTTP concurrently with background drain.
    const closing = listening
      ? listening.catch(() => undefined).then(() => close())
      : invoke(close);
    void (async () => {
      const outcomes = await Promise.allSettled([...stops, ...drains, closing]);
      let failed = false;
      for (const [index, outcome] of outcomes.entries()) {
        if (outcome.status === "rejected") {
          failed = true;
          report(index < stops.length ? "background-stop" : index < stops.length + drains.length ? "background-drain" : "http-close", outcome.reason);
        } else if (index >= stops.length && index < stops.length + drains.length && outcome.value === "incomplete") {
          failed = true;
          report("background-drain");
        }
      }
      if (failed) return "incomplete" as const;
      try { await disconnect(); }
      catch (error) { report("database", error); return "incomplete" as const; }
      return "closed" as const;
    })().then(result.resolve, result.reject);
    return stopping;
  }

  return Object.freeze({
    start(): Promise<void> {
      if (starting) return starting;
      starting = Promise.resolve().then(async () => {
        if (stopped) return;
        listening = invoke(listen);
        try {
          await listening;
          if (stopped) return;
          for (const owner of owners) {
            if (stopped) break;
            owner.start();
          }
        } catch (error) {
          report("startup", error);
          await shutdown();
          throw new Error("Core application startup failed");
        }
      });
      return starting;
    },
    shutdown,
  });
}
