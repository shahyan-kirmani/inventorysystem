CREATE TABLE `fee_rule_tiers` (
	`id` int AUTO_INCREMENT NOT NULL,
	`fee_rule_id` int NOT NULL,
	`min_basis` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`max_basis` decimal(18,4),
	`method` enum('percentage','fixed') NOT NULL,
	`value` decimal(18,4) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `fee_rule_tiers_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `fee_rules` (
	`id` int AUTO_INCREMENT NOT NULL,
	`fee_type_id` int NOT NULL,
	`scope` enum('platform','category','product','variant','listing') NOT NULL,
	`platform_id` int NOT NULL,
	`category_id` int,
	`product_id` int,
	`variant_id` int,
	`listing_id` int,
	`basis` enum('order_gross','item_price','shipping','settlement','flat') NOT NULL,
	`method` enum('percentage','fixed','tiered') NOT NULL,
	`value` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`min_amount` decimal(18,4),
	`max_amount` decimal(18,4),
	`priority` smallint NOT NULL DEFAULT 0,
	`effective_from` date NOT NULL,
	`effective_to` date,
	`notes` varchar(1000),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `fee_rules_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `fee_types` (
	`id` int AUTO_INCREMENT NOT NULL,
	`code` varchar(40) NOT NULL,
	`name` varchar(120) NOT NULL,
	`description` varchar(500),
	`is_deduction` boolean NOT NULL DEFAULT true,
	`sort_order` smallint NOT NULL DEFAULT 0,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `fee_types_id` PRIMARY KEY(`id`),
	CONSTRAINT `fee_types_code_uq` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `order_fees` (
	`id` int AUTO_INCREMENT NOT NULL,
	`order_id` int NOT NULL,
	`fee_type_id` int NOT NULL,
	`fee_rule_id` int,
	`fee_code` varchar(40) NOT NULL,
	`fee_name` varchar(120) NOT NULL,
	`scope` enum('platform','category','product','variant','listing') NOT NULL,
	`basis` enum('order_gross','item_price','shipping','settlement','flat') NOT NULL,
	`method` enum('percentage','fixed','tiered') NOT NULL,
	`rule_value` decimal(18,4) NOT NULL,
	`basis_amount` decimal(18,4) NOT NULL,
	`amount` decimal(18,4) NOT NULL,
	`is_deduction` boolean NOT NULL DEFAULT true,
	`sequence` smallint NOT NULL DEFAULT 0,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `order_fees_id` PRIMARY KEY(`id`),
	CONSTRAINT `order_fees_order_type_uq` UNIQUE(`order_id`,`fee_type_id`)
);
--> statement-breakpoint
ALTER TABLE `fee_rule_tiers` ADD CONSTRAINT `fee_rule_tiers_fee_rule_id_fee_rules_id_fk` FOREIGN KEY (`fee_rule_id`) REFERENCES `fee_rules`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fee_rules` ADD CONSTRAINT `fee_rules_fee_type_id_fee_types_id_fk` FOREIGN KEY (`fee_type_id`) REFERENCES `fee_types`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fee_rules` ADD CONSTRAINT `fee_rules_platform_id_platforms_id_fk` FOREIGN KEY (`platform_id`) REFERENCES `platforms`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fee_rules` ADD CONSTRAINT `fee_rules_category_id_categories_id_fk` FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fee_rules` ADD CONSTRAINT `fee_rules_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fee_rules` ADD CONSTRAINT `fee_rules_variant_id_product_variants_id_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fee_rules` ADD CONSTRAINT `fee_rules_listing_id_listings_id_fk` FOREIGN KEY (`listing_id`) REFERENCES `listings`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `order_fees` ADD CONSTRAINT `order_fees_order_id_orders_id_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `order_fees` ADD CONSTRAINT `order_fees_fee_type_id_fee_types_id_fk` FOREIGN KEY (`fee_type_id`) REFERENCES `fee_types`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `order_fees` ADD CONSTRAINT `order_fees_fee_rule_id_fee_rules_id_fk` FOREIGN KEY (`fee_rule_id`) REFERENCES `fee_rules`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `fee_rule_tiers_rule_idx` ON `fee_rule_tiers` (`fee_rule_id`);--> statement-breakpoint
CREATE INDEX `fee_rules_lookup_idx` ON `fee_rules` (`platform_id`,`effective_from`);--> statement-breakpoint
CREATE INDEX `fee_rules_type_idx` ON `fee_rules` (`fee_type_id`);--> statement-breakpoint
CREATE INDEX `fee_rules_scope_idx` ON `fee_rules` (`scope`);--> statement-breakpoint
CREATE INDEX `fee_rules_variant_idx` ON `fee_rules` (`variant_id`);--> statement-breakpoint
CREATE INDEX `fee_rules_listing_idx` ON `fee_rules` (`listing_id`);--> statement-breakpoint
CREATE INDEX `order_fees_order_idx` ON `order_fees` (`order_id`);--> statement-breakpoint
CREATE INDEX `order_fees_type_idx` ON `order_fees` (`fee_type_id`);