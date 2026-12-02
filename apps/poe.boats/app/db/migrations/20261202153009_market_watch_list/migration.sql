CREATE TABLE `qsPoeBoats__market_watch_list` (
	`userId` varchar(36) PRIMARY KEY,
	`lists` json NOT NULL,
	`rowCreatedAt` datetime NOT NULL DEFAULT (now()),
	`rowUpdatedAt` datetime NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	`rowDeletedAt` datetime
);
