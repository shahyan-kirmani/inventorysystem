CREATE TABLE `order_settlement` (
	`id` int AUTO_INCREMENT NOT NULL,
	`order_id` int NOT NULL,
	`estimated_settlement` decimal(18,4) NOT NULL,
	`actual_settlement` decimal(18,4) NOT NULL,
	`variance` decimal(18,4) NOT NULL,
	`within_tolerance` boolean NOT NULL DEFAULT true,
	`line_count` int NOT NULL DEFAULT 0,
	`total_cogs` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`contribution` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`currency` varchar(3) NOT NULL DEFAULT 'GBP',
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `order_settlement_id` PRIMARY KEY(`id`),
	CONSTRAINT `order_settlement_order_uq` UNIQUE(`order_id`)
);
--> statement-breakpoint
CREATE TABLE `settlement_lines` (
	`id` int AUTO_INCREMENT NOT NULL,
	`settlement_id` int NOT NULL,
	`external_order_id` varchar(100),
	`line_type` varchar(40),
	`description` varchar(500),
	`gross_amount` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`fee_amount` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`net_amount` decimal(18,4) NOT NULL,
	`currency` varchar(3) NOT NULL DEFAULT 'GBP',
	`posted_at` date,
	`match_status` enum('unmatched','auto','manual','ignored') NOT NULL DEFAULT 'unmatched',
	`order_id` int,
	`matched_by` int,
	`matched_at` timestamp(3),
	`match_note` varchar(500),
	`raw_row` varchar(2000),
	`row_number` int,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `settlement_lines_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `settlements` (
	`id` int AUTO_INCREMENT NOT NULL,
	`reference` varchar(64) NOT NULL,
	`platform_id` int NOT NULL,
	`status` enum('importing','imported','failed') NOT NULL DEFAULT 'importing',
	`period_start` date,
	`period_end` date,
	`stated_total` decimal(18,4),
	`imported_total` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`currency` varchar(3) NOT NULL DEFAULT 'GBP',
	`file_name` varchar(255),
	`row_count` int NOT NULL DEFAULT 0,
	`matched_count` int NOT NULL DEFAULT 0,
	`notes` varchar(2000),
	`imported_by` int,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `settlements_id` PRIMARY KEY(`id`),
	CONSTRAINT `settlements_reference_uq` UNIQUE(`platform_id`,`reference`)
);
--> statement-breakpoint
ALTER TABLE `order_settlement` ADD CONSTRAINT `order_settlement_order_id_orders_id_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `settlement_lines` ADD CONSTRAINT `settlement_lines_settlement_id_settlements_id_fk` FOREIGN KEY (`settlement_id`) REFERENCES `settlements`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `settlement_lines` ADD CONSTRAINT `settlement_lines_order_id_orders_id_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `settlement_lines` ADD CONSTRAINT `settlement_lines_matched_by_users_id_fk` FOREIGN KEY (`matched_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `settlements` ADD CONSTRAINT `settlements_platform_id_platforms_id_fk` FOREIGN KEY (`platform_id`) REFERENCES `platforms`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `settlements` ADD CONSTRAINT `settlements_imported_by_users_id_fk` FOREIGN KEY (`imported_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `order_settlement_variance_idx` ON `order_settlement` (`within_tolerance`);--> statement-breakpoint
CREATE INDEX `settlement_lines_settlement_idx` ON `settlement_lines` (`settlement_id`);--> statement-breakpoint
CREATE INDEX `settlement_lines_external_idx` ON `settlement_lines` (`external_order_id`);--> statement-breakpoint
CREATE INDEX `settlement_lines_order_idx` ON `settlement_lines` (`order_id`);--> statement-breakpoint
CREATE INDEX `settlement_lines_status_idx` ON `settlement_lines` (`match_status`);--> statement-breakpoint
CREATE INDEX `settlements_platform_idx` ON `settlements` (`platform_id`);--> statement-breakpoint
CREATE INDEX `settlements_period_idx` ON `settlements` (`period_start`);