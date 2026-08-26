CREATE TABLE `listings` (
	`id` int AUTO_INCREMENT NOT NULL,
	`variant_id` int NOT NULL,
	`platform_id` int NOT NULL,
	`external_listing_id` varchar(100),
	`platform_sku` varchar(100),
	`title` varchar(300),
	`price` decimal(18,4) NOT NULL,
	`currency` varchar(3) NOT NULL DEFAULT 'GBP',
	`status` enum('draft','active','paused','ended') NOT NULL DEFAULT 'draft',
	`url` varchar(1000),
	`listed_at` timestamp(3),
	`ended_at` timestamp(3),
	`notes` varchar(1000),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `listings_id` PRIMARY KEY(`id`),
	CONSTRAINT `listings_platform_external_uq` UNIQUE(`platform_id`,`external_listing_id`),
	CONSTRAINT `listings_platform_sku_uq` UNIQUE(`platform_id`,`platform_sku`)
);
--> statement-breakpoint
CREATE TABLE `platforms` (
	`id` int AUTO_INCREMENT NOT NULL,
	`code` varchar(32) NOT NULL,
	`name` varchar(120) NOT NULL,
	`kind` enum('marketplace','website','wholesale','retail') NOT NULL DEFAULT 'marketplace',
	`currency` varchar(3) NOT NULL DEFAULT 'GBP',
	`listing_url_template` varchar(500),
	`sort_order` smallint NOT NULL DEFAULT 0,
	`is_archived` boolean NOT NULL DEFAULT false,
	`archived_at` timestamp(3),
	`notes` varchar(1000),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `platforms_id` PRIMARY KEY(`id`),
	CONSTRAINT `platforms_code_uq` UNIQUE(`code`)
);
--> statement-breakpoint
ALTER TABLE `listings` ADD CONSTRAINT `listings_variant_id_product_variants_id_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `listings` ADD CONSTRAINT `listings_platform_id_platforms_id_fk` FOREIGN KEY (`platform_id`) REFERENCES `platforms`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `listings_variant_idx` ON `listings` (`variant_id`);--> statement-breakpoint
CREATE INDEX `listings_platform_idx` ON `listings` (`platform_id`);--> statement-breakpoint
CREATE INDEX `listings_status_idx` ON `listings` (`status`);--> statement-breakpoint
CREATE INDEX `platforms_archived_idx` ON `platforms` (`is_archived`);