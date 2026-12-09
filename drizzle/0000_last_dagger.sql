CREATE TABLE `drupal_module_core_compat` (
	`module_id` integer NOT NULL,
	`release_version` text NOT NULL,
	`core_major` integer NOT NULL,
	PRIMARY KEY(`module_id`, `release_version`, `core_major`),
	FOREIGN KEY (`module_id`) REFERENCES `drupal_modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_drupal_module_core_compat_core_major` ON `drupal_module_core_compat` (`core_major`);--> statement-breakpoint
CREATE TABLE `drupal_module_releases` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`module_id` integer NOT NULL,
	`version` text NOT NULL,
	`tag` text,
	`core_compatibility` text,
	`release_status` text NOT NULL,
	`release_date` text,
	`security_covered` integer DEFAULT false NOT NULL,
	`insecure` integer DEFAULT false NOT NULL,
	`release_types` text DEFAULT '[]' NOT NULL,
	FOREIGN KEY (`module_id`) REFERENCES `drupal_modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_drupal_module_releases_module_id` ON `drupal_module_releases` (`module_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_drupal_module_releases_module_version` ON `drupal_module_releases` (`module_id`,`version`);--> statement-breakpoint
CREATE TABLE `drupal_module_upgrade_history` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`machine_name` text NOT NULL,
	`from_version_minor` text NOT NULL,
	`from_version_exact` text NOT NULL,
	`to_version` text NOT NULL,
	`from_core_major` integer NOT NULL,
	`to_core_major` integer NOT NULL,
	`status` text NOT NULL,
	`notes` text,
	`reported_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_drupal_module_upgrade_history_machine_name` ON `drupal_module_upgrade_history` (`machine_name`);--> statement-breakpoint
CREATE INDEX `idx_drupal_module_upgrade_history_from_version_minor` ON `drupal_module_upgrade_history` (`from_version_minor`);--> statement-breakpoint
CREATE INDEX `idx_drupal_module_upgrade_history_reported_at` ON `drupal_module_upgrade_history` (`reported_at`);--> statement-breakpoint
CREATE TABLE `drupal_modules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`machine_name` text NOT NULL,
	`title` text,
	`found` integer DEFAULT true NOT NULL,
	`maintenance_status` text DEFAULT 'unknown' NOT NULL,
	`project_usage` integer,
	`synced_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `drupal_modules_machine_name_unique` ON `drupal_modules` (`machine_name`);--> statement-breakpoint
CREATE INDEX `idx_drupal_modules_synced_at` ON `drupal_modules` (`synced_at`);