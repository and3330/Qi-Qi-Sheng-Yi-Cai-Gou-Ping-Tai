ALTER TABLE "admin_users" ADD COLUMN "shop_member_id" integer;--> statement-breakpoint
ALTER TABLE "admin_users" ADD CONSTRAINT "admin_users_shop_member_id_unique" UNIQUE("shop_member_id");