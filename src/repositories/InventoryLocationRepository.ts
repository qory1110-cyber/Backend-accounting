import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import db from '../db/index.js';
import { inventoryLocations } from '../db/schema.js';

type LocationRow = typeof inventoryLocations.$inferSelect;

function toResponseShape(row: LocationRow) {
  return {
    id: row.id,
    businessId: row.businessId,
    code: row.code,
    name: row.name,
    isDefault: row.isDefault,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listInventoryLocations(
  businessId: string,
  page: number,
  pageSize: number,
  filters: { search?: string },
) {
  const conditions = [eq(inventoryLocations.businessId, businessId)];
  if (filters.search) {
    const term = `%${filters.search}%`;
    conditions.push(or(ilike(inventoryLocations.name, term), ilike(inventoryLocations.code, term))!);
  }
  const whereClause = and(...conditions);

  const [{ count }] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(inventoryLocations)
    .where(whereClause);

  // Lokasi bawaan selalu di paling atas, sisanya urut nama.
  const rows = await db
    .select()
    .from(inventoryLocations)
    .where(whereClause)
    .orderBy(desc(inventoryLocations.isDefault), inventoryLocations.name, inventoryLocations.id)
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return { data: rows.map(toResponseShape), total: Number(count) };
}

export async function getInventoryLocationById(businessId: string, locationId: string) {
  const [row] = await db
    .select()
    .from(inventoryLocations)
    .where(and(eq(inventoryLocations.id, locationId), eq(inventoryLocations.businessId, businessId)))
    .limit(1);
  return row ? toResponseShape(row) : null;
}

export async function createInventoryLocation(
  businessId: string,
  data: { name: string; code?: string },
) {
  const [row] = await db
    .insert(inventoryLocations)
    .values({
      businessId,
      name: data.name,
      code: data.code ? data.code : null,
      isDefault: false,
    })
    .returning();
  return toResponseShape(row);
}

export async function updateInventoryLocation(
  businessId: string,
  locationId: string,
  data: { name?: string; code?: string | null },
) {
  const changes: Partial<typeof inventoryLocations.$inferInsert> = { updatedAt: new Date() };
  if (data.name !== undefined) changes.name = data.name;
  if (data.code !== undefined) changes.code = data.code ? data.code : null;

  const [row] = await db
    .update(inventoryLocations)
    .set(changes)
    .where(and(eq(inventoryLocations.id, locationId), eq(inventoryLocations.businessId, businessId)))
    .returning();
  return row ? toResponseShape(row) : null;
}

// Lokasi bawaan tidak boleh dihapus. Lokasi yang sudah dipakai transaksi
// akan ditolak database (foreign key) setelah tahap berikutnya selesai,
// dan route menjawabnya 409.
export async function deleteInventoryLocation(
  businessId: string,
  locationId: string,
): Promise<'OK' | 'NOT_FOUND' | 'IS_DEFAULT'> {
  const [existing] = await db
    .select({ isDefault: inventoryLocations.isDefault })
    .from(inventoryLocations)
    .where(and(eq(inventoryLocations.id, locationId), eq(inventoryLocations.businessId, businessId)))
    .limit(1);
  if (!existing) return 'NOT_FOUND';
  if (existing.isDefault) return 'IS_DEFAULT';

  await db
    .delete(inventoryLocations)
    .where(and(eq(inventoryLocations.id, locationId), eq(inventoryLocations.businessId, businessId)));
  return 'OK';
}