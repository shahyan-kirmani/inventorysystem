import type { FastifyInstance } from 'fastify';
import { PERMISSIONS, loginBody, registerBody } from '@inventory/shared';
import { env } from '../../config/env';
import { parseBody } from '../../lib/validate';
import { auditEvent } from '../../lib/audit';
import { UnauthenticatedError } from '../../lib/errors';
import * as service from './service';

const REFRESH_COOKIE = 'refresh_token';

/** HTTP only: parse, validate, call a service, map errors. No business logic. */
export default async function authRouter(app: FastifyInstance): Promise<void> {
  const cookieOptions = {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/api/auth',
  };

  app.post(
    '/register',
    { preHandler: [app.authenticate, app.requirePermission(PERMISSIONS.USER_WRITE), app.idempotent] },
    async (req, reply) => {
      const body = parseBody(registerBody, req.body);
      const user = await service.register(body, req.auditContext);
      return reply.status(201).send(user);
    },
  );

  /**
   * Login is the brute-force surface, so it is limited per IP far more tightly
   * than the global allowance. The limiter is disabled under test.
   */
  app.post(
    '/login',
    {
      config: {
        rateLimit: env.isTest
          ? false
          : { max: 10, timeWindow: '1 minute', keyGenerator: (req) => `login:${req.ip}` },
      },
    },
    async (req, reply) => {
    const body = parseBody(loginBody, req.body);
    const session = await service.login(body.email, body.password, {
      userAgent: req.headers['user-agent'] ?? null,
      ip: req.ip ?? null,
    });

    await auditEvent({
      entityType: 'session',
      action: 'create',
      entityId: session.auth.user.id,
      after: { email: session.auth.user.email },
      context: { ...req.auditContext, userId: session.auth.user.id },
    });

    return reply
      .setCookie(REFRESH_COOKIE, session.refreshToken, {
        ...cookieOptions,
        maxAge: session.refreshTokenMaxAgeSeconds,
      })
      .send(session.auth);
    },
  );

  app.post('/refresh', async (req, reply) => {
    const presented = req.cookies[REFRESH_COOKIE];
    if (!presented) throw new UnauthenticatedError('No refresh token cookie');

    const session = await service.refresh(presented, {
      userAgent: req.headers['user-agent'] ?? null,
      ip: req.ip ?? null,
    });

    return reply
      .setCookie(REFRESH_COOKIE, session.refreshToken, {
        ...cookieOptions,
        maxAge: session.refreshTokenMaxAgeSeconds,
      })
      .send(session.auth);
  });

  app.post('/logout', async (req, reply) => {
    const presented = req.cookies[REFRESH_COOKIE];
    await service.logout(presented);

    await auditEvent({
      entityType: 'session',
      action: 'delete',
      entityId: null,
      context: req.auditContext,
    });

    return reply.clearCookie(REFRESH_COOKIE, cookieOptions).status(204).send();
  });

  app.get('/me', { preHandler: [app.authenticate] }, async (req) => {
    return service.me(req.user!.id);
  });
}
