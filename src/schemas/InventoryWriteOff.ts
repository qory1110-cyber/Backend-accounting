import { z } from 'zod';
import { IsoDateSchema, PaginationQuerySchema } from './globals.js';

export const InventoryWriteOffLineSchema = z.object({
  inventoryItemId: z.string().uuid(),
  qty: z.coerce.number().positive(),
});

export const InventoryWriteOffCreateSchema = z.object({
  writeOffDate: IsoDateSchema,
  inventoryLocationId: z.string().uuid().optional(), // kosong = lokasi bawaan bisnis
  allocationAccountId: z.string().uuid(),
  reference: z.string().max(100).optional(),
  description: z.string().optional(),
  lines: z.array(InventoryWriteOffLineSchema).min(1, 'Minimal 1 baris barang'),
});

export const InventoryWriteOffListQuerySchema = PaginationQuerySchema.extend({
  search: z.string().optional(),
  dateFrom: IsoDateSchema.optional(),
  dateTo: IsoDateSchema.optional(),
});

export const InventoryWriteOffLineResponseSchema = z.object({
  id: z.string().uuid(),
  inventoryItemId: z.string().uuid(),
  itemName: z.string(),
  qty: z.string(),
  unitCost: z.string(),
  subtotal: z.number(),
});

export const InventoryWriteOffResponseSchema = z.object({
  id: z.string().uuid(),
  businessId: z.string().uuid(),
  inventoryLocationId: z.string().uuid(),
  inventoryLocationName: z.string(),
  allocationAccountId: z.string().uuid(),
  allocationAccountName: z.string(),
  writeOffDate: z.string(),
  reference: z.string().nullable(),
  description: z.string().nullable(),
  lines: z.array(InventoryWriteOffLineResponseSchema),
  totalAmount: z.number(),
});

export const InventoryWriteOffSingleResponseSchema = z.object({ data: InventoryWriteOffResponseSchema });
export const InventoryWriteOffParamsSchema = z.object({
  businessId: z.string().uuid(),
  writeOffId: z.string().uuid(),
});