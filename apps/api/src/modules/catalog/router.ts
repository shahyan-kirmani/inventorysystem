import type { FastifyInstance } from 'fastify';
import {
  PERMISSIONS,
  barcodeSearchQuery,
  categoryQuery,
  createCategoryBody,
  createProductBody,
  createWarehouseBody,
  generateVariantsBody,
  idParam,
  importProductsBody,
  productQuery,
  updateCategoryBody,
  updateProductBody,
  updateVariantBody,
  updateWarehouseBody,
  variantInput,
  variantSearchQuery,
  warehouseQuery,
} from '@inventory/shared';
import { parseBody, parseParams, parseQuery } from '../../lib/validate';
import { attachmentFilename } from '../../lib/csv';
import { PRODUCT_IMPORT_TEMPLATE, importProducts } from './import.service';
import * as service from './service';

/**
 * HTTP only: parse, validate, call a service, map errors. No business logic and
 * no SQL. Every route carries a Zod schema and a requirePermission() check;
 * every mutation additionally goes through app.idempotent.
 */
export default async function catalogRouter(app: FastifyInstance): Promise<void> {
  const read = [app.authenticate, app.requirePermission(PERMISSIONS.CATALOG_READ)];
  const write = [app.authenticate, app.requirePermission(PERMISSIONS.CATALOG_WRITE)];
  const mutate = [...write, app.idempotent];

  /* ------------------------------------------------------------ categories */

  app.get('/categories', { preHandler: read }, async (req) => {
    const query = parseQuery(categoryQuery, req.query);
    return service.listCategoryTree(query.includeArchived);
  });

  app.get('/categories/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getCategory(id);
  });

  app.post('/categories', { preHandler: mutate }, async (req, reply) => {
    const body = parseBody(createCategoryBody, req.body);
    const category = await service.createCategory(body, req.auditContext);
    return reply.status(201).send(category);
  });

  app.patch('/categories/:id', { preHandler: mutate }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(updateCategoryBody, req.body);
    return service.updateCategoryDetails(id, body, req.auditContext);
  });

  app.post('/categories/:id/archive', { preHandler: mutate }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.setCategoryArchived(id, true, req.auditContext);
  });

  app.post('/categories/:id/unarchive', { preHandler: mutate }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.setCategoryArchived(id, false, req.auditContext);
  });

  /* ------------------------------------------------------------ warehouses */

  app.get('/warehouses', { preHandler: read }, async (req) => {
    const query = parseQuery(warehouseQuery, req.query);
    return service.listWarehouses(query.includeArchived);
  });

  app.get('/warehouses/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getWarehouse(id);
  });

  app.post('/warehouses', { preHandler: mutate }, async (req, reply) => {
    const body = parseBody(createWarehouseBody, req.body);
    const warehouse = await service.createWarehouse(body, req.auditContext);
    return reply.status(201).send(warehouse);
  });

  app.patch('/warehouses/:id', { preHandler: mutate }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(updateWarehouseBody, req.body);
    return service.updateWarehouseDetails(id, body, req.auditContext);
  });

  app.post('/warehouses/:id/archive', { preHandler: mutate }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.setWarehouseArchived(id, true, req.auditContext);
  });

  app.post('/warehouses/:id/unarchive', { preHandler: mutate }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.setWarehouseArchived(id, false, req.auditContext);
  });

  /* -------------------------------------------------------------- products */

  app.get('/products', { preHandler: read }, async (req) => {
    const query = parseQuery(productQuery, req.query);
    return service.listProducts(query);
  });

  app.get('/products/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getProduct(id);
  });

  app.post('/products', { preHandler: mutate }, async (req, reply) => {
    const body = parseBody(createProductBody, req.body);
    const product = await service.createProduct(body, req.auditContext);
    return reply.status(201).send(product);
  });

  app.patch('/products/:id', { preHandler: mutate }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(updateProductBody, req.body);
    return service.updateProductDetails(id, body, req.auditContext);
  });

  app.post('/products/:id/archive', { preHandler: mutate }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.setProductArchived(id, true, req.auditContext);
  });

  app.post('/products/:id/unarchive', { preHandler: mutate }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.setProductArchived(id, false, req.auditContext);
  });

  /* -------------------------------------------------------------- variants */

  app.get('/products/:id/variants', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const query = parseQuery(categoryQuery, req.query);
    return service.listVariants(id, query.includeArchived);
  });

  app.post('/products/:id/variants', { preHandler: mutate }, async (req, reply) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(variantInput, req.body);
    const variant = await service.addVariant(id, body, req.auditContext);
    return reply.status(201).send(variant);
  });

  app.post('/products/:id/variants/generate', { preHandler: mutate }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(generateVariantsBody, req.body);
    return service.generateVariants(id, body, req.auditContext);
  });

  app.get('/variants/:id', { preHandler: read }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.getVariant(id);
  });

  app.patch('/variants/:id', { preHandler: mutate }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    const body = parseBody(updateVariantBody, req.body);
    return service.updateVariantDetails(id, body, req.auditContext);
  });

  /**
   * The flat variant picker used by order entry and the stock forms.
   *
   * Stock quantities and listing prices are added only for callers who hold the
   * permission for each, so a warehouse operator sees quantities without prices
   * and a finance user sees prices without being handed stock they cannot act on.
   */
  app.get('/variants', { preHandler: read }, async (req) => {
    const query = parseQuery(variantSearchQuery, req.query);
    return service.searchVariants(query, {
      stock: req.user!.permissions.has(PERMISSIONS.STOCK_READ),
      listings: req.user!.permissions.has(PERMISSIONS.LISTING_READ),
    });
  });

  /* ---------------------------------------------------------- csv import */

  /** An empty file with the right headers, so nobody has to guess the format. */
  app.get('/products/import/template', { preHandler: read }, async (_req, reply) =>
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', attachmentFilename('product-import-template.csv'))
      .send(PRODUCT_IMPORT_TEMPLATE),
  );

  /**
   * All-or-nothing. `dryRun` validates and reports without writing; a run whose
   * result carries `errors` wrote nothing, and answers 200 rather than an error
   * status so the caller gets every bad row in one round trip.
   */
  app.post('/products/import', { preHandler: mutate }, async (req) => {
    const body = parseBody(importProductsBody, req.body);
    return importProducts(body, req.auditContext);
  });

  app.post('/variants/:id/archive', { preHandler: mutate }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.setVariantArchived(id, true, req.auditContext);
  });

  app.post('/variants/:id/unarchive', { preHandler: mutate }, async (req) => {
    const { id } = parseParams(idParam, req.params);
    return service.setVariantArchived(id, false, req.auditContext);
  });
}

/** Mounted at /api/search so the scanner endpoint reads as its own thing. */
export async function searchRouter(app: FastifyInstance): Promise<void> {
  app.get(
    '/barcode',
    { preHandler: [app.authenticate, app.requirePermission(PERMISSIONS.CATALOG_READ)] },
    async (req) => {
      const query = parseQuery(barcodeSearchQuery, req.query);
      return service.searchByBarcode(query.code, query.includeArchived);
    },
  );
}
