import { closeDb, db } from './client';
import { seedAdminUser, seedRbac } from './seed-fns';
import * as catalogService from '../modules/catalog/service';
import * as costingService from '../modules/costing/service';
import * as inventoryService from '../modules/inventory/service';
import * as listingsService from '../modules/listings/service';
import * as ordersService from '../modules/orders/service';
import * as dispatchService from '../modules/orders/dispatch.service';
import * as feesService from '../modules/fees/service';
import * as purchasingService from '../modules/purchasing/service';

/**
 * Demo data for a machine somebody is about to look at: a small but COMPLETE
 * business, exercising every phase end to end.
 *
 * Everything goes through the services, so the demo data obeys exactly the same
 * rules as real data — stock moves through applyMovements, COGS is snapshotted
 * at dispatch, fees are frozen into order_fees. Seeding by raw INSERT would
 * produce a database that could never have occurred.
 *
 *   pnpm db:seed:demo
 */

async function main(): Promise<void> {
  console.log('Seeding demo data...');

  await seedRbac(db);
  const admin = await seedAdminUser(db);
  const ctx = { userId: admin.id, requestId: 'seed-demo', ip: null };

  /* --------------------------------------------------------------- catalog */

  const clothing = await catalogService.createCategory(
    { name: 'Clothing', parentId: null, sortOrder: 1 },
    ctx,
  );
  const socks = await catalogService.createCategory(
    { name: 'Socks', parentId: clothing.id, sortOrder: 1 },
    ctx,
  );

  const main = await catalogService.createWarehouse(
    { code: 'MAIN', name: 'Main warehouse', city: 'Manchester', country: 'GB', isDefault: true },
    ctx,
  );
  const overflow = await catalogService.createWarehouse(
    { code: 'OVERFLOW', name: 'Overflow unit', city: 'Manchester', country: 'GB', isDefault: false },
    ctx,
  );

  const merino = await catalogService.createProduct(
    {
      name: 'Merino Wool Socks',
      skuPrefix: 'SOCKS',
      categoryId: socks.id,
      brand: 'Highland',
      description: 'Mid-weight merino, cushioned sole.',
      variants: [],
    },
    ctx,
  );

  await catalogService.generateVariants(
    merino.id,
    {
      axes: [
        { name: 'Colour', values: ['Charcoal', 'Navy', 'Oatmeal'] },
        { name: 'Size', values: ['S', 'M', 'L'] },
      ],
      dryRun: false,
    },
    ctx,
  );

  const product = await catalogService.getProduct(merino.id);
  // The default attribute-less variant created with the product is not for sale.
  const variants = product.variants.filter(
    (v) => v.attributes && Object.keys(v.attributes).length > 0,
  );
  const hero = variants[0]!;

  /* --------------------------------------------------------------- costing */

  const supplier = await costingService.createSupplier(
    { code: 'ACME', name: 'Acme Mills', currency: 'GBP', leadTimeDays: 21 },
    ctx,
  );

  const packaging = await costingService.createComponentType(
    { code: 'PACKAGING', name: 'Packaging', allocation: 'per_unit', sortOrder: 1 },
    ctx,
  );
  const freight = await costingService.createComponentType(
    { code: 'FREIGHT', name: 'Inbound freight', allocation: 'per_order', sortOrder: 2 },
    ctx,
  );
  const duty = await costingService.createComponentType(
    { code: 'DUTY', name: 'Import duty', allocation: 'percent_of_supplier', sortOrder: 3 },
    ctx,
  );

  for (const variant of variants) {
    await costingService.createVariantCost(
      {
        variantId: variant.id,
        supplierId: supplier.id,
        supplierUnitPrice: '6.0000',
        currency: 'GBP',
        defaultOrderQty: 250,
        effectiveFrom: '2026-01-01',
        lines: [
          { componentTypeId: packaging.id, value: '0.4000' },
          { componentTypeId: freight.id, value: '250.0000' },
          { componentTypeId: duty.id, value: '4.0000' },
        ],
      },
      ctx,
    );

    await purchasingService.createSupplierVariant(
      {
        supplierId: supplier.id,
        variantId: variant.id,
        unitPrice: '6.0000',
        currency: 'GBP',
        moq: 50,
        isPreferred: true,
      },
      ctx,
    );
  }

  /* ------------------------------------------------------------ purchasing */

  const po = await purchasingService.createPurchaseOrder(
    {
      supplierId: supplier.id,
      warehouseId: main.id,
      currency: 'GBP',
      reference: 'AW26 opening order',
      lines: variants.map((variant) => ({ variantId: variant.id, qtyOrdered: 120 })),
    },
    ctx,
  );

  await purchasingService.issuePurchaseOrder(po.id, ctx);

  // Receive most of it, leaving one line short so the PO sits partially received.
  const issued = await purchasingService.getPurchaseOrder(po.id);
  await purchasingService.createGoodsReceipt(
    po.id,
    {
      supplierReference: 'DN-40021',
      lines: issued.lines.slice(0, -1).map((line) => ({ poLineId: line.id, qty: 120 })),
    },
    ctx,
  );

  /* ------------------------------------------------------------- platforms */

  const tiktok = await listingsService.createPlatform(
    { code: 'TIKTOK', name: 'TikTok Shop', kind: 'marketplace', currency: 'GBP', sortOrder: 1 },
    ctx,
  );
  const ebay = await listingsService.createPlatform(
    {
      code: 'EBAY',
      name: 'eBay',
      kind: 'marketplace',
      currency: 'GBP',
      sortOrder: 2,
      listingUrlTemplate: 'https://www.ebay.co.uk/itm/{id}',
    },
    ctx,
  );
  const website = await listingsService.createPlatform(
    { code: 'WEB', name: 'Website', kind: 'website', currency: 'GBP', sortOrder: 3 },
    ctx,
  );

  for (const variant of variants) {
    for (const [platform, price] of [
      [tiktok, '14.9900'],
      [ebay, '16.5000'],
      [website, '19.9900'],
    ] as const) {
      await listingsService.createListing(
        {
          variantId: variant.id,
          platformId: platform.id,
          price,
          status: 'active',
          platformSku: `${platform.code}-${variant.sku}`,
        },
        ctx,
      );
    }
  }

  /* ------------------------------------------------------------------ fees */

  const commission = await feesService.createFeeType(
    { code: 'COMMISSION', name: 'Platform commission', isDeduction: true, sortOrder: 1 },
    ctx,
  );
  const payment = await feesService.createFeeType(
    { code: 'PAYMENT', name: 'Payment processing', isDeduction: true, sortOrder: 2 },
    ctx,
  );

  for (const [platform, rate] of [
    [tiktok, '8.0000'],
    [ebay, '12.8000'],
    [website, '0.0000'],
  ] as const) {
    await feesService.createFeeRule(
      {
        feeTypeId: commission.id,
        scope: 'platform',
        platformId: platform.id,
        categoryId: null,
        productId: null,
        variantId: null,
        listingId: null,
        basis: 'order_gross',
        method: 'percentage',
        value: rate,
        priority: 10,
        effectiveFrom: '2026-01-01',
        tiers: [],
      },
      ctx,
    );
  }

  await feesService.createFeeRule(
    {
      feeTypeId: payment.id,
      scope: 'platform',
      platformId: website.id,
      categoryId: null,
      productId: null,
      variantId: null,
      listingId: null,
      basis: 'settlement',
      method: 'percentage',
      value: '2.9000',
      minAmount: '0.3000',
      priority: 20,
      effectiveFrom: '2026-01-01',
      tiers: [],
    },
    ctx,
  );

  /* ---------------------------------------------------------------- orders */

  // A spread of orders across platforms and states, so every screen has content.
  const platformsForOrders = [tiktok, ebay, website];

  for (let i = 0; i < 9; i += 1) {
    const platform = platformsForOrders[i % 3]!;
    const variant = variants[i % variants.length]!;
    const qty = (i % 3) + 1;

    const order = await ordersService.createOrder(
      {
        platformId: platform.id,
        warehouseId: main.id,
        externalOrderId: `${platform.code}-${1000 + i}`,
        customerName: `Demo customer ${i + 1}`,
        customerEmail: `customer${i + 1}@example.com`,
        shippingCountry: 'GB',
        shippingCharged: '3.9900',
        lines: [{ variantId: variant.id, qtyOrdered: qty }],
        confirm: true,
      },
      ctx,
    );

    // Leave the last two confirmed but unshipped, so the pick list has work.
    if (i < 7) {
      const full = await ordersService.getOrder(order.id);
      await dispatchService.createShipment(
        order.id,
        {
          carrier: 'Royal Mail',
          trackingNumber: `RM${100000 + i}GB`,
          lines: [{ orderLineId: full.lines[0]!.id, qty }],
        },
        ctx,
      );
      await feesService.computeOrderFees(order.id, {}, ctx);
    }
  }

  /* ------------------------------------------------------------- movements */

  // A transfer and an adjustment, so the ledger shows more than sales.
  await inventoryService.createTransfer(
    {
      fromWarehouseId: main.id,
      toWarehouseId: overflow.id,
      lines: [{ variantId: hero.id, qty: 20 }],
      reason: 'Rebalancing to the overflow unit',
    },
    ctx,
  );

  await inventoryService.createAdjustment(
    {
      warehouseId: main.id,
      lines: [{ variantId: variants[1]!.id, qtyDelta: -3 }],
      reason: 'Stocktake shrinkage',
    },
    ctx,
  );

  const reconcile = await inventoryService.reconcile();

  console.log(`
Demo data seeded.

  categories   Clothing > Socks
  warehouses   MAIN, OVERFLOW
  products     ${product.name} with ${variants.length} sellable variants
  supplier     Acme Mills (21 day lead time)
  purchasing   ${po.poNumber}, partially received
  platforms    TikTok Shop, eBay, Website
  listings     ${variants.length * 3}
  orders       9 (7 dispatched with fees computed, 2 awaiting dispatch)
  ledger       reconciles: ${reconcile.ok}

Sign in as ${admin.email}${admin.created ? ` / ${admin.password}` : ' (existing password)'}
`);
}

await main();
await closeDb();
