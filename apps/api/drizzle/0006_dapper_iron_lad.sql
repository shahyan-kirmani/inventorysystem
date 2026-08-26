CREATE TABLE `order_lines` (
	`id` int AUTO_INCREMENT NOT NULL,
	`order_id` int NOT NULL,
	`variant_id` int NOT NULL,
	`listing_id` int,
	`qty_ordered` int NOT NULL,
	`qty_reserved` int NOT NULL DEFAULT 0,
	`qty_dispatched` int NOT NULL DEFAULT 0,
	`qty_cancelled` int NOT NULL DEFAULT 0,
	`qty_returned` int NOT NULL DEFAULT 0,
	`unit_price` decimal(18,4) NOT NULL,
	`line_discount` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`cogs_unit` decimal(18,4),
	`notes` varchar(500),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `order_lines_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `orders` (
	`id` int AUTO_INCREMENT NOT NULL,
	`order_number` varchar(32) NOT NULL,
	`platform_id` int NOT NULL,
	`external_order_id` varchar(100),
	`warehouse_id` int NOT NULL,
	`status` enum('draft','confirmed','partially_dispatched','dispatched','delivered','partially_returned','returned','cancelled') NOT NULL DEFAULT 'draft',
	`customer_name` varchar(200),
	`customer_email` varchar(255),
	`shipping_address` varchar(1000),
	`shipping_country` varchar(2),
	`currency` varchar(3) NOT NULL DEFAULT 'GBP',
	`order_gross` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`discounts` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`shipping_charged` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`tax_charged` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`placed_at` timestamp(3),
	`confirmed_at` timestamp(3),
	`dispatched_at` timestamp(3),
	`delivered_at` timestamp(3),
	`cancelled_at` timestamp(3),
	`cancel_reason` varchar(500),
	`notes` varchar(2000),
	`created_by` int,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `orders_id` PRIMARY KEY(`id`),
	CONSTRAINT `orders_number_uq` UNIQUE(`order_number`),
	CONSTRAINT `orders_platform_external_uq` UNIQUE(`platform_id`,`external_order_id`)
);
--> statement-breakpoint
ALTER TABLE `order_lines` ADD CONSTRAINT `order_lines_order_id_orders_id_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `order_lines` ADD CONSTRAINT `order_lines_variant_id_product_variants_id_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `order_lines` ADD CONSTRAINT `order_lines_listing_id_listings_id_fk` FOREIGN KEY (`listing_id`) REFERENCES `listings`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `orders` ADD CONSTRAINT `orders_platform_id_platforms_id_fk` FOREIGN KEY (`platform_id`) REFERENCES `platforms`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `orders` ADD CONSTRAINT `orders_warehouse_id_warehouses_id_fk` FOREIGN KEY (`warehouse_id`) REFERENCES `warehouses`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `orders` ADD CONSTRAINT `orders_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `order_lines_order_idx` ON `order_lines` (`order_id`);--> statement-breakpoint
CREATE INDEX `order_lines_variant_idx` ON `order_lines` (`variant_id`);--> statement-breakpoint
CREATE INDEX `order_lines_listing_idx` ON `order_lines` (`listing_id`);--> statement-breakpoint
CREATE INDEX `orders_status_idx` ON `orders` (`status`);--> statement-breakpoint
CREATE INDEX `orders_platform_idx` ON `orders` (`platform_id`);--> statement-breakpoint
CREATE INDEX `orders_placed_idx` ON `orders` (`placed_at`);--> statement-breakpoint
CREATE INDEX `orders_warehouse_idx` ON `orders` (`warehouse_id`);