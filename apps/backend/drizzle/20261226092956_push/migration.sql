CREATE TABLE `page_follow` (
	`page_id` text NOT NULL,
	`account_id` text NOT NULL,
	`following` integer NOT NULL,
	`changed_at` text NOT NULL,
	CONSTRAINT `page_follow_pk` PRIMARY KEY(`page_id`, `account_id`),
	CONSTRAINT `fk_page_follow_page_id_page_id_fk` FOREIGN KEY (`page_id`) REFERENCES `page`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_page_follow_account_id_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `push_choice` (
	`account_id` text PRIMARY KEY,
	`replies` integer NOT NULL,
	`pages` integer NOT NULL,
	`sites` integer NOT NULL,
	CONSTRAINT `fk_push_choice_account_id_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `push_device` (
	`id` text PRIMARY KEY,
	`account_id` text NOT NULL,
	`site_id` text,
	`session_hash` text NOT NULL,
	`endpoint` text NOT NULL,
	`p256dh` text NOT NULL,
	`auth` text NOT NULL,
	`language` text NOT NULL,
	`label` text NOT NULL,
	`failing_since` text,
	`failures` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_push_device_account_id_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_push_device_site_id_site_id_fk` FOREIGN KEY (`site_id`) REFERENCES `site`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `comment` ADD `announced_at` text;--> statement-breakpoint
CREATE INDEX `page_follow_account_idx` ON `page_follow` (`account_id`);--> statement-breakpoint
CREATE INDEX `push_device_account_idx` ON `push_device` (`account_id`);--> statement-breakpoint
CREATE INDEX `push_device_endpoint_idx` ON `push_device` (`endpoint`);--> statement-breakpoint
CREATE INDEX `push_device_session_idx` ON `push_device` (`session_hash`);--> statement-breakpoint
UPDATE `comment` SET `announced_at` = `created_at` WHERE `status` <> 'pending' OR EXISTS (SELECT 1 FROM `comment_version` WHERE `comment_version`.`comment_id` = `comment`.`id` AND `comment_version`.`held` = 0);
