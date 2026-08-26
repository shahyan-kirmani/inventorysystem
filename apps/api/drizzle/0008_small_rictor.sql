CREATE TABLE `return_lines` (
	`id` int AUTO_INCREMENT NOT NULL,
	`return_id` int NOT NULL,
	`order_line_id` int NOT NULL,
	`variant_id` int NOT NULL,
	`qty` int NOT NULL,
	`condition` enum('sellable','damaged','missing') NOT NULL,
	`restocked` boolean NOT NULL DEFAULT false,
	`refund_amount` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`cogs_unit` decimal(18,4),
	`notes` varchar(500),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `return_lines_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `returns` (
	`id` int AUTO_INCREMENT NOT NULL,
	`rma_number` varchar(32) NOT NULL,
	`order_id` int NOT NULL,
	`warehouse_id` int NOT NULL,
	`status` enum('received','cancelled') NOT NULL DEFAULT 'received',
	`reason` varchar(500) NOT NULL,
	`refund_amount` decimal(18,4) NOT NULL DEFAULT '0.0000',
	`correlation_id` varchar(36) NOT NULL,
	`customer_reference` varchar(120),
	`notes` varchar(2000),
	`received_by` int,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`closed_at` timestamp(3),
	CONSTRAINT `returns_id` PRIMARY KEY(`id`),
	CONSTRAINT `returns_rma_uq` UNIQUE(`rma_number`)
);
--> statement-breakpoint
ALTER TABLE `return_lines` ADD CONSTRAINT `return_lines_return_id_returns_id_fk` FOREIGN KEY (`return_id`) REFERENCES `returns`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `return_lines` ADD CONSTRAINT `return_lines_order_line_id_order_lines_id_fk` FOREIGN KEY (`order_line_id`) REFERENCES `order_lines`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `return_lines` ADD CONSTRAINT `return_lines_variant_id_product_variants_id_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `returns` ADD CONSTRAINT `returns_order_id_orders_id_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `returns` ADD CONSTRAINT `returns_warehouse_id_warehouses_id_fk` FOREIGN KEY (`warehouse_id`) REFERENCES `warehouses`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `returns` ADD CONSTRAINT `returns_received_by_users_id_fk` FOREIGN KEY (`received_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `return_lines_return_idx` ON `return_lines` (`return_id`);--> statement-breakpoint
CREATE INDEX `return_lines_order_line_idx` ON `return_lines` (`order_line_id`);--> statement-breakpoint
CREATE INDEX `return_lines_variant_idx` ON `return_lines` (`variant_id`);--> statement-breakpoint
CREATE INDEX `returns_order_idx` ON `returns` (`order_id`);--> statement-breakpoint
CREATE INDEX `returns_correlation_idx` ON `returns` (`correlation_id`);