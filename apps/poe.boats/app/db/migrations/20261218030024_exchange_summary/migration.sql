CREATE TABLE `qsPoeBoats__market_exchange_summary` (
	`realm` varchar(10) NOT NULL,
	`league` varchar(100) NOT NULL,
	`category` varchar(100) NOT NULL,
	`hour` bigint NOT NULL,
	`revision` varchar(128) NOT NULL,
	`payload` json NOT NULL,
	CONSTRAINT PRIMARY KEY(`realm`,`league`,`category`)
);
--> statement-breakpoint
ALTER TABLE `qsPoeBoats__stash_poe1_hour_coverage` ADD `revision` int unsigned DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `qsPoeBoats__stash_poe2_hour_coverage` ADD `revision` int unsigned DEFAULT 0 NOT NULL;