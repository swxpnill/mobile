ALTER TABLE "devices" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "devices" CASCADE;--> statement-breakpoint
ALTER TABLE "refresh_tokens" DROP CONSTRAINT "refresh_tokens_tenant_id_tenants_id_fk";
--> statement-breakpoint
ALTER TABLE "refresh_tokens" DROP CONSTRAINT "refresh_tokens_user_fk";
--> statement-breakpoint
DROP INDEX "refresh_tokens_user_idx";--> statement-breakpoint
-- Any token issued by the old code after 0008 has no person: drop it (sign in again).
DELETE FROM "refresh_tokens" WHERE "person_id" IS NULL;--> statement-breakpoint
ALTER TABLE "refresh_tokens" ALTER COLUMN "person_id" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "refresh_tokens_person_device_idx" ON "refresh_tokens" USING btree ("person_id","device_id");--> statement-breakpoint
ALTER TABLE "refresh_tokens" DROP COLUMN "tenant_id";--> statement-breakpoint
ALTER TABLE "refresh_tokens" DROP COLUMN "user_id";