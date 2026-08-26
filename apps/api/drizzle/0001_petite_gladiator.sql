CREATE TABLE `categories` (
	`id` int AUTO_INCREMENT NOT NULL,
	`parent_id` int,
	`name` varchar(160) NOT NULL,
	`slug` varchar(160) NOT NULL,
	`path` varchar(512) NOT NULL DEFAULT '/',
	`depth` smallint NOT NULL DEFAULT 0,
	`sort_order` smallint NOT NULL DEFAULT 0,
	`root_slug` varchar(160) GENERATED ALWAYS AS ((case when `categories`.`parent_id` is null then `categories`.`slug` else null end)) STORED,
	`is_archived` boolean NOT NULL DEFAULT false,
	`archived_at` timestamp(3),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `categories_id` PRIMARY KEY(`id`),
	CONSTRAINT `categories_parent_slug_uq` UNIQUE(`parent_id`,`slug`),
	CONSTRAINT `categories_root_slug_uq` UNIQUE(`root_slug`)
);
--> statement-breakpoint
CREATE TABLE `product_variants` (
	`id` int AUTO_INCREMENT NOT NULL,
	`product_id` int NOT NULL,
	`sku` varchar(64) NOT NULL,
	`barcode` varchar(64),
	`gtin` varchar(14),
	`name` varchar(250),
	`attributes` json,
	`attributes_hash` varchar(64) NOT NULL,
	`weight_grams` int,
	`is_archived` boolean NOT NULL DEFAULT false,
	`archived_at` timestamp(3),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `product_variants_id` PRIMARY KEY(`id`),
	CONSTRAINT `product_variants_sku_uq` UNIQUE(`sku`),
	CONSTRAINT `product_variants_barcode_uq` UNIQUE(`barcode`),
	CONSTRAINT `product_variants_gtin_uq` UNIQUE(`gtin`),
	CONSTRAINT `product_variants_attrs_uq` UNIQUE(`product_id`,`attributes_hash`)
);
--> statement-breakpoint
CREATE TABLE `products` (
	`id` int AUTO_INCREMENT NOT NULL,
	`category_id` int,
	`sku_prefix` varchar(32) NOT NULL,
	`name` varchar(250) NOT NULL,
	`description` varchar(2000),
	`brand` varchar(120),
	`is_archived` boolean NOT NULL DEFAULT false,
	`archived_at` timestamp(3),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `products_id` PRIMARY KEY(`id`),
	CONSTRAINT `products_sku_prefix_uq` UNIQUE(`sku_prefix`)
);
--> statement-breakpoint
CREATE TABLE `warehouses` (
	`id` int AUTO_INCREMENT NOT NULL,
	`code` varchar(32) NOT NULL,
	`name` varchar(160) NOT NULL,
	`address_line1` varchar(200),
	`address_line2` varchar(200),
	`city` varchar(120),
	`postcode` varchar(32),
	`country` varchar(2),
	`is_default` boolean NOT NULL DEFAULT false,
	`is_archived` boolean NOT NULL DEFAULT false,
	`archived_at` timestamp(3),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `warehouses_id` PRIMARY KEY(`id`),
	CONSTRAINT `warehouses_code_uq` UNIQUE(`code`)
);
--> statement-breakpoint
ALTER TABLE `categories` ADD CONSTRAINT `categories_parent_id_categories_id_fk` FOREIGN KEY (`parent_id`) REFERENCES `categories`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `product_variants` ADD CONSTRAINT `product_variants_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `products` ADD CONSTRAINT `products_category_id_categories_id_fk` FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `categories_path_idx` ON `categories` (`path`);--> statement-breakpoint
CREATE INDEX `categories_parent_idx` ON `categories` (`parent_id`);--> statement-breakpoint
CREATE INDEX `product_variants_product_idx` ON `product_variants` (`product_id`);--> statement-breakpoint
CREATE INDEX `product_variants_archived_idx` ON `product_variants` (`is_archived`);--> statement-breakpoint
CREATE INDEX `products_category_idx` ON `products` (`category_id`);--> statement-breakpoint
CREATE INDEX `products_archived_idx` ON `products` (`is_archived`);--> statement-breakpoint
CREATE INDEX `products_name_idx` ON `products` (`name`);--> statement-breakpoint
CREATE INDEX `warehouses_archived_idx` ON `warehouses` (`is_archived`);