CREATE TABLE `qsPoeBoats__boss_rota_log` (
	`id` varchar(36) PRIMARY KEY,
	`userId` varchar(36) NOT NULL,
	`league` varchar(100) NOT NULL,
	`boss` varchar(64) NOT NULL,
	`startedAt` datetime(3) NOT NULL,
	`divine` double,
	`log` json NOT NULL,
	`rowCreatedAt` datetime NOT NULL DEFAULT (now()),
	`rowUpdatedAt` datetime NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE INDEX `idx_boss_rota_log_user` ON `qsPoeBoats__boss_rota_log` (`userId`,`league`,`boss`);