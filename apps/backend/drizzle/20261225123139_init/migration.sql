CREATE TABLE `account` (
	`id` text PRIMARY KEY,
	`kind` text DEFAULT 'local' NOT NULL,
	`remote_url` text,
	`display_name` text NOT NULL,
	`email` text,
	`avatar_at` text,
	`role` text DEFAULT 'user' NOT NULL,
	`blocked_at` text,
	`blocked_note` text,
	`created_at` text NOT NULL,
	`last_seen_at` text
);
--> statement-breakpoint
CREATE TABLE `comment` (
	`id` text PRIMARY KEY,
	`page_id` text NOT NULL,
	`parent_id` text,
	`account_id` text NOT NULL,
	`origin` text DEFAULT 'local' NOT NULL,
	`status` text NOT NULL,
	`removed_at` text,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_comment_page_id_page_id_fk` FOREIGN KEY (`page_id`) REFERENCES `page`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_comment_parent_id_comment_id_fk` FOREIGN KEY (`parent_id`) REFERENCES `comment`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_comment_account_id_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `comment_version` (
	`id` text PRIMARY KEY,
	`comment_id` text NOT NULL,
	`markdown` text NOT NULL,
	`html` text NOT NULL,
	`held` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_comment_version_comment_id_comment_id_fk` FOREIGN KEY (`comment_id`) REFERENCES `comment`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `identity` (
	`provider_id` text NOT NULL,
	`subject` text NOT NULL,
	`account_id` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `identity_pk` PRIMARY KEY(`provider_id`, `subject`),
	CONSTRAINT `fk_identity_account_id_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `image` (
	`id` text PRIMARY KEY,
	`account_id` text NOT NULL,
	`content_type` text NOT NULL,
	`bytes` integer NOT NULL,
	`width` integer,
	`height` integer,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_image_account_id_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `login` (
	`state` text PRIMARY KEY,
	`ticket_hash` text NOT NULL UNIQUE,
	`provider_id` text NOT NULL,
	`code_verifier` text NOT NULL,
	`origin` text NOT NULL,
	`site_id` text,
	`setup` integer NOT NULL,
	`return_url` text,
	`account_id` text,
	`code_hash` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `page` (
	`id` text PRIMARY KEY,
	`site_id` text NOT NULL,
	`key` text NOT NULL,
	`url` text NOT NULL,
	`title` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_page_site_id_site_id_fk` FOREIGN KEY (`site_id`) REFERENCES `site`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `provider` (
	`id` text PRIMARY KEY,
	`kind` text NOT NULL,
	`label` text NOT NULL,
	`issuer` text,
	`client_id` text NOT NULL,
	`client_secret` text NOT NULL,
	`scopes` text NOT NULL,
	`enabled` integer NOT NULL,
	`position` integer NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `session` (
	`token_hash` text PRIMARY KEY,
	`account_id` text NOT NULL,
	`origin` text NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	CONSTRAINT `fk_session_account_id_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `site` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`origins` text NOT NULL,
	`moderation` text NOT NULL,
	`notify` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `site_owner` (
	`site_id` text NOT NULL,
	`account_id` text NOT NULL,
	CONSTRAINT `site_owner_pk` PRIMARY KEY(`site_id`, `account_id`),
	CONSTRAINT `fk_site_owner_site_id_site_id_fk` FOREIGN KEY (`site_id`) REFERENCES `site`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_site_owner_account_id_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `comment_page_idx` ON `comment` (`page_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `comment_account_idx` ON `comment` (`account_id`);--> statement-breakpoint
CREATE INDEX `comment_status_idx` ON `comment` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `comment_version_comment_idx` ON `comment_version` (`comment_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `identity_account_idx` ON `identity` (`account_id`);--> statement-breakpoint
CREATE INDEX `image_account_idx` ON `image` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `page_site_key_idx` ON `page` (`site_id`,`key`);--> statement-breakpoint
CREATE INDEX `session_account_idx` ON `session` (`account_id`);--> statement-breakpoint
CREATE INDEX `site_owner_account_idx` ON `site_owner` (`account_id`);