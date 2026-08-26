import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  PERMISSIONS,
  createFeeRuleBody,
  createFeeTypeBody,
  feeRuleQuery,
  idParam,
  updateFeeRuleBody,
  whatIfBody,
} from '@inventory/shared';
import { parseBody, parseParams, parseQuery } from '../../lib/validate';
import * as service from './service';

/** HTTP only. Zod schema plus a permission on every route. */
export default async function feesRouter(app: FastifyInstance): Promise<void> {
  const read = [app.authenticate, app.requirePermission(PERMISSIONS.FEE_READ)];
  const write = [app.authenticate, app.requirePermission(PERMISSIONS.FEE_WRITE), app.idempotent];

  /* --------------------------------------------------------------- fee types */

  const typeQuery = z.object({
    includeInactive: z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .default(false)
      .transform((v) => v === true || v === 'true'),
  });

  app.get('/fee-types', { preHandler: read }, async (req) => {
    const query = parseQuery(typeQuery, req.query);
    return service.listFeeTypes(query.includeInactive);
  });

  app.post('/fee-types', { preHandler: write }, async (req, reply) => {
    const body = parseBody(createFeeTypeBody, req.body);
    const created = await service.createFeeType(body, req.auditContext);
    return reply.status(201).send(created);
  });

  /* --------------------------------------------------------------- fee rules */

  app.get('/fee-rules', { preHandler: read }, async (req) =>
    service.listFeeRules(parseQuery(feeRuleQuery, req.query)),
  );

  app.get('/fee-rules/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getFeeRule(id);
  });

  app.post('/fee-rules', { preHandler: write }, async (req, reply) => {
    const body = parseBody(createFeeRuleBody, req.body);
    const created = await service.createFeeRule(body, req.auditContext);
    return reply.status(201).send(created);
  });

  /** Changes the rule going forward. Already-computed order_fees are untouched. */
  app.patch('/fee-rules/:id', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(updateFeeRuleBody, req.body);
    return service.updateFeeRule(id, body, req.auditContext);
  });

  /* -------------------------------------------------------------- order fees */

  const computeBody = z.object({
    /** Replace fees that were already frozen. For correcting a mistake. */
    recompute: z.boolean().default(false),
    asOf: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  });

  app.post(
    '/orders/:id/fees',
    { preHandler: [app.authenticate, app.requirePermission(PERMISSIONS.ORDER_WRITE), app.idempotent] },
    async (req, reply) => {
      const { id } = parseParams(idParam, req.params);
      const body = parseBody(computeBody, req.body ?? {});
      const payout = await service.computeOrderFees(id, body, req.auditContext);
      return reply.status(201).send(payout);
    },
  );

  /** The estimated payout breakdown, read straight from the frozen order_fees. */
  app.get(
    '/orders/:id/payout',
    { preHandler: [app.authenticate, app.requirePermission(PERMISSIONS.ORDER_READ)] },
    async (req) => {
      const { id } = parseParams(idParam, req.params);
      return service.getOrderPayout(id);
    },
  );

  /** What a hypothetical sale would actually net on each platform, after fees. */
  app.post('/what-if', { preHandler: read }, async (req) => {
    const body = parseBody(whatIfBody, req.body);
    return service.whatIf(body);
  });
}
