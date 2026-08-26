CREATE TABLE `suppliers` (
	`id` int AUTO_INCREMENT NOT NULL,
	`code` varchar(32) NOT NULL,
	`name` varchar(200) NOT NULL,
	`currency` varchar(3) NOT NULL DEFAULT 'GBP',
	`contact_name` varchar(160),
	`contact_email` varchar(255),
	`website` varchar(500),
	`lead_time_days` int,
	`notes` varchar(2000),
	`is_archived` boolean NOT NULL DEFAULT false,
	`archived_at` timestamp(3),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `suppliers_id` PRIMARY KEY(`id`),
	CONSTRAINT `suppliers_code_uq` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `cost_component_types` (
	`id` int AUTO_INCREMENT NOT NULL,
	`code` varchar(40) NOT NULL,
	`name` varchar(120) NOT NULL,
	`description` varchar(500),
	`allocation` enum('per_unit','per_order','percent_of_supplier') NOT NULL,
	`sort_order` smallint NOT NULL DEFAULT 0,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `cost_component_types_id` PRIMARY KEY(`id`),
	CONSTRAINT `cost_component_types_code_uq` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `variant_cost_lines` (
	`id` int AUTO_INCREMENT NOT NULL,
	`variant_cost_id` int NOT NULL,
	`component_type_id` int NOT NULL,
	`value` decimal(18,4) NOT NULL,
	`notes` varchar(500),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `variant_cost_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `variant_cost_lines_component_uq` UNIQUE(`variant_cost_id`,`component_type_id`)
);
--> statement-breakpoint
CREATE TABLE `variant_costs` (
	`id` int AUTO_INCREMENT NOT NULL,
	`variant_id` int NOT NULL,
	`supplier_id` int,
	`supplier_unit_price` decimal(18,4) NOT NULL,
	`currency` varchar(3) NOT NULL DEFAULT 'GBP',
	`default_order_qty` int NOT NULL DEFAULT 1,
	`effective_from` date NOT NULL,
	`effective_to` date,
	`notes` varchar(1000),
	`created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `variant_costs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `variant_cost_lines` ADD CONSTRAINT `variant_cost_lines_variant_cost_id_variant_costs_id_fk` FOREIGN KEY (`variant_cost_id`) REFERENCES `variant_costs`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `variant_cost_lines` ADD CONSTRAINT `variant_cost_lines_component_type_id_cost_component_types_id_fk` FOREIGN KEY (`component_type_id`) REFERENCES `cost_component_types`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `variant_costs` ADD CONSTRAINT `variant_costs_variant_id_product_variants_id_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `variant_costs` ADD CONSTRAINT `variant_costs_supplier_id_suppliers_id_fk` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `suppliers_archived_idx` ON `suppliers` (`is_archived`);--> statement-breakpoint
CREATE INDEX `variant_cost_lines_cost_idx` ON `variant_cost_lines` (`variant_cost_id`);--> statement-breakpoint
CREATE INDEX `variant_costs_lookup_idx` ON `variant_costs` (`variant_id`,`supplier_id`,`effective_from`);--> statement-breakpoint
CREATE INDEX `variant_costs_variant_idx` ON `variant_costs` (`variant_id`);--> statement-breakpoint
CREATE INDEX `variant_costs_supplier_idx` ON `variant_costs` (`supplier_id`);