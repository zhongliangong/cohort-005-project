ALTER TABLE `refund_requests` ADD `refund_status` text;--> statement-breakpoint
UPDATE `refund_requests` SET `refund_status` = 'pending' WHERE `status` = 'approved';
