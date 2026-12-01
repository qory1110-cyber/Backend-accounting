CREATE TABLE "inventory_write_off_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inventory_write_off_id" uuid NOT NULL,
	"inventory_item_id" uuid NOT NULL,
	"line_no" integer DEFAULT 0 NOT NULL,
	"qty" numeric(18, 2) NOT NULL,
	"unit_cost" numeric(18, 2) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_write_offs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"inventory_location_id" uuid NOT NULL,
	"allocation_account_id" uuid NOT NULL,
	"write_off_date" date NOT NULL,
	"reference" varchar(100),
	"description" text,
	"journal_entry_id" uuid NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "inventory_write_off_lines" ADD CONSTRAINT "inventory_write_off_lines_inventory_write_off_id_inventory_write_offs_id_fk" FOREIGN KEY ("inventory_write_off_id") REFERENCES "public"."inventory_write_offs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_write_off_lines" ADD CONSTRAINT "inventory_write_off_lines_inventory_item_id_inventory_items_id_fk" FOREIGN KEY ("inventory_item_id") REFERENCES "public"."inventory_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_write_offs" ADD CONSTRAINT "inventory_write_offs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_write_offs" ADD CONSTRAINT "inventory_write_offs_inventory_location_id_inventory_locations_id_fk" FOREIGN KEY ("inventory_location_id") REFERENCES "public"."inventory_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_write_offs" ADD CONSTRAINT "inventory_write_offs_allocation_account_id_chart_of_accounts_id_fk" FOREIGN KEY ("allocation_account_id") REFERENCES "public"."chart_of_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_write_offs" ADD CONSTRAINT "inventory_write_offs_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;