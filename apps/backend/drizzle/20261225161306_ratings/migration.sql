ALTER TABLE `comment` ADD `rating` integer;--> statement-breakpoint
ALTER TABLE `site` ADD `ratings` integer DEFAULT false NOT NULL;