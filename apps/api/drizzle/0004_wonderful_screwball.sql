CREATE TABLE `goods_receipt_lines` (
	`id` int AUTO_INCREMENT NOT NULL,
	`goods_receipt_id` int NOT NULL,
	`po_line_id` int,
	`variant_id` int NOT NULL,
	`qty` int NOT NULL,
	`unit_cost` decimal(18,4) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `goods_receipt_lines_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `goods_receipts` (
	`id` int AUTO_INCREMENT NOT NULL,
	`receipt_number` varchar(32) NOT NULL,
	`purchase_order_id` int,
	`warehouse_id` int NOT NULL,
	`correlation_id` varchar(36) NOT NULL,
	`supplier_reference` varchar(100),
	`notes` varchar(2000),
	`received_by` int,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `goods_receipts_id` PRIMARY KEY(`id`),
	CONSTRAINT `goods_receipts_number_uq` UNIQUE(`receipt_number`)
);
--> statement-breakpoint
CREATE TABLE `po_lines` (
	`id` int AUTO_INCREMENT NOT NULL,
	`purchase_order_id` int NOT NULL,
	`variant_id` int NOT NULL,
	`qty_ordered` int NOT NULL,
	`qty_received` int NOT NULL DEFAULT 0,
	`qty_cancelled` int NOT NULL DEFAULT 0,
	`unit_price` decimal(18,4) NOT NULL,
	`notes` varchar(500),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `po_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `po_lines_variant_uq` UNIQUE(`purchase_order_id`,`variant_id`)
);
--> statement-breakpoint
CREATE TABLE `purchase_orders` (
	`id` int AUTO_INCREMENT NOT NULL,
	`po_number` varchar(32) NOT NULL,
	`supplier_id` int NOT NULL,
	`warehouse_id` int NOT NULL,
	`status` enum('draft','issued','partially_received','received','cancelled') NOT NULL DEFAULT 'draft',
	`currency` varchar(3) NOT NULL DEFAULT 'GBP',
	`expected_date` date,
	`reference` varchar(100),
	`notes` varchar(2000),
	`issued_at` timestamp(3),
	`closed_at` timestamp(3),
	`cancelled_at` timestamp(3),
	`cancel_reason` varchar(500),
	`created_by` int,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `purchase_orders_id` PRIMARY KEY(`id`),
	CONSTRAINT `purchase_orders_number_uq` UNIQUE(`po_number`)
);
--> statement-breakpoint
CREATE TABLE `supplier_variants` (
	`id` int AUTO_INCREMENT NOT NULL,
	`supplier_id` int NOT NULL,
	`variant_id` int NOT NULL,
	`supplier_sku` varchar(100),
	`url` varchar(1000),
	`unit_price` decimal(18,4) NOT NULL,
	`currency` varchar(3) NOT NULL DEFAULT 'GBP',
	`moq` int NOT NULL DEFAULT 1,
	`lead_time_days` int,
	`is_preferred` boolean NOT NULL DEFAULT false,
	`is_archived` boolean NOT NULL DEFAULT false,
	`notes` varchar(1000),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `supplier_variants_id` PRIMARY KEY(`id`),
	CONSTRAINT `supplier_variants_pair_uq` UNIQUE(`supplier_id`,`variant_id`)
);
--> statement-breakpoint
ALTER TABLE `goods_receipt_lines` ADD CONSTRAINT `goods_receipt_lines_goods_receipt_id_goods_receipts_id_fk` FOREIGN KEY (`goods_receipt_id`) REFERENCES `goods_receipts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `goods_receipt_lines` ADD CONSTRAINT `goods_receipt_lines_po_line_id_po_lines_id_fk` FOREIGN KEY (`po_line_id`) REFERENCES `po_lines`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `goods_receipt_lines` ADD CONSTRAINT `goods_receipt_lines_variant_id_product_variants_id_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `goods_receipts` ADD CONSTRAINT `goods_receipts_purchase_order_id_purchase_orders_id_fk` FOREIGN KEY (`purchase_order_id`) REFERENCES `purchase_orders`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `goods_receipts` ADD CONSTRAINT `goods_receipts_warehouse_id_warehouses_id_fk` FOREIGN KEY (`warehouse_id`) REFERENCES `warehouses`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `goods_receipts` ADD CONSTRAINT `goods_receipts_received_by_users_id_fk` FOREIGN KEY (`received_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `po_lines` ADD CONSTRAINT `po_lines_purchase_order_id_purchase_orders_id_fk` FOREIGN KEY (`purchase_order_id`) REFERENCES `purchase_orders`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `po_lines` ADD CONSTRAINT `po_lines_variant_id_product_variants_id_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD CONSTRAINT `purchase_orders_supplier_id_suppliers_id_fk` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD CONSTRAINT `purchase_orders_warehouse_id_warehouses_id_fk` FOREIGN KEY (`warehouse_id`) REFERENCES `warehouses`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD CONSTRAINT `purchase_orders_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_variants` ADD CONSTRAINT `supplier_variants_supplier_id_suppliers_id_fk` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_variants` ADD CONSTRAINT `supplier_variants_variant_id_product_variants_id_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `goods_receipt_lines_receipt_idx` ON `goods_receipt_lines` (`goods_receipt_id`);--> statement-breakpoint
CREATE INDEX `goods_receipt_lines_po_line_idx` ON `goods_receipt_lines` (`po_line_id`);--> statement-breakpoint
CREATE INDEX `goods_receipt_lines_variant_idx` ON `goods_receipt_lines` (`variant_id`);--> statement-breakpoint
CREATE INDEX `goods_receipts_po_idx` ON `goods_receipts` (`purchase_order_id`);--> statement-breakpoint
CREATE INDEX `goods_receipts_correlation_idx` ON `goods_receipts` (`correlation_id`);--> statement-breakpoint
CREATE INDEX `po_lines_po_idx` ON `po_lines` (`purchase_order_id`);--> statement-breakpoint
CREATE INDEX `po_lines_variant_idx` ON `po_lines` (`variant_id`);--> statement-breakpoint
CREATE INDEX `purchase_orders_supplier_idx` ON `purchase_orders` (`supplier_id`);--> statement-breakpoint
CREATE INDEX `purchase_orders_status_idx` ON `purchase_orders` (`status`);--> statement-breakpoint
CREATE INDEX `purchase_orders_warehouse_idx` ON `purchase_orders` (`warehouse_id`);--> statement-breakpoint
CREATE INDEX `supplier_variants_variant_idx` ON `supplier_variants` (`variant_id`);--> statement-breakpoint
CREATE INDEX `supplier_variants_supplier_idx` ON `supplier_variants` (`supplier_id`);