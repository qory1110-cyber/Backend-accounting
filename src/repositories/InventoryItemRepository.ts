import { and, eq, ilike, ne, or, sql } from 'drizzle-orm';
import db from '../db/index.js';
import { inventoryItems } from '../db/schema.js';

type ItemRow = typeof inventoryItems.$inferSelect;

type Result<T> =
  | { result: T; error: null }
  | { result: null; error: 'NOT_FOUND' | 'DUPLICATE_CODE' };

function toResponseShape(row: ItemRow) {
  return {
    id: row.id,
    businessId: row.businessId,
    code: row.code,
    name: row.name,
    unitName: row.unitName,
    description: row.description,
    salesUnitPrice: row.salesUnitPrice === null ? null : Number(row.salesUnitPrice),
    purchaseUnitPrice: row.purchaseUnitPrice === null ? null : Number(row.purchaseUnitPrice),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// numeric di Drizzle bertipe string, jadi angka diubah ke string 2 desimal.
function toNumeric(value: number | null | undefined): string | null {
  return value === null || value === undefined ? null : value.toFixed(2);
}

// Kode barang harus unik di dalam satu bisnis (kalau diisi).
async function codeIsTaken(businessId: string, code: string, exceptId?: string): Promise<boolean> {
  const conditions = [eq(inventoryItems.businessId, businessId), eq(inventoryItems.code, code)];
  if (exceptId) conditions.push(ne(inventoryItems.id, exceptId));
  const [row] = await db
    .select({ id: inventoryItems.id })
    .from(inventoryItems)
    .where(and(...conditions))
    .limit(1);
  return !!row;
}

export async function listInventoryItems(
  businessId: string,
  page: number,
  pageSize: number,
  filters: { search?: string },
) {
  const conditions = [eq(inventoryItems.businessId, businessId)];
  if (filters.search) {
    const term = `%${filters.search}%`;
    conditions.push(or(ilike(inventoryItems.name, term), ilike(inventoryItems.code, term))!);
  }
  const whereClause = and(...conditions);

  const [{ count }] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(inventoryItems)
    .where(whereClause);

  const rows = await db
    .select()
    .from(inventoryItems)
    .where(whereClause)
    .orderBy(inventoryItems.name, inventoryItems.id)
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return { data: rows.map(toResponseShape), total: Number(count) };
}

export async function getInventoryItemById(businessId: string, itemId: string) {
  const [row] = await db
    .select()
    .from(inventoryItems)
    .where(and(eq(inventoryItems.id, itemId), eq(inventoryItems.businessId, businessId)))
    .limit(1);
  return row ? toResponseShape(row) : null;
}

export async function createInventoryItem(
  businessId: string,
  data: {
    name: string;
    code?: string;
    unitName?: string;
    description?: string;
    salesUnitPrice?: number;
    purchaseUnitPrice?: number;
  },
): Promise<Result<ReturnType<typeof toResponseShape>>> {
  if (data.code && (await codeIsTaken(businessId, data.code))) {
    return { result: null, error: 'DUPLICATE_CODE' };
  }

  const [row] = await db
    .insert(inventoryItems)
    .values({
      businessId,
      name: data.name,
      code: data.code ? data.code : null,
      unitName: data.unitName ? data.unitName : null,
      description: data.description ? data.description : null,
      salesUnitPrice: toNumeric(data.salesUnitPrice),
      purchaseUnitPrice: toNumeric(data.purchaseUnitPrice),
    })
    .returning();

  return { result: toResponseShape(row), error: null };
}

export async function updateInventoryItem(
  businessId: string,
  itemId: string,
  data: {
    name?: string;
    code?: string | null;
    unitName?: string | null;
    description?: string | null;
    salesUnitPrice?: number | null;
    purchaseUnitPrice?: number | null;
  },
): Promise<Result<ReturnType<typeof toResponseShape>>> {
  const existing = await getInventoryItemById(businessId, itemId);
  if (!existing) return { result: null, error: 'NOT_FOUND' };

  if (data.code && (await codeIsTaken(businessId, data.code, itemId))) {
    return { result: null, error: 'DUPLICATE_CODE' };
  }

  const changes: Partial<typeof inventoryItems.$inferInsert> = { updatedAt: new Date() };
  if (data.name !== undefined) changes.name = data.name;
  if (data.code !== undefined) changes.code = data.code ? data.code : null;
  if (data.unitName !== undefined) changes.unitName = data.unitName ? data.unitName : null;
  if (data.description !== undefined) changes.description = data.description ? data.description : null;
  if (data.salesUnitPrice !== undefined) changes.salesUnitPrice = toNumeric(data.salesUnitPrice);
  if (data.purchaseUnitPrice !== undefined) changes.purchaseUnitPrice = toNumeric(data.purchaseUnitPrice);

  const [row] = await db
    .update(inventoryItems)
    .set(changes)
    .where(and(eq(inventoryItems.id, itemId), eq(inventoryItems.businessId, businessId)))
    .returning();

  return { result: toResponseShape(row), error: null };
}

// Barang yang sudah dipakai transaksi akan ditolak database (foreign key)
// setelah Tahap 3 dan 4, dan route menjawabnya 409.
export async function deleteInventoryItem(businessId: string, itemId: string) {
  const result = await db
    .delete(inventoryItems)
    .where(and(eq(inventoryItems.id, itemId), eq(inventoryItems.businessId, businessId)))
    .returning({ id: inventoryItems.id });
  return result.length > 0;
}