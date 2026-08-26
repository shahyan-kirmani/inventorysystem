import fp from 'fastify-plugin';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  claim,
  complete,
  fail,
  hashRequest,
  IdempotencyKeyRequiredError,
} from '../lib/idempotency';

declare module 'fastify' {
  interface FastifyInstance {
    /** Attach to every mutating route: { preHandler: [app.idempotent] }. */
    idempotent: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
  interface FastifyRequest {
    idempotencyRecordId?: number;
    idempotencyResponseBody?: unknown;
  }
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export default fp(
  async (app) => {
    app.decorateRequest('idempotencyRecordId', undefined);
    app.decorateRequest('idempotencyResponseBody', undefined);

    app.decorate('idempotent', async (req: FastifyRequest, reply: FastifyReply) => {
      if (!MUTATING.has(req.method)) return;

      const key = req.headers['idempotency-key'];
      if (typeof key !== 'string' || key.trim().length === 0) {
        throw new IdempotencyKeyRequiredError();
      }

      const result = await claim({
        key: key.trim(),
        method: req.method,
        path: req.routeOptions.url ?? req.url,
        userId: req.user?.id ?? null,
        requestHash: hashRequest(req.body),
      });

      if (result.kind === 'replay') {
        req.log.info({ key }, 'idempotent replay served from cache');
        // Short-circuit: the handler never runs, so nothing is re-executed.
        return reply
          .status(result.status)
          .header('Idempotent-Replay', 'true')
          .send(result.body);
      }

      req.idempotencyRecordId = result.id;
    });

    // Capture the serialised body so a replay can return it verbatim.
    app.addHook('onSend', async (req, _reply, payload) => {
      if (req.idempotencyRecordId === undefined) return payload;
      if (typeof payload === 'string') {
        try {
          req.idempotencyResponseBody = JSON.parse(payload);
        } catch {
          req.idempotencyResponseBody = payload;
        }
      }
      return payload;
    });

    // Record the outcome once the response is on the wire.
    app.addHook('onResponse', async (req, reply) => {
      const id = req.idempotencyRecordId;
      if (id === undefined) return;
      try {
        if (reply.statusCode < 400) {
          await complete(id, reply.statusCode, req.idempotencyResponseBody ?? null);
        } else {
          await fail(id);
        }
      } catch (err) {
        req.log.error({ err }, 'failed to finalise idempotency record');
      }
    });
  },
  { name: 'idempotency', dependencies: ['auth'] },
);
