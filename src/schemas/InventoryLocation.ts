import { z } from 'zod';
import { PaginationQuerySchema } from './globals.js';

export const InventoryLocationCreateSchema = z.object({
  name: z.string().trim().min(1, 'Nama lokasi wajib diisi').max(225),
  code: z.string().trim().max(50).optional(),
});

// PATCH: semua field opsional. code boleh null supaya bisa dikosongkan.
export const InventoryLocationUpdateSchema = z.object({
  name: z.string().trim().min(1, 'Nama lokasi wajib diisi').max(225).optional(),
  code: z.string().trim().max(50).nullable().optional(),
});

export const InventoryLocationListQuerySchema = PaginationQuerySchema.extend({
  search: z.string().trim().optional(), // nama atau kode lokasi
});

export const InventoryLocationResponseSchema = z.object({
  id: z.string().uuid(),
  businessId: z.string().uuid(),
  code: z.string().nullable(),
  name: z.string(),
  isDefault: z.boolean(),
  updatedAt: z.string(),
});

export const InventoryLocationParamsSchema = z.object({
  businessId: z.string().uuid(),
  locationId: z.string().uuid(),
});