CREATE TABLE `qsPoeBoats__boss_rota_alert` (
	`userId` varchar(36) PRIMARY KEY,
	`league` varchar(100) NOT NULL,
	`metric` enum('perKill','perHour') NOT NULL,
	`thresholdChaos` double NOT NULL,
	`secondsPerKill` json NOT NULL,
	`quantities` json NOT NULL,
	`aboveBosses` json NOT NULL,
	`rowCreatedAt` datetime NOT NULL DEFAULT (now()),
	`rowUpdatedAt` datetime NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE TABLE `qsPoeBoats__push_subscription` (
	`id` varchar(36) PRIMARY KEY,
	`userId` varchar(36) NOT NULL,
	`endpointHash` char(64) NOT NULL,
	`endpoint` text NOT NULL,
	`p256dh` varchar(200) NOT NULL,
	`auth` varchar(100) NOT NULL,
	`rowCreatedAt` datetime NOT NULL DEFAULT (now()),
	`rowUpdatedAt` datetime NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `uq_push_subscription_endpoint` UNIQUE INDEX(`endpointHash`)
);
--> statement-breakpoint
CREATE INDEX `idx_push_subscription_user` ON `qsPoeBoats__push_subscription` (`userId`);