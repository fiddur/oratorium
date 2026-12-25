CREATE TABLE `fedi_app` (
	`host` text NOT NULL,
	`redirect_uri` text NOT NULL,
	`domain` text NOT NULL,
	`client_id` text NOT NULL,
	`client_secret` text NOT NULL,
	`scopes` text NOT NULL,
	`max_characters` integer NOT NULL,
	`checked_at` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fedi_app_pk` PRIMARY KEY(`host`, `redirect_uri`)
);
--> statement-breakpoint
CREATE TABLE `fedi_link` (
	`account_id` text PRIMARY KEY,
	`host` text NOT NULL,
	`handle` text NOT NULL,
	`profile_url` text NOT NULL,
	`access_token` text NOT NULL,
	`max_characters` integer NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_fedi_link_account_id_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `fedi_status` (
	`comment_id` text PRIMARY KEY,
	`kind` text NOT NULL,
	`host` text NOT NULL,
	`status_id` text NOT NULL,
	`uri` text NOT NULL,
	`url` text NOT NULL,
	`handle` text NOT NULL,
	`body` text NOT NULL,
	`root_comment_id` text,
	`edited_at` text,
	`next_check_at` text,
	`failures` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_fedi_status_comment_id_comment_id_fk` FOREIGN KEY (`comment_id`) REFERENCES `comment`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `comment` ADD `share` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `login` ADD `server` text;--> statement-breakpoint
ALTER TABLE `login` ADD `connect_account_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `fedi_status_uri_idx` ON `fedi_status` (`uri`);--> statement-breakpoint
CREATE INDEX `fedi_status_check_idx` ON `fedi_status` (`next_check_at`);