CREATE TABLE `notifications` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int,
	`type` enum('low_stock','ledger_drift','settlement_variance','unmatched_settlement','system') NOT NULL,
	`severity` enum('info','warning','critical') NOT NULL DEFAULT 'info',
	`title` varchar(200) NOT NULL,
	`body` varchar(1000),
	`entity_type` varchar(40),
	`entity_id` varchar(64),
	`dedupe_key` varchar(200),
	`read_at` timestamp(3),
	`emailed_at` timestamp(3),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `notifications_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `reorder_settings` (
	`id` int AUTO_INCREMENT NOT NULL,
	`variant_id` int NOT NULL,
	`warehouse_id` int NOT NULL,
	`reorder_point` int,
	`safety_stock_days` smallint NOT NULL DEFAULT 7,
	`lead_time_days_override` smallint,
	`demand_window_days` smallint NOT NULL DEFAULT 30,
	`min_order_qty` int NOT NULL DEFAULT 1,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `reorder_settings_id` PRIMARY KEY(`id`),
	CONSTRAINT `reorder_settings_pair_uq` UNIQUE(`variant_id`,`warehouse_id`)
);
--> statement-breakpoint
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reorder_settings` ADD CONSTRAINT `reorder_settings_variant_id_product_variants_id_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reorder_settings` ADD CONSTRAINT `reorder_settings_warehouse_id_warehouses_id_fk` FOREIGN KEY (`warehouse_id`) REFERENCES `warehouses`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `notifications_user_idx` ON `notifications` (`user_id`,`read_at`);--> statement-breakpoint
CREATE INDEX `notifications_type_idx` ON `notifications` (`type`);--> statement-breakpoint
CREATE INDEX `notifications_dedupe_idx` ON `notifications` (`dedupe_key`,`read_at`);--> statement-breakpoint
CREATE INDEX `reorder_settings_warehouse_idx` ON `reorder_settings` (`warehouse_id`);