import { z } from 'zod';
import { IsoDateSchema, PaginationQuerySchema } from './globals.js';

export const InventoryTransferLineSchema = z.object({
  inventoryItemId: z.string().uuid(),
  qty: z.coerce.number().positive(),
});

export const InventoryTransferCreateSchema = z.object({
  transferDate: IsoDateSchema,
  fromLocationId: z.string().uuid(),
  toLocationId: z.string().uuid(),
  reference: z.string().max(100).optional(),
  description: z.string().optional(),
  lines: z.array(InventoryTransferLineSchema).min(1, 'Minimal 1 baris barang'),
});

// Update: field opsional boleh dikosongkan dengan mengirim null.
export const InventoryTransferUpdateSchema = z.object({
  transferDate: IsoDateSchema.optional(),
  fromLocationId: z.string().uuid().optional(),
  toLocationId: z.string().uuid().optional(),
  reference: z.string().max(100).nullable().optional(),
  description: z.string().nullable().optional(),
  lines: z.array(InventoryTransferLineSchema).min(1, 'Minimal 1 baris barang').optional(),
});

export const InventoryTransferListQuerySchema = PaginationQuerySchema.extend({
  search: z.string().optional(),
  dateFrom: IsoDateSchema.optional(),
  dateTo: IsoDateSchema.optional(),
});

export const InventoryTransferLineResponseSchema = z.object({
  id: z.string().uuid(),
  inventoryItemId: z.string().uuid(),
  itemName: z.string(),
  qty: z.string(),
});

export const InventoryTransferResponseSchema = z.object({
  id: z.string().uuid(),
  businessId: z.string().uuid(),
  fromLocationId: z.string().uuid(),
  fromLocationName: z.string(),
  toLocationId: z.string().uuid(),
  toLocationName: z.string(),
  transferDate: z.string(),
  reference: z.string().nullable(),
  description: z.string().nullable(),
  totalQty: z.number(),
  lines: z.array(InventoryTransferLineResponseSchema),
});

export const InventoryTransferSingleResponseSchema = z.object({ data: InventoryTransferResponseSchema });
export const InventoryTransferParamsSchema = z.object({
  businessId: z.string().uuid(),
  transferId: z.string().uuid(),
});