import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  listInventoryWriteOffs,
  getInventoryWriteOffById,
  createInventoryWriteOff,
  deleteInventoryWriteOff,
} from '../repositories/InventoryWriteOffRepository.js';
import { sendData, sendError, sendPaginated } from '../libs/reply.js';
import {
  InventoryWriteOffCreateSchema,
  InventoryWriteOffListQuerySchema,
  InventoryWriteOffResponseSchema,
  InventoryWriteOffSingleResponseSchema,
  InventoryWriteOffParamsSchema,
} from '../schemas/InventoryWriteOff.js';
import { BusinessParamsSchema } from '../schemas/Business.js';
import { Unauthorized, Forbidden, NotFound, BadRequest, createPaginatedResponseSchema } from '../schemas/globals.js';
import { periodLockedMessage } from '../libs/period-lock.js';

// Write-off memposting jurnal saat dibuat dan tidak bisa diedit (koreksi: hapus lalu buat ulang).
// Write dibuka untuk admin + accountant.
export const inventoryWriteOffRoutesPlugin = async (fastify: FastifyInstance): Promise<void> => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const writeGuards = [
    fastify.requireAuth,
    fastify.requireBusinessScope,
    fastify.requireRole('admin', 'accountant'),
  ];

  app.get('/:businessId/inventory-write-offs', {
    schema: {
      tags: ['Inventory Write-off'],
      operationId: 'listInventoryWriteOffs',
      security: [{ bearerAuth: [] }],
      params: BusinessParamsSchema,
      querystring: InventoryWriteOffListQuerySchema,
      response: { 200: createPaginatedResponseSchema(InventoryWriteOffResponseSchema), 401: Unauthorized, 404: NotFound },
    },
    preHandler: [fastify.requireAuth, fastify.requireBusinessScope],
    handler: async (req, res) => {
      const { page, pageSize, search, dateFrom, dateTo } = req.query;
      const { data, total } = await listInventoryWriteOffs(req.params.businessId, page, pageSize, {
        search,
        dateFrom,
        dateTo,
      });
      return sendPaginated(res, data, total, page, pageSize);
    },
  });

  app.get('/:businessId/inventory-write-offs/:writeOffId', {
    schema: {
      tags: ['Inventory Write-off'],
      operationId: 'getInventoryWriteOff',
      security: [{ bearerAuth: [] }],
      params: InventoryWriteOffParamsSchema,
      response: { 200: InventoryWriteOffSingleResponseSchema, 401: Unauthorized, 404: NotFound },
    },
    preHandler: [fastify.requireAuth, fastify.requireBusinessScope],
    handler: async (req, res) => {
      const row = await getInventoryWriteOffById(req.params.businessId, req.params.writeOffId);
      if (!row) return sendError(res, 404, 'NotFound', 'Write-off tidak ditemukan');
      return sendData(res, row);
    },
  });

  app.post('/:businessId/inventory-write-offs', {
    schema: {
      tags: ['Inventory Write-off'],
      operationId: 'createInventoryWriteOff',
      security: [{ bearerAuth: [] }],
      params: BusinessParamsSchema,
      body: InventoryWriteOffCreateSchema,
      response: {
        201: InventoryWriteOffSingleResponseSchema,
        400: BadRequest,
        401: Unauthorized,
        403: Forbidden,
        404: NotFound,
      },
    },
    preHandler: writeGuards,
    handler: async (req, res) => {
      const out = await createInventoryWriteOff(req.params.businessId, req.body);
      if (out.error === 'PERIOD_LOCKED') {
        return sendError(res, 400, 'BadRequest', periodLockedMessage(out.lockedUntil, 'create'));
      }
      if (out.error === 'INSUFFICIENT_STOCK') {
        return sendError(
          res,
          400,
          'BadRequest',
          `Stok "${out.itemName}" di lokasi ini tidak cukup (tersedia ${out.available})`,
        );
      }
      const { result, error } = out;
      if (error === 'INVALID_LOCATION') return sendError(res, 400, 'BadRequest', 'Lokasi persediaan tidak valid di bisnis ini');
      if (error === 'INVALID_ACCOUNT') return sendError(res, 400, 'BadRequest', 'Akun alokasi harus bertipe Expense di bisnis ini');
      if (error === 'INVALID_ITEM') return sendError(res, 400, 'BadRequest', 'Ada barang yang tidak valid di bisnis ini');
      if (error === 'NO_INVENTORY_ACCOUNT') return sendError(res, 400, 'BadRequest', 'Akun Persediaan (kode 1400) tidak ditemukan di Chart of Accounts');
      if (error === 'ZERO_TOTAL') return sendError(res, 400, 'BadRequest', 'Total write-off 0: barang belum punya harga rata-rata (belum ada Faktur Pembelian approved)');
      return sendData(res, result, 201);
    },
  });

  app.delete('/:businessId/inventory-write-offs/:writeOffId', {
    schema: {
      tags: ['Inventory Write-off'],
      operationId: 'deleteInventoryWriteOff',
      security: [{ bearerAuth: [] }],
      params: InventoryWriteOffParamsSchema,
      response: { 204: z.null(), 400: BadRequest, 401: Unauthorized, 403: Forbidden, 404: NotFound },
    },
    preHandler: writeGuards,
    handler: async (req, res) => {
      const result = await deleteInventoryWriteOff(req.params.businessId, req.params.writeOffId);
      if (result.lockedUntil) {
        return sendError(res, 400, 'BadRequest', periodLockedMessage(result.lockedUntil, 'delete'));
      }
      if (!result.deleted) return sendError(res, 404, 'NotFound', 'Write-off tidak ditemukan');
      return res.code(204).send(null);
    },
  });
};