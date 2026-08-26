import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  PERMISSIONS,
  costComponentTypeQuery,
  costHistoryQuery,
  createCostComponentTypeBody,
  createSupplierBody,
  createVariantCostBody,
  idParam,
  landedCostQuery,
  previewLandedCostBody,
  updateCostComponentTypeBody,
  updateSupplierBody,
  updateVariantCostBody,
} from '@inventory/shared';
import { parseBody, parseParams, parseQuery } from '../../lib/validate';
import * as service from './service';

/** HTTP only. Zod schema plus a permission on every route. */
export default async function costingRouter(app: FastifyInstance): Promise<void> {
  const read = [app.authenticate, app.requirePermission(PERMISSIONS.COST_READ)];
  const write = [app.authenticate, app.requirePermission(PERMISSIONS.COST_WRITE), app.idempotent];

  /* -------------------------------------------------------- component types */

  app.get('/component-types', { preHandler: read }, async (req) => {
    const query = parseQuery(costComponentTypeQuery, req.query);
    return service.listComponentTypes(query.includeInactive);
  });

  app.get('/component-types/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getComponentType(id);
  });

  app.post('/component-types', { preHandler: write }, async (req, reply) => {
    const body = parseBody(createCostComponentTypeBody, req.body);
    const created = await service.createComponentType(body, req.auditContext);
    return reply.status(201).send(created);
  });

  app.patch('/component-types/:id', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(updateCostComponentTypeBody, req.body);
    return service.updateComponentType(id, body, req.auditContext);
  });

  /* --------------------------------------------------------------- suppliers */

  const archiveQuery = z.object({
    includeArchived: z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .default(false)
      .transform((v) => v === true || v === 'true'),
  });

  app.get('/suppliers', { preHandler: read }, async (req) => {
    const query = parseQuery(archiveQuery, req.query);
    return service.listSuppliers(query.includeArchived);
  });

  app.get('/suppliers/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getSupplier(id);
  });

  app.post('/suppliers', { preHandler: write }, async (req, reply) => {
    const body = parseBody(createSupplierBody, req.body);
    const created = await service.createSupplier(body, req.auditContext);
    return reply.status(201).send(created);
  });

  app.patch('/suppliers/:id', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(updateSupplierBody, req.body);
    return service.updateSupplier(id, body, req.auditContext);
  });

  app.post('/suppliers/:id/archive', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.setSupplierArchived(id, true, req.auditContext);
  });

  app.post('/suppliers/:id/unarchive', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.setSupplierArchived(id, false, req.auditContext);
  });

  /* ------------------------------------------------------------- build-ups */

  app.post('/variant-costs', { preHandler: write }, async (req, reply) => {
    const body = parseBody(createVariantCostBody, req.body);
    const created = await service.createVariantCost(body, req.auditContext);
    return reply.status(201).send(created);
  });

  app.get('/variant-costs/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getVariantCost(id);
  });

  app.patch('/variant-costs/:id', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(updateVariantCostBody, req.body);
    return service.updateVariantCost(id, body, req.auditContext);
  });

  /* ---------------------------------------------------------------- calculate */

  /** Cost history for one variant, newest effective date first. */
  app.get('/variants/:id/cost-history', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const query = parseQuery(costHistoryQuery, req.query);
    return service.listCostHistory(id, query);
  });

  /** Landed cost alone — the planning number. */
  app.get('/variants/:id/landed-cost', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const query = parseQuery(landedCostQuery, req.query);
    return service.getLandedCost(id, query);
  });

  /**
   * Landed cost AND moving-average cost side by side. Separate fields, never
   * merged: `landed` is what a unit should cost to buy, `movingAverage` is what
   * the stock on hand actually cost.
   */
  app.get('/variants/:id/costing', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const query = parseQuery(landedCostQuery, req.query);
    return service.getVariantCostingSummary(id, query);
  });

  /** Ad-hoc calculation for the build-up editor; writes nothing. */
  app.post('/landed-cost/preview', { preHandler: read }, async (req) => {
    const body = parseBody(previewLandedCostBody, req.body);
    return service.previewLandedCost(body);
  });
}
