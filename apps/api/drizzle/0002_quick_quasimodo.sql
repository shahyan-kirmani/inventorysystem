CREATE TABLE `stock_items` (
	`id` int AUTO_INCREMENT NOT NULL,
	`variant_id` int NOT NULL,
	`warehouse_id` int NOT NULL,
	`on_hand` int NOT NULL DEFAULT 0,
	`reserved` int NOT NULL DEFAULT 0,
	`in_transit` int NOT NULL DEFAULT 0,
	`avg_unit_cost` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `stock_items_id` PRIMARY KEY(`id`),
	CONSTRAINT `stock_items_variant_warehouse_uq` UNIQUE(`variant_id`,`warehouse_id`)
);
--> statement-breakpoint
CREATE TABLE `stock_ledger` (
	`id` int AUTO_INCREMENT NOT NULL,
	`variant_id` int NOT NULL,
	`warehouse_id` int NOT NULL,
	`movement_type` enum('receipt','adjustment','reservation','release','sale','return','write_off','transfer_out','transfer_in','in_transit_add','in_transit_remove') NOT NULL,
	`qty_delta` int NOT NULL DEFAULT 0,
	`reserved_delta` int NOT NULL DEFAULT 0,
	`in_transit_delta` int NOT NULL DEFAULT 0,
	`on_hand_after` int NOT NULL,
	`reserved_after` int NOT NULL,
	`in_transit_after` int NOT NULL,
	`unit_cost` decimal(18,4),
	`avg_unit_cost_after` decimal(18,4) NOT NULL,
	`ref_type` varchar(40),
	`ref_id` varchar(64),
	`reason` varchar(500),
	`correlation_id` varchar(36) NOT NULL,
	`user_id` int,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `stock_ledger_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `stock_reservations` (
	`id` int AUTO_INCREMENT NOT NULL,
	`variant_id` int NOT NULL,
	`warehouse_id` int NOT NULL,
	`qty` int NOT NULL,
	`qty_released` int NOT NULL DEFAULT 0,
	`qty_consumed` int NOT NULL DEFAULT 0,
	`status` enum('active','partially_released','released','consumed') NOT NULL DEFAULT 'active',
	`ref_type` varchar(40) NOT NULL,
	`ref_id` varchar(64) NOT NULL,
	`user_id` int,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	`closed_at` timestamp(3),
	CONSTRAINT `stock_reservations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `stock_items` ADD CONSTRAINT `stock_items_variant_id_product_variants_id_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_items` ADD CONSTRAINT `stock_items_warehouse_id_warehouses_id_fk` FOREIGN KEY (`warehouse_id`) REFERENCES `warehouses`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD CONSTRAINT `stock_ledger_variant_id_product_variants_id_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD CONSTRAINT `stock_ledger_warehouse_id_warehouses_id_fk` FOREIGN KEY (`warehouse_id`) REFERENCES `warehouses`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD CONSTRAINT `stock_ledger_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_reservations` ADD CONSTRAINT `stock_reservations_variant_id_product_variants_id_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_reservations` ADD CONSTRAINT `stock_reservations_warehouse_id_warehouses_id_fk` FOREIGN KEY (`warehouse_id`) REFERENCES `warehouses`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_reservations` ADD CONSTRAINT `stock_reservations_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `stock_items_warehouse_idx` ON `stock_items` (`warehouse_id`);--> statement-breakpoint
CREATE INDEX `stock_ledger_variant_idx` ON `stock_ledger` (`variant_id`,`warehouse_id`,`id`);--> statement-breakpoint
CREATE INDEX `stock_ledger_ref_idx` ON `stock_ledger` (`ref_type`,`ref_id`);--> statement-breakpoint
CREATE INDEX `stock_ledger_correlation_idx` ON `stock_ledger` (`correlation_id`);--> statement-breakpoint
CREATE INDEX `stock_ledger_created_idx` ON `stock_ledger` (`created_at`);--> statement-breakpoint
CREATE INDEX `stock_ledger_type_idx` ON `stock_ledger` (`movement_type`);--> statement-breakpoint
CREATE INDEX `stock_reservations_ref_idx` ON `stock_reservations` (`ref_type`,`ref_id`);--> statement-breakpoint
CREATE INDEX `stock_reservations_variant_idx` ON `stock_reservations` (`variant_id`,`warehouse_id`);--> statement-breakpoint
CREATE INDEX `stock_reservations_status_idx` ON `stock_reservations` (`status`);