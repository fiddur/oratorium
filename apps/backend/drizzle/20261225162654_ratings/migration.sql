ALTER TABLE `comment_version` ADD `rating` integer;--> statement-breakpoint
ALTER TABLE `site` ADD `ratings` integer DEFAULT false NOT NULL;