-- TON-65 Task 14: email + password is the only sign-in; phone OTP is gone.
-- A person made by phone OTP has no email and can no longer sign in: their phones' sessions and
-- devices go, their memberships stay as rows with no person (inactive), and the person goes.
-- Then people.email is NOT NULL, and mobile_unproven (which kept typed mobiles out of phone OTP) goes.
DELETE FROM "refresh_tokens" WHERE "person_id" IN (SELECT "id" FROM "people" WHERE "email" IS NULL);--> statement-breakpoint
DELETE FROM "person_devices" WHERE "person_id" IN (SELECT "id" FROM "people" WHERE "email" IS NULL);--> statement-breakpoint
DELETE FROM "person_identities" WHERE "person_id" IN (SELECT "id" FROM "people" WHERE "email" IS NULL);--> statement-breakpoint
UPDATE "users" SET "person_id" = NULL, "active" = false WHERE "person_id" IN (SELECT "id" FROM "people" WHERE "email" IS NULL);--> statement-breakpoint
UPDATE "tenants" SET "created_by_person_id" = NULL WHERE "created_by_person_id" IN (SELECT "id" FROM "people" WHERE "email" IS NULL);--> statement-breakpoint
DELETE FROM "people" WHERE "email" IS NULL;--> statement-breakpoint
DROP TABLE "otp_challenges" CASCADE;--> statement-breakpoint
DROP TABLE "otp_sends" CASCADE;--> statement-breakpoint
DROP INDEX "people_mobile_proven_key";--> statement-breakpoint
ALTER TABLE "people" ALTER COLUMN "email" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "people" DROP COLUMN "mobile_unproven";