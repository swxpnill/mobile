CREATE TABLE "digest_runs" (
	"tenant_id" uuid NOT NULL,
	"ist_date" date NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "digest_runs_pkey" PRIMARY KEY("tenant_id","ist_date")
);
--> statement-breakpoint
CREATE TABLE "notification_outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"user_id" uuid,
	"notification_id" uuid,
	"order_id" uuid,
	"payload" jsonb NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"last_error" text,
	"ticket_ids" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "notification_outbox_channel_check" CHECK ("notification_outbox"."channel" in ('push', 'whatsapp')),
	CONSTRAINT "notification_outbox_status_check" CHECK ("notification_outbox"."status" in ('pending', 'sent', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"data" jsonb NOT NULL,
	"deep_link" text NOT NULL,
	"order_id" uuid,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "notifications_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('order.created', 'truck.assigned', 'truck.arrived', 'truck.dispatched', 'truck.weighed', 'order.over_tolerance', 'order.short_closed', 'broker.payment_recorded', 'rejection.created', 'orders.aged'))
);
--> statement-breakpoint
CREATE TABLE "push_devices" (
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" text NOT NULL,
	"token" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "push_devices_pkey" PRIMARY KEY("tenant_id","device_id"),
	CONSTRAINT "push_devices_tenant_token_key" UNIQUE("tenant_id","token")
);
--> statement-breakpoint
ALTER TABLE "digest_runs" ADD CONSTRAINT "digest_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_notification_fk" FOREIGN KEY ("tenant_id","notification_id") REFERENCES "public"."notifications"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_devices" ADD CONSTRAINT "push_devices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_devices" ADD CONSTRAINT "push_devices_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_outbox_status_next_idx" ON "notification_outbox" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "notification_outbox_tenant_order_idx" ON "notification_outbox" USING btree ("tenant_id","order_id");--> statement-breakpoint
CREATE INDEX "notifications_tenant_user_created_idx" ON "notifications" USING btree ("tenant_id","user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "notifications_tenant_order_idx" ON "notifications" USING btree ("tenant_id","order_id");--> statement-breakpoint
CREATE INDEX "push_devices_tenant_user_idx" ON "push_devices" USING btree ("tenant_id","user_id");
--> statement-breakpoint
-- The worker's only way across tenants (B4 Ruling 2): security definer, owned by the migration role.
create or replace function public.outbox_due_tenants(p_now timestamptz)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select distinct o.tenant_id
  from public.notification_outbox o
  where o.status = 'pending' and o.next_attempt_at <= p_now
$$;
--> statement-breakpoint
revoke all on function public.outbox_due_tenants(timestamptz) from public;
--> statement-breakpoint
--> statement-breakpoint
create or replace function public.active_tenant_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select t.id from public.tenants t
$$;
--> statement-breakpoint
revoke all on function public.active_tenant_ids() from public;
