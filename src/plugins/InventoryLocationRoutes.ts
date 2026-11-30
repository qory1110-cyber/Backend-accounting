import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  listInventoryLocations,
  getInventoryLocationById,
  createInventoryLocation,
  updateInventoryLocation,
  deleteInventoryLocation,
} from '../repositories/InventoryLocationRepository.js';
import { isPgForeignKeyViolation } from '../libs/safe-error.js';
import { sendData, sendError, sendPaginated } from '../libs/reply.js';
import {
  InventoryLocationCreateSchema,
  InventoryLocationUpdateSchema,
  InventoryLocationListQuerySchema,
  InventoryLocationResponseSchema,
  InventoryLocationParamsSchema,
} from '../schemas/InventoryLocation.js';
import { BusinessParamsSchema } from '../schemas/Business.js';
import {
  Unauthorized,
  Forbidden,
  NotFound,
  Conflict,
  createPaginatedResponseSchema,
  createSingleResponseSchema,
} from '../schemas/globals.js';

// READ: semua role. WRITE: admin dan accountant.
export const inventoryLocationRoutesPlugin = async (fastify: FastifyInstance) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const writeGuards = [
    fastify.requireAuth,
    fastify.requireBusinessScope,
    fastify.requireRole('admin', 'accountant'),
  ];

  app.get('/:businessId/inventory-locations', {
    schema: {
      tags: ['Inventory Location'],
      operationId: 'listInventoryLocations',
      security: [{ bearerAuth: [] }],
      params: BusinessParamsSchema,
      querystring: InventoryLocationListQuerySchema,
      response: {
        200: createPaginatedResponseSchema(InventoryLocationResponseSchema),
        401: Unauthorized,
        404: NotFound,
      },
    },
    preHandler: [fastify.requireAuth, fastify.requireBusinessScope],
    handler: async (req, res) => {
      const { page, pageSize, search } = req.query;
      const { data, total } = await listInventoryLocations(req.params.businessId, page, pageSize, { search });
      return sendPaginated(res, data, total, page, pageSize);
    },
  });

  app.post('/:businessId/inventory-locations', {
    schema: {
      tags: ['Inventory Location'],
      operationId: 'createInventoryLocation',
      security: [{ bearerAuth: [] }],
      params: BusinessParamsSchema,
      body: InventoryLocationCreateSchema,
      response: {
        201: createSingleResponseSchema(InventoryLocationResponseSchema),
        401: Unauthorized,
        403: Forbidden,
        404: NotFound,
      },
    },
    preHandler: writeGuards,
    handler: async (req, res) => {
      const row = await createInventoryLocation(req.params.businessId, req.body);
      return sendData(res, row, 201);
    },
  });

  app.get('/:businessId/inventory-locations/:locationId', {
    schema: {
      tags: ['Inventory Location'],
      operationId: 'getInventoryLocation',
      security: [{ bearerAuth: [] }],
      params: InventoryLocationParamsSchema,
      response: {
        200: createSingleResponseSchema(InventoryLocationResponseSchema),
        401: Unauthorized,
        404: NotFound,
      },
    },
    preHandler: [fastify.requireAuth, fastify.requireBusinessScope],
    handler: async (req, res) => {
      const row = await getInventoryLocationById(req.params.businessId, req.params.locationId);
      if (!row) return sendError(res, 404, 'NotFound', 'Lokasi persediaan tidak ditemukan');
      return sendData(res, row);
    },
  });

  app.patch('/:businessId/inventory-locations/:locationId', {
    schema: {
      tags: ['Inventory Location'],
      operationId: 'updateInventoryLocation',
      security: [{ bearerAuth: [] }],
      params: InventoryLocationParamsSchema,
      body: InventoryLocationUpdateSchema,
      response: {
        200: createSingleResponseSchema(InventoryLocationResponseSchema),
        401: Unauthorized,
        403: Forbidden,
        404: NotFound,
      },
    },
    preHandler: writeGuards,
    handler: async (req, res) => {
      const row = await updateInventoryLocation(req.params.businessId, req.params.locationId, req.body);
      if (!row) return sendError(res, 404, 'NotFound', 'Lokasi persediaan tidak ditemukan');
      return sendData(res, row);
    },
  });

  app.delete('/:businessId/inventory-locations/:locationId', {
    schema: {
      tags: ['Inventory Location'],
      operationId: 'deleteInventoryLocation',
      security: [{ bearerAuth: [] }],
      params: InventoryLocationParamsSchema,
      response: { 204: z.null(), 401: Unauthorized, 403: Forbidden, 404: NotFound, 409: Conflict },
    },
    preHandler: writeGuards,
    handler: async (req, res) => {
      try {
        const outcome = await deleteInventoryLocation(req.params.businessId, req.params.locationId);
        if (outcome === 'NOT_FOUND') return sendError(res, 404, 'NotFound', 'Lokasi persediaan tidak ditemukan');
        if (outcome === 'IS_DEFAULT') {
          return sendError(res, 409, 'Conflict', 'Lokasi bawaan tidak dapat dihapus, hanya nama dan kodenya yang boleh diubah');
        }
        return res.code(204).send(null);
      } catch (err) {
        if (isPgForeignKeyViolation(err)) {
          return sendError(res, 409, 'Conflict', 'Lokasi ini sudah dipakai transaksi sehingga tidak dapat dihapus');
        }
        throw err;
      }
    },
  });
};