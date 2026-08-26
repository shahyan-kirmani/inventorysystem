import fp from 'fastify-plugin';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PermissionCode } from '@inventory/shared';
import { verifyAccessToken } from '../lib/tokens';
import { ForbiddenError, UnauthenticatedError } from '../lib/errors';

export interface AuthenticatedUser {
  id: number;
  email: string;
  roles: string[];
  permissions: Set<string>;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthenticatedUser;
    /** Context every audit row and idempotency claim is stamped with. */
    auditContext: { userId: number | null; requestId: string; ip: string | null };
  }
  interface FastifyInstance {
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requirePermission: (
      code: PermissionCode,
    ) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

function bearerToken(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

export default fp(
  async (app) => {
    app.decorateRequest('user', undefined);
    // Assigned per request in the onRequest hook below; the placeholder only
    // reserves the property on the request prototype.
    app.decorateRequest(
      'auditContext',
      undefined as unknown as FastifyRequest['auditContext'],
    );

    app.addHook('onRequest', async (req) => {
      req.auditContext = { userId: null, requestId: req.id, ip: req.ip ?? null };
    });

    app.decorate('authenticate', async (req: FastifyRequest) => {
      const token = bearerToken(req);
      if (!token) throw new UnauthenticatedError();

      const claims = await verifyAccessToken(token);
      req.user = {
        id: Number(claims.sub),
        email: claims.email,
        roles: claims.roles,
        permissions: new Set(claims.permissions),
      };
      req.auditContext.userId = req.user.id;
    });

    /**
     * Hard rule 7: every endpoint has a permission check. Use as
     *   { preHandler: [app.authenticate, app.requirePermission(PERMISSIONS.STOCK_ADJUST)] }
     */
    app.decorate(
      'requirePermission',
      (code: PermissionCode) => async (req: FastifyRequest) => {
        if (!req.user) throw new UnauthenticatedError();
        if (!req.user.permissions.has(code)) {
          req.log.warn({ userId: req.user.id, required: code }, 'permission denied');
          throw new ForbiddenError(`Missing permission: ${code}`, { required: code });
        }
      },
    );
  },
  { name: 'auth' },
);
