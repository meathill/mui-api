CREATE TABLE IF NOT EXISTS `waffo_topup_sessions` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `amount` real NOT NULL,
  `currency` text NOT NULL DEFAULT 'USD',
  `status` text NOT NULL DEFAULT 'created',
  `waffo_session_id` text,
  `waffo_order_id` text,
  `payment_id` text,
  `balance_after` real,
  `last_error` text,
  `created_at` integer DEFAULT (unixepoch()),
  `updated_at` integer DEFAULT (unixepoch()),
  `completed_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `waffo_topup_sessions_waffo_order_id_unique` ON `waffo_topup_sessions` (`waffo_order_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_waffo_topup_sessions_user_created_at` ON `waffo_topup_sessions` (`user_id`, `created_at`);
