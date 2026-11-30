ALTER TABLE "goods_receipt_lines" ADD COLUMN "inventory_item_id" uuid;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD COLUMN "inventory_location_id" uuid;--> statement-breakpoint
UPDATE "goods_receipts" gr
SET "inventory_location_id" = il."id"
FROM "inventory_locations" il
WHERE il."business_id" = gr."business_id" AND il."is_default" = true;--> statement-breakpoint
ALTER TABLE "goods_receipts" ALTER COLUMN "inventory_location_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_inventory_item_id_inventory_items_id_fk" FOREIGN KEY ("inventory_item_id") REFERENCES "public"."inventory_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_inventory_location_id_inventory_locations_id_fk" FOREIGN KEY ("inventory_location_id") REFERENCES "public"."inventory_locations"("id") ON DELETE no action ON UPDATE no action;