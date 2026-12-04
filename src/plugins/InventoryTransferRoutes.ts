import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  listInventoryTransfers,
  getInventoryTransferById,
  createInventoryTransfer,
  updateInventoryTransfer,
  deleteInventoryTransfer,
} from '../repositories/InventoryTransferRepository.js';
import { sendData, sendError, sendPaginated } from '../libs/reply.js';
import {
  InventoryTransferCreateSchema,
  InventoryTransferUpdateSchema,
  InventoryTransferListQuerySchema,
  InventoryTransferResponseSchema,
  InventoryTransferSingleResponseSchema,
  InventoryTransferParamsSchema,
} from '../schemas/InventoryTransfer.js';
import { BusinessParamsSchema } from '../schemas/Business.js';
import { Unauthorized, Forbidden, NotFound, BadRequest, createPaginatedResponseSchema } from '../schemas/globals.js';

const ERROR_MESSAGES = {
  SAME_LOCATION: 'Lokasi asal dan tujuan tidak boleh sama',
  INVALID_LOCATION: 'Lokasi asal atau tujuan tidak ditemukan di bisnis ini',
  INVALID_ITEM: 'Ada barang di baris yang tidak ditemukan di bisnis ini',
} as const;

function negativeStockMessage(n: { itemName: string; locationName: string; shortfall: number }) {
  return `Stok "${n.itemName}" di lokasi "${n.locationName}" tidak cukup (kurang ${n.shortfall})`;
}

// Transfer tidak memposting jurnal (nilai persediaan hanya berpindah lokasi). Write dibuka untuk admin + accountant.
export const inventoryTransferRoutesPlugin = async (fastify: FastifyInstance): Promise<void> => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const writeGuards = [
    fastify.requireAuth,
    fastify.requireBusinessScope,
    fastify.requireRole('admin', 'accountant'),
  ];

  app.get('/:businessId/inventory-transfers', {
    schema: {
      tags: ['Inventory Transfer'],
      operationId: 'listInventoryTransfers',
      security: [{ bearerAuth: [] }],
      params: BusinessParamsSchema,
      querystring: InventoryTransferListQuerySchema,
      response: {
        200: createPaginatedResponseSchema(InventoryTransferResponseSchema),
        401: Unauthorized,
        404: NotFound,
      },
    },
    preHandler: [fastify.requireAuth, fastify.requireBusinessScope],
    handler: async (req, res) => {
      const { page, pageSize, search, dateFrom, dateTo } = req.query;
      const { data, total } = await listInventoryTransfers(req.params.businessId, page, pageSize, {
        search,
        dateFrom,
        dateTo,
      });
      return sendPaginated(res, data, total, page, pageSize);
    },
  });

  app.get('/:businessId/inventory-transfers/:transferId', {
    schema: {
      tags: ['Inventory Transfer'],
      operationId: 'getInventoryTransfer',
      security: [{ bearerAuth: [] }],
      params: InventoryTransferParamsSchema,
      response: { 200: InventoryTransferSingleResponseSchema, 401: Unauthorized, 404: NotFound },
    },
    preHandler: [fastify.requireAuth, fastify.requireBusinessScope],
    handler: async (req, res) => {
      const row = await getInventoryTransferById(req.params.businessId, req.params.transferId);
      if (!row) return sendError(res, 404, 'NotFound', 'Transfer tidak ditemukan');
      return sendData(res, row);
    },
  });

  app.post('/:businessId/inventory-transfers', {
    schema: {
      tags: ['Inventory Transfer'],
      operationId: 'createInventoryTransfer',
      security: [{ bearerAuth: [] }],
      params: BusinessParamsSchema,
      body: InventoryTransferCreateSchema,
      response: {
        201: InventoryTransferSingleResponseSchema,
        400: BadRequest,
        401: Unauthorized,
        403: Forbidden,
        404: NotFound,
      },
    },
    preHandler: writeGuards,
    handler: async (req, res) => {
      const out = await createInventoryTransfer(req.params.businessId, req.body);
      if (out.error === 'NEGATIVE_STOCK') return sendError(res, 400, 'BadRequest', negativeStockMessage(out));
      if (out.error) return sendError(res, 400, 'BadRequest', ERROR_MESSAGES[out.error]);
      return sendData(res, out.result, 201);
    },
  });

  app.patch('/:businessId/inventory-transfers/:transferId', {
    schema: {
      tags: ['Inventory Transfer'],
      operationId: 'updateInventoryTransfer',
      security: [{ bearerAuth: [] }],
      params: InventoryTransferParamsSchema,
      body: InventoryTransferUpdateSchema,
      response: {
        200: InventoryTransferSingleResponseSchema,
        400: BadRequest,
        401: Unauthorized,
        403: Forbidden,
        404: NotFound,
      },
    },
    preHandler: writeGuards,
    handler: async (req, res) => {
      const out = await updateInventoryTransfer(req.params.businessId, req.params.transferId, req.body);
      if (out.error === 'NOT_FOUND') return sendError(res, 404, 'NotFound', 'Transfer tidak ditemukan');
      if (out.error === 'NEGATIVE_STOCK') return sendError(res, 400, 'BadRequest', negativeStockMessage(out));
      if (out.error) return sendError(res, 400, 'BadRequest', ERROR_MESSAGES[out.error]);
      return sendData(res, out.result);
    },
  });

  app.delete('/:businessId/inventory-transfers/:transferId', {
    schema: {
      tags: ['Inventory Transfer'],
      operationId: 'deleteInventoryTransfer',
      security: [{ bearerAuth: [] }],
      params: InventoryTransferParamsSchema,
      response: { 204: z.null(), 400: BadRequest, 401: Unauthorized, 403: Forbidden, 404: NotFound },
    },
    preHandler: writeGuards,
    handler: async (req, res) => {
      const result = await deleteInventoryTransfer(req.params.businessId, req.params.transferId);
      if (result.negative) {
        return sendError(
          res,
          400,
          'BadRequest',
          `Transfer tidak dapat dihapus: ${negativeStockMessage(result.negative)} bila dihapus`,
        );
      }
      if (!result.deleted) return sendError(res, 404, 'NotFound', 'Transfer tidak ditemukan');
      return res.code(204).send(null);
    },
  });
};