ALTER TABLE "companies" ADD COLUMN "color_slot" smallint;--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_color_slot_check" CHECK ("companies"."color_slot" between 0 and 3);