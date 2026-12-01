import { z } from 'zod';
import { PaginationQuerySchema } from './globals.js';

const priceField = z.number().min(0, 'Harga tidak boleh negatif');

export const InventoryItemCreateSchema = z.object({
  name: z.string().trim().min(1, 'Nama barang wajib diisi').max(225),
  code: z.string().trim().max(50).optional(),
  unitName: z.string().trim().max(50).optional(),
  description: z.string().trim().optional(),
  salesUnitPrice: priceField.optional(),
  purchaseUnitPrice: priceField.optional(),
});

// PATCH: semua field opsional, field yang boleh kosong menerima null.
export const InventoryItemUpdateSchema = z.object({
  name: z.string().trim().min(1, 'Nama barang wajib diisi').max(225).optional(),
  code: z.string().trim().max(50).nullable().optional(),
  unitName: z.string().trim().max(50).nullable().optional(),
  description: z.string().trim().nullable().optional(),
  salesUnitPrice: priceField.nullable().optional(),
  purchaseUnitPrice: priceField.nullable().optional(),
});

export const InventoryItemListQuerySchema = PaginationQuerySchema.extend({
  search: z.string().trim().optional(), // nama atau kode barang
});

export const InventoryItemResponseSchema = z.object({
  id: z.string().uuid(),
  businessId: z.string().uuid(),
  code: z.string().nullable(),
  name: z.string(),
  unitName: z.string().nullable(),
  description: z.string().nullable(),
  salesUnitPrice: z.number().nullable(),
  purchaseUnitPrice: z.number().nullable(),
  updatedAt: z.string(),
  qtyOnHand: z.number(), // total stok di semua lokasi
  averageCost: z.number(), // harga rata-rata tertimbang dari Faktur Pembelian approved
});

export const InventoryItemParamsSchema = z.object({
  businessId: z.string().uuid(),
  itemId: z.string().uuid(),
});