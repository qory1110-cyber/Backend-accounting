import { and, desc, eq, getTableColumns, gte, ilike, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import db from '../db/index.js';
import { inventoryTransfers, inventoryTransferLines, inventoryItems, inventoryLocations } from '../db/schema.js';
import { getStockQty } from '../libs/inventory-stock.js';

type LineInput = { inventoryItemId: string; qty: number };

const round2 = (n: number) => Math.round(n * 100) / 100;

async function isValidLocation(businessId: string, locationId: string) {
  const [row] = await db
    .select({ id: inventoryLocations.id })
    .from(inventoryLocations)
    .where(and(eq(inventoryLocations.id, locationId), eq(inventoryLocations.businessId, businessId)))
    .limit(1);
  return !!row;
}

// Semua barang di baris harus milik bisnis ini.
async function areValidItems(businessId: string, itemIds: string[]) {
  const unique = [...new Set(itemIds)];
  const rows = await db
    .select({ id: inventoryItems.id })
    .from(inventoryItems)
    .where(and(eq(inventoryItems.businessId, businessId), inArray(inventoryItems.id, unique)));
  return rows.length === unique.length;
}

type TransferState = { fromLocationId: string; toLocationId: string; lines: LineInput[] };

// Mengecek apakah stok jadi negatif setelah transfer dibuat/diubah/dihapus.
// next = kondisi transfer sesudah perubahan (null bila dihapus), old = kondisi sebelum perubahan
// (null bila baru dibuat). Stok dihitung tanpa transfer ini, lalu efek kondisi baru ditambahkan.
async function findNegativeStock(
  businessId: string,
  transferId: string | null,
  next: TransferState | null,
  old: TransferState | null,
) {
  const nextQty = new Map<string, number>();
  for (const l of next?.lines ?? []) nextQty.set(l.inventoryItemId, (nextQty.get(l.inventoryItemId) ?? 0) + l.qty);

  const itemIds = [
    ...new Set([...nextQty.keys(), ...(old?.lines ?? []).map((l) => l.inventoryItemId)]),
  ];
  const locationIds = [
    ...new Set(
      [next?.fromLocationId, next?.toLocationId, old?.fromLocationId, old?.toLocationId].filter(
        (v): v is string => !!v,
      ),
    ),
  ];

  for (const locationId of locationIds) {
    const stock = await getStockQty(businessId, locationId, itemIds, transferId ?? undefined);
    for (const itemId of itemIds) {
      let effect = 0;
      if (next) {
        const q = nextQty.get(itemId) ?? 0;
        if (locationId === next.toLocationId) effect += q;
        if (locationId === next.fromLocationId) effect -= q;
      }
      const finalQty = round2((stock.get(itemId) ?? 0) + effect);
      if (finalQty < 0) return { itemId, locationId, shortfall: -finalQty };
    }
  }
  return null;
}

async function describeNegative(neg: { itemId: string; locationId: string; shortfall: number }) {
  const [item] = await db
    .select({ name: inventoryItems.name })
    .from(inventoryItems)
    .where(eq(inventoryItems.id, neg.itemId))
    .limit(1);
  const [location] = await db
    .select({ name: inventoryLocations.name })
    .from(inventoryLocations)
    .where(eq(inventoryLocations.id, neg.locationId))
    .limit(1);
  return { itemName: item?.name ?? '', locationName: location?.name ?? '', shortfall: neg.shortfall };
}

async function getLines(transferId: string) {
  return db
    .select({
      id: inventoryTransferLines.id,
      inventoryItemId: inventoryTransferLines.inventoryItemId,
      itemName: inventoryItems.name,
      qty: inventoryTransferLines.qty,
    })
    .from(inventoryTransferLines)
    .innerJoin(inventoryItems, eq(inventoryTransferLines.inventoryItemId, inventoryItems.id))
    .where(eq(inventoryTransferLines.inventoryTransferId, transferId))
    .orderBy(inventoryTransferLines.lineNo);
}

async function attachComputedFields(row: typeof inventoryTransfers.$inferSelect) {
  const lines = await getLines(row.id);

  const locations = await db
    .select({ id: inventoryLocations.id, name: inventoryLocations.name })
    .from(inventoryLocations)
    .where(inArray(inventoryLocations.id, [row.fromLocationId, row.toLocationId]));
  const nameOf = new Map(locations.map((l) => [l.id, l.name]));

  const totalQty = round2(lines.reduce((sum, l) => sum + Number(l.qty), 0));

  return {
    ...row,
    fromLocationName: nameOf.get(row.fromLocationId) ?? '',
    toLocationName: nameOf.get(row.toLocationId) ?? '',
    totalQty,
    lines,
  };
}

export async function listInventoryTransfers(
  businessId: string,
  page: number,
  pageSize: number,
  filters: { search?: string; dateFrom?: string; dateTo?: string } = {},
) {
  const conds: SQL[] = [eq(inventoryTransfers.businessId, businessId)];
  if (filters.dateFrom) conds.push(gte(inventoryTransfers.transferDate, filters.dateFrom));
  if (filters.dateTo) conds.push(lte(inventoryTransfers.transferDate, filters.dateTo));
  if (filters.search && filters.search.trim()) {
    const pattern = `%${filters.search.trim()}%`;
    conds.push(or(ilike(inventoryTransfers.reference, pattern), ilike(inventoryTransfers.description, pattern))!);
  }
  const where = and(...conds);

  const [{ count }] = await db.select({ count: sql<number>`COUNT(*)` }).from(inventoryTransfers).where(where);

  const rows = await db
    .select(getTableColumns(inventoryTransfers))
    .from(inventoryTransfers)
    .where(where)
    .orderBy(desc(inventoryTransfers.transferDate), desc(inventoryTransfers.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const data = await Promise.all(rows.map(attachComputedFields));
  return { data, total: Number(count) };
}

export async function getInventoryTransferById(businessId: string, transferId: string) {
  const [row] = await db
    .select()
    .from(inventoryTransfers)
    .where(and(eq(inventoryTransfers.id, transferId), eq(inventoryTransfers.businessId, businessId)))
    .limit(1);
  return row ? attachComputedFields(row) : null;
}

export async function createInventoryTransfer(
  businessId: string,
  data: {
    transferDate: string;
    fromLocationId: string;
    toLocationId: string;
    reference?: string;
    description?: string;
    lines: LineInput[];
  },
) {
  const { lines, ...header } = data;

  if (header.fromLocationId === header.toLocationId) {
    return { result: null, error: 'SAME_LOCATION' as const };
  }
  if (
    !(await isValidLocation(businessId, header.fromLocationId)) ||
    !(await isValidLocation(businessId, header.toLocationId))
  ) {
    return { result: null, error: 'INVALID_LOCATION' as const };
  }
  if (!(await areValidItems(businessId, lines.map((l) => l.inventoryItemId)))) {
    return { result: null, error: 'INVALID_ITEM' as const };
  }

  const negative = await findNegativeStock(
    businessId,
    null,
    { fromLocationId: header.fromLocationId, toLocationId: header.toLocationId, lines },
    null,
  );
  if (negative) {
    return { result: null, error: 'NEGATIVE_STOCK' as const, ...(await describeNegative(negative)) };
  }

  const id = await db.transaction(async (tx) => {
    const [transfer] = await tx
      .insert(inventoryTransfers)
      .values({ businessId, ...header } as typeof inventoryTransfers.$inferInsert)
      .returning();

    await tx.insert(inventoryTransferLines).values(
      lines.map((l, i) => ({
        inventoryTransferId: transfer.id,
        lineNo: i,
        inventoryItemId: l.inventoryItemId,
        qty: l.qty.toString(),
      })),
    );
    return transfer.id;
  });

  return { result: await getInventoryTransferById(businessId, id), error: null };
}

export async function updateInventoryTransfer(
  businessId: string,
  transferId: string,
  data: Partial<{
    transferDate: string;
    fromLocationId: string;
    toLocationId: string;
    reference: string | null;
    description: string | null;
    lines: LineInput[];
  }>,
) {
  const [existing] = await db
    .select()
    .from(inventoryTransfers)
    .where(and(eq(inventoryTransfers.id, transferId), eq(inventoryTransfers.businessId, businessId)))
    .limit(1);
  if (!existing) return { result: null, error: 'NOT_FOUND' as const };

  const { lines, ...header } = data;

  const oldLines = (await getLines(transferId)).map((l) => ({
    inventoryItemId: l.inventoryItemId,
    qty: Number(l.qty),
  }));
  const effectiveFrom = header.fromLocationId ?? existing.fromLocationId;
  const effectiveTo = header.toLocationId ?? existing.toLocationId;
  const effectiveLines = lines ?? oldLines;

  if (effectiveFrom === effectiveTo) return { result: null, error: 'SAME_LOCATION' as const };
  if (
    (header.fromLocationId && !(await isValidLocation(businessId, header.fromLocationId))) ||
    (header.toLocationId && !(await isValidLocation(businessId, header.toLocationId)))
  ) {
    return { result: null, error: 'INVALID_LOCATION' as const };
  }
  if (lines && !(await areValidItems(businessId, lines.map((l) => l.inventoryItemId)))) {
    return { result: null, error: 'INVALID_ITEM' as const };
  }

  const negative = await findNegativeStock(
    businessId,
    transferId,
    { fromLocationId: effectiveFrom, toLocationId: effectiveTo, lines: effectiveLines },
    { fromLocationId: existing.fromLocationId, toLocationId: existing.toLocationId, lines: oldLines },
  );
  if (negative) {
    return { result: null, error: 'NEGATIVE_STOCK' as const, ...(await describeNegative(negative)) };
  }

  await db.transaction(async (tx) => {
    await tx
      .update(inventoryTransfers)
      .set({ ...header, updatedAt: new Date() })
      .where(eq(inventoryTransfers.id, transferId));
    if (lines) {
      await tx.delete(inventoryTransferLines).where(eq(inventoryTransferLines.inventoryTransferId, transferId));
      await tx.insert(inventoryTransferLines).values(
        lines.map((l, i) => ({
          inventoryTransferId: transferId,
          lineNo: i,
          inventoryItemId: l.inventoryItemId,
          qty: l.qty.toString(),
        })),
      );
    }
  });

  return { result: await getInventoryTransferById(businessId, transferId), error: null };
}

// Hapus ditolak bila stok di lokasi tujuan akan menjadi negatif (barangnya sudah dipakai).
export async function deleteInventoryTransfer(businessId: string, transferId: string) {
  const [existing] = await db
    .select()
    .from(inventoryTransfers)
    .where(and(eq(inventoryTransfers.id, transferId), eq(inventoryTransfers.businessId, businessId)))
    .limit(1);
  if (!existing) return { deleted: false, negative: null };

  const oldLines = (await getLines(transferId)).map((l) => ({
    inventoryItemId: l.inventoryItemId,
    qty: Number(l.qty),
  }));

  const negative = await findNegativeStock(businessId, transferId, null, {
    fromLocationId: existing.fromLocationId,
    toLocationId: existing.toLocationId,
    lines: oldLines,
  });
  if (negative) return { deleted: false, negative: await describeNegative(negative) };

  await db.delete(inventoryTransfers).where(eq(inventoryTransfers.id, transferId));
  return { deleted: true, negative: null };
}