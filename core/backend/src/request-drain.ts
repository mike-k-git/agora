import type { FastifyInstance, FastifyRequest } from "fastify";

/** Retain admitted request work even when the peer drops its socket. All Core
 * handlers must await their database work; detached work needs its own owner.
 */
export function registerRequestDrain(app: FastifyInstance): void {
  let closing = false;
  const active = new Set<Promise<void>>();
  const completions = new WeakMap<FastifyRequest, () => void>();
  function finish(request: FastifyRequest): void {
    completions.get(request)?.();
    completions.delete(request);
  }
  app.addHook("onRequest", async (request, reply) => {
    if (closing) return reply.code(503).send({ detail: "The service is shutting down." });
    const completion = Promise.withResolvers<void>();
    active.add(completion.promise);
    completions.set(request, () => { active.delete(completion.promise); completion.resolve(); });
  });
  app.addHook("onRoute", (route) => {
    const handler = route.handler;
    route.handler = async function (request, reply) {
      const completion = Promise.withResolvers<void>();
      active.add(completion.promise);
      try { return await handler.call(this, request, reply); }
      finally {
        active.delete(completion.promise);
        completion.resolve();
        // Socket close is not work completion. Only release an aborted handler
        // after its awaited database/service work has actually settled.
        if (reply.raw.destroyed) finish(request);
        else reply.raw.once("close", () => finish(request));
      }
    };
  });
  app.addHook("onResponse", async (request) => { finish(request); });
  app.addHook("onError", async (request) => { finish(request); });
  app.addHook("onSend", async (_request, reply, payload) => {
    if (closing) reply.header("connection", "close");
    return payload;
  });
  app.addHook("preClose", async () => {
    closing = true;
    while (active.size > 0) await Promise.all([...active]);
  });
}
