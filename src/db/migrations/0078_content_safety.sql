CREATE TYPE "public"."content_report_outcome" AS ENUM('dismissed', 'content_removed', 'user_suspended', 'content_removed_and_user_suspended');--> statement-breakpoint
CREATE TYPE "public"."content_report_reason" AS ENUM('spam_scam', 'harassment_hate', 'sexual_inappropriate', 'dangerous_illegal', 'fake_misleading', 'other');--> statement-breakpoint
CREATE TYPE "public"."content_report_status" AS ENUM('open', 'resolved');--> statement-breakpoint
CREATE TYPE "public"."content_report_target" AS ENUM('listing', 'service_listing', 'need', 'review', 'profile', 'conversation');--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'content_removed';--> statement-breakpoint
CREATE TABLE "content_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reporter_id" text,
	"target_type" "content_report_target" NOT NULL,
	"target_id" text NOT NULL,
	"reported_user_id" text,
	"reason" "content_report_reason" NOT NULL,
	"note" text,
	"snapshot" jsonb NOT NULL,
	"status" "content_report_status" DEFAULT 'open' NOT NULL,
	"outcome" "content_report_outcome",
	"removal_reason" text,
	"admin_note" text,
	"resolved_by" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_blocks" (
	"blocker_id" text NOT NULL,
	"blocked_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_blocks_blocker_id_blocked_id_pk" PRIMARY KEY("blocker_id","blocked_id"),
	CONSTRAINT "user_blocks_not_self" CHECK ("user_blocks"."blocker_id" <> "user_blocks"."blocked_id")
);
--> statement-breakpoint
ALTER TABLE "blind_reviews" ADD COLUMN "hidden_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "blind_reviews" ADD COLUMN "hidden_by" text;--> statement-breakpoint
ALTER TABLE "blind_reviews" ADD COLUMN "hidden_reason" text;--> statement-breakpoint
ALTER TABLE "content_reports" ADD CONSTRAINT "content_reports_reporter_id_user_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_reports" ADD CONSTRAINT "content_reports_reported_user_id_user_id_fk" FOREIGN KEY ("reported_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_reports" ADD CONSTRAINT "content_reports_resolved_by_user_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_blocks" ADD CONSTRAINT "user_blocks_blocker_id_user_id_fk" FOREIGN KEY ("blocker_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_blocks" ADD CONSTRAINT "user_blocks_blocked_id_user_id_fk" FOREIGN KEY ("blocked_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "content_reports_status_created_idx" ON "content_reports" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "content_reports_target_idx" ON "content_reports" USING btree ("target_type","target_id","status");--> statement-breakpoint
CREATE INDEX "content_reports_reporter_created_idx" ON "content_reports" USING btree ("reporter_id","created_at");--> statement-breakpoint
CREATE INDEX "content_reports_reported_user_idx" ON "content_reports" USING btree ("reported_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "content_reports_open_dedupe_idx" ON "content_reports" USING btree ("reporter_id","target_type","target_id") WHERE "content_reports"."status" = 'open';--> statement-breakpoint
CREATE INDEX "user_blocks_blocked_blocker_idx" ON "user_blocks" USING btree ("blocked_id","blocker_id");--> statement-breakpoint
ALTER TABLE "blind_reviews" ADD CONSTRAINT "blind_reviews_hidden_by_user_id_fk" FOREIGN KEY ("hidden_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;