import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { env } from './config/env';
import { registerErrorHandler } from './lib/error-handler';
import { initErrorReporting } from './lib/error-reporting';
import authPlugin from './plugins/auth';
import idempotencyPlugin from './plugins/idempotency';
import authRouter from './modules/auth/router';
import adminRouter from './modules/admin/router';
import catalogRouter, { searchRouter } from './modules/catalog/router';
import inventoryRouter from './modules/inventory/router';
import costingRouter from './modules/costing/router';
import purchasingRouter from './modules/purchasing/router';
import listingsRouter from './modules/listings/router';
import ordersRouter from './modules/orders/router';
import feesRouter from './modules/fees/router';
import settlementRouter from './modules/settlement/router';
import reportingRouter from './modules/reporting/router';
import healthRouter from './modules/health/router';

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: env.isTest ? 'silent' : env.LOG_LEVEL,
      transport:
        env.NODE_ENV === 'development'
          ? { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } }
          : undefined,
    },
    // Structured logging keys every line to a request id, which also lands on
    // audit rows and error responses so a report can be traced end to end.
    genReqId: (req) => (req.headers['x-request-id'] as string) ?? randomUUID(),
    requestIdHeader: 'x-request-id',
    // Request logging is left on; the logger is 'silent' under test anyway, and
    // the disableRequestLogging option is deprecated in Fastify 5.
    trustProxy: true,
  });

  await app.register(helmet, { contentSecurityPolicy: false });

  /**
   * Rate limiting. Generous globally so ordinary use is never throttled, and
   * disabled under test so the suite's parallel bursts are not mistaken for an
   * attack. Login is limited far more tightly in the auth router — that is the
   * brute-force surface.
   */
  await app.register(rateLimit, {
    max: env.isTest ? 100_000 : 600,
    timeWindow: '1 minute',
    // Authenticated callers are limited per user; anonymous ones per IP.
    keyGenerator: (req) => (req.user ? `user:${req.user.id}` : `ip:${req.ip}`),
  });
  await app.register(cors, { origin: env.WEB_ORIGIN, credentials: true });
  await app.register(cookie, { secret: env.COOKIE_SECRET });

  await app.register(authPlugin);
  await app.register(idempotencyPlugin);

  await initErrorReporting(app);
  registerErrorHandler(app);

  await app.register(healthRouter);
  await app.register(authRouter, { prefix: '/api/auth' });
  await app.register(adminRouter, { prefix: '/api/admin' });
  await app.register(catalogRouter, { prefix: '/api/catalog' });
  await app.register(inventoryRouter, { prefix: '/api/inventory' });
  await app.register(costingRouter, { prefix: '/api/costing' });
  await app.register(purchasingRouter, { prefix: '/api/purchasing' });
  await app.register(listingsRouter, { prefix: '/api/sales' });
  await app.register(ordersRouter, { prefix: '/api' });
  await app.register(feesRouter, { prefix: '/api' });
  await app.register(settlementRouter, { prefix: '/api' });
  await app.register(reportingRouter, { prefix: '/api' });
  await app.register(searchRouter, { prefix: '/api/search' });

  return app;
}
