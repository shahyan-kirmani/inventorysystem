import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  PERMISSIONS,
  bulkPriceUpdateBody,
  createListingBody,
  createPlatformBody,
  idParam,
  listingQuery,
  platformQuery,
  updateListingBody,
  updatePlatformBody,
} from '@inventory/shared';
import { parseBody, parseParams, parseQuery } from '../../lib/validate';
import * as service from './service';

/** HTTP only. Zod schema plus a permission on every route. */
export default async function listingsRouter(app: FastifyInstance): Promise<void> {
  const read = [app.authenticate, app.requirePermission(PERMISSIONS.LISTING_READ)];
  const write = [
    app.authenticate,
    app.requirePermission(PERMISSIONS.LISTING_WRITE),
    app.idempotent,
  ];

  /* ---------------------------------------------------------------- platforms */

  app.get('/platforms', { preHandler: read }, async (req) => {
    const query = parseQuery(platformQuery, req.query);
    return service.listPlatforms(query.includeArchived);
  });

  app.get('/platforms/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getPlatform(id);
  });

  app.post('/platforms', { preHandler: write }, async (req, reply) => {
    const body = parseBody(createPlatformBody, req.body);
    const created = await service.createPlatform(body, req.auditContext);
    return reply.status(201).send(created);
  });

  app.patch('/platforms/:id', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(updatePlatformBody, req.body);
    return service.updatePlatform(id, body, req.auditContext);
  });

  app.post('/platforms/:id/archive', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.setPlatformArchived(id, true, req.auditContext);
  });

  app.post('/platforms/:id/unarchive', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.setPlatformArchived(id, false, req.auditContext);
  });

  /* ----------------------------------------------------------------- listings */

  app.get('/listings', { preHandler: read }, async (req) =>
    service.listListings(parseQuery(listingQuery, req.query)),
  );

  app.get('/listings/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getListing(id);
  });

  app.post('/listings', { preHandler: write }, async (req, reply) => {
    const body = parseBody(createListingBody, req.body);
    const created = await service.createListing(body, req.auditContext);
    return reply.status(201).send(created);
  });

  app.patch('/listings/:id', { preHandler: write }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(updateListingBody, req.body);
    return service.updateListing(id, body, req.auditContext);
  });

  /** Set or shift many prices at once. Pass dryRun to preview. */
  app.post('/listings/bulk-price', { preHandler: write }, async (req) => {
    const body = parseBody(bulkPriceUpdateBody, req.body);
    return service.bulkUpdatePrices(body, req.auditContext);
  });

  /**
   * The channel matrix: every platform this variant sells on, with the margin
   * each price earns against landed cost. Margins are before platform fees.
   */
  const matrixQuery = z.object({
    quantity: z.coerce.number().int().positive().max(1000000).optional(),
  });

  app.get('/variants/:id/channels', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const { quantity } = parseQuery(matrixQuery, req.query);
    return service.getChannelMatrix(id, quantity);
  });
}
