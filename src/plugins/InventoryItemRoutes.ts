import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  listInventoryItems,
  getInventoryItemById,
  createInventoryItem,
  updateInventoryItem,
  deleteInventoryItem,
} from '../repositories/InventoryItemRepository.js';
import { isPgForeignKeyViolation } from '../libs/safe-error.js';
import { sendData, sendError, sendPaginated } from '../libs/reply.js';
import {
  InventoryItemCreateSchema,
  InventoryItemUpdateSchema,
  InventoryItemListQuerySchema,
  InventoryItemResponseSchema,
  InventoryItemParamsSchema,
} from '../schemas/InventoryItem.js';
import { BusinessParamsSchema } from '../schemas/Business.js';
import {
  Unauthorized,
  Forbidden,
  NotFound,
  Conflict,
  createPaginatedResponseSchema,
  createSingleResponseSchema,
} from '../schemas/globals.js';

const DUPLICATE_CODE_MESSAGE = 'Kode barang sudah dipakai barang lain di bisnis ini';

// READ: semua role. WRITE: admin dan accountant.
export const inventoryItemRoutesPlugin = async (fastify: FastifyInstance) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const writeGuards = [
    fastify.requireAuth,
    fastify.requireBusinessScope,
    fastify.requireRole('admin', 'accountant'),
  ];

  app.get('/:businessId/inventory-items', {
    schema: {
      tags: ['Inventory Item'],
      operationId: 'listInventoryItems',
      security: [{ bearerAuth: [] }],
      params: BusinessParamsSchema,
      querystring: InventoryItemListQuerySchema,
      response: {
        200: createPaginatedResponseSchema(InventoryItemResponseSchema),
        401: Unauthorized,
        404: NotFound,
      },
    },
    preHandler: [fastify.requireAuth, fastify.requireBusinessScope],
    handler: async (req, res) => {
      const { page, pageSize, search } = req.query;
      const { data, total } = await listInventoryItems(req.params.businessId, page, pageSize, { search });
      return sendPaginated(res, data, total, page, pageSize);
    },
  });

  app.post('/:businessId/inventory-items', {
    schema: {
      tags: ['Inventory Item'],
      operationId: 'createInventoryItem',
      security: [{ bearerAuth: [] }],
      params: BusinessParamsSchema,
      body: InventoryItemCreateSchema,
      response: {
        201: createSingleResponseSchema(InventoryItemResponseSchema),
        401: Unauthorized,
        403: Forbidden,
        404: NotFound,
        409: Conflict,
      },
    },
    preHandler: writeGuards,
    handler: async (req, res) => {
      const { result, error } = await createInventoryItem(req.params.businessId, req.body);
      if (error === 'DUPLICATE_CODE') return sendError(res, 409, 'Conflict', DUPLICATE_CODE_MESSAGE);
      return sendData(res, result, 201);
    },
  });

  app.get('/:businessId/inventory-items/:itemId', {
    schema: {
      tags: ['Inventory Item'],
      operationId: 'getInventoryItem',
      security: [{ bearerAuth: [] }],
      params: InventoryItemParamsSchema,
      response: {
        200: createSingleResponseSchema(InventoryItemResponseSchema),
        401: Unauthorized,
        404: NotFound,
      },
    },
    preHandler: [fastify.requireAuth, fastify.requireBusinessScope],
    handler: async (req, res) => {
      const row = await getInventoryItemById(req.params.businessId, req.params.itemId);
      if (!row) return sendError(res, 404, 'NotFound', 'Barang tidak ditemukan');
      return sendData(res, row);
    },
  });

  app.patch('/:businessId/inventory-items/:itemId', {
    schema: {
      tags: ['Inventory Item'],
      operationId: 'updateInventoryItem',
      security: [{ bearerAuth: [] }],
      params: InventoryItemParamsSchema,
      body: InventoryItemUpdateSchema,
      response: {
        200: createSingleResponseSchema(InventoryItemResponseSchema),
        401: Unauthorized,
        403: Forbidden,
        404: NotFound,
        409: Conflict,
      },
    },
    preHandler: writeGuards,
    handler: async (req, res) => {
      const { result, error } = await updateInventoryItem(req.params.businessId, req.params.itemId, req.body);
      if (error === 'NOT_FOUND') return sendError(res, 404, 'NotFound', 'Barang tidak ditemukan');
      if (error === 'DUPLICATE_CODE') return sendError(res, 409, 'Conflict', DUPLICATE_CODE_MESSAGE);
      return sendData(res, result);
    },
  });

  app.delete('/:businessId/inventory-items/:itemId', {
    schema: {
      tags: ['Inventory Item'],
      operationId: 'deleteInventoryItem',
      security: [{ bearerAuth: [] }],
      params: InventoryItemParamsSchema,
      response: { 204: z.null(), 401: Unauthorized, 403: Forbidden, 404: NotFound, 409: Conflict },
    },
    preHandler: writeGuards,
    handler: async (req, res) => {
      try {
        const deleted = await deleteInventoryItem(req.params.businessId, req.params.itemId);
        if (!deleted) return sendError(res, 404, 'NotFound', 'Barang tidak ditemukan');
        return res.code(204).send(null);
      } catch (err) {
        if (isPgForeignKeyViolation(err)) {
          return sendError(res, 409, 'Conflict', 'Barang ini sudah dipakai transaksi sehingga tidak dapat dihapus');
        }
        throw err;
      }
    },
  });
};