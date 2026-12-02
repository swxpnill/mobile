CREATE TABLE "people" (
	"id" uuid PRIMARY KEY NOT NULL,
	"mobile" text NOT NULL,
	"name" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "people_mobile_key" UNIQUE("mobile")
);
--> statement-breakpoint
CREATE TABLE "person_devices" (
	"id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"name" text,
	"created_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "person_devices_pkey" PRIMARY KEY("id","person_id")
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "created_by_person_id" uuid;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "plan" text DEFAULT 'trial' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "trial_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "person_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "joined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "declined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "invited_by" uuid;--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD COLUMN "person_id" uuid;--> statement-breakpoint
ALTER TABLE "person_devices" ADD CONSTRAINT "person_devices_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "person_devices_person_idx" ON "person_devices" USING btree ("person_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "users_person_idx" ON "users" USING btree ("person_id");--> statement-breakpoint
-- TON-62 data: one person per mobile that has a joined membership (a user who has signed in);
-- pending invitations (never signed in) stay unlinked until accepted.
INSERT INTO "people" ("id", "mobile", "name", "created_at", "updated_at")
SELECT DISTINCT ON (u."mobile") gen_random_uuid(), u."mobile", u."name", u."created_at", u."updated_at"
FROM "users" u
WHERE u."last_seen_at" IS NOT NULL
ORDER BY u."mobile", u."updated_at" DESC
ON CONFLICT ("mobile") DO NOTHING;
--> statement-breakpoint
UPDATE "users" u
SET "person_id" = p."id", "joined_at" = COALESCE(u."last_seen_at", u."invited_at")
FROM "people" p
WHERE p."mobile" = u."mobile" AND u."last_seen_at" IS NOT NULL;
--> statement-breakpoint
-- The per-tenant phones become per-person phones (0009 drops "devices").
INSERT INTO "person_devices" ("id", "person_id", "created_at", "last_seen_at")
SELECT DISTINCT ON (d."id", u."person_id") d."id", u."person_id", d."created_at", d."last_seen_at"
FROM "devices" d
JOIN "users" u ON u."id" = d."user_id" AND u."tenant_id" = d."tenant_id"
WHERE u."person_id" IS NOT NULL
ORDER BY d."id", u."person_id", d."last_seen_at" DESC;
--> statement-breakpoint
-- Refresh tokens move from (tenant, user) to (person, phone): everyone signs in once more (pre-launch).
DELETE FROM "refresh_tokens";
--> statement-breakpoint
UPDATE "tenants" SET "trial_ends_at" = "created_at" + interval '60 days' WHERE "trial_ends_at" IS NULL;
