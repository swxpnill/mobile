CREATE TABLE "otp_sends" (
	"id" uuid PRIMARY KEY NOT NULL,
	"mobile" text NOT NULL,
	"device_id" uuid,
	"sent_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "otp_sends_mobile_idx" ON "otp_sends" USING btree ("mobile","sent_at");--> statement-breakpoint
CREATE INDEX "otp_sends_device_idx" ON "otp_sends" USING btree ("device_id","sent_at");