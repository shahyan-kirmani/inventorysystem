import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  PERMISSIONS,
  auditLogQuery,
  idParam,
  jobQuery,
  paginationQuery,
  setUserRolesBody,
} from '@inventory/shared';
import { parseBody, parseParams, parseQuery } from '../../lib/validate';
import * as authService from '../auth/service';
import * as service from './service';

const userListQuery = paginationQuery.extend({ search: z.string().trim().min(1).optional() });
const setActiveBody = z.object({ isActive: z.boolean() });

export default async function adminRouter(app: FastifyInstance): Promise<void> {
  app.get(
    '/users',
    { preHandler: [app.authenticate, app.requirePermission(PERMISSIONS.USER_READ)] },
    async (req) => service.listUsers(parseQuery(userListQuery, req.query)),
  );

  app.patch(
    '/users/:id/active',
    {
      preHandler: [
        app.authenticate,
        app.requirePermission(PERMISSIONS.USER_WRITE),
        app.idempotent,
      ],
    },
    async (req) => {
      const { id } = parseParams(idParam, req.params);
      const { isActive } = parseBody(setActiveBody, req.body);
      return authService.setActive(id, isActive, req.auditContext);
    },
  );

  /**
   * Replaces a user's roles. Guarded so the last active administrator cannot be
   * demoted, and revokes their sessions so the change takes effect immediately
   * rather than when their access token happens to expire.
   */
  app.put(
    '/users/:id/roles',
    {
      preHandler: [
        app.authenticate,
        app.requirePermission(PERMISSIONS.ROLE_MANAGE),
        app.idempotent,
      ],
    },
    async (req) => {
      const { id } = parseParams(idParam, req.params);
      const body = parseBody(setUserRolesBody, req.body);
      return authService.setRoles(id, body, req.auditContext);
    },
  );

  /** The role catalogue and what each role can do, for the assignment screen. */
  app.get(
    '/roles',
    { preHandler: [app.authenticate, app.requirePermission(PERMISSIONS.USER_READ)] },
    async () => authService.listRoles(),
  );

  app.get(
    '/audit-logs',
    { preHandler: [app.authenticate, app.requirePermission(PERMISSIONS.AUDIT_READ)] },
    async (req) => service.listAuditLogs(parseQuery(auditLogQuery, req.query)),
  );

  app.get(
    '/jobs',
    { preHandler: [app.authenticate, app.requirePermission(PERMISSIONS.JOB_READ)] },
    async (req) => service.listJobs(parseQuery(jobQuery, req.query)),
  );
}
