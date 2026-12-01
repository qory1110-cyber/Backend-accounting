import { randomUUID } from 'node:crypto';
import { and, desc, eq, getTableColumns, gte, ilike, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import db from '../db/index.js';
import {
  inventoryWriteOffs,
  inventoryWriteOffLines,
  inventoryItems,
  inventoryLocations,
  chartOfAccounts,
  journalEntries,
  journalEntryLines,
} from '../db/schema.js';
import { findLockedUntil } from '../libs/period-lock.js';
import { getAverageCosts, getStockQty } from '../libs/inventory-stock.js';

type LineInput = { inventoryItemId: string; qty: number };

// Kode akun Persediaan bawaan (Asset), sama seperti di Purchase Invoice.
const INVENTORY_ACCOUNT_CODE = '1400';

const round2 = (n: number) => Math.round(n * 100) / 100;

async function isValidLocation(businessId: string, locationId: string) {
  const [row] = await db
    .select({ id: inventoryLocations.id })
    .from(inventoryLocations)
    .where(and(eq(inventoryLocations.id, locationId), eq(inventoryLocations.businessId, businessId)))
    .limit(1);
  return !!row;
}

async function getDefaultLocationId(businessId: string) {
  const [row] = await db
    .select({ id: inventoryLocations.id })
    .from(inventoryLocations)
    .where(and(eq(inventoryLocations.businessId, businessId), eq(inventoryLocations.isDefault, true)))
    .limit(1);
  return row?.id ?? null;
}

// Akun alokasi harus milik bisnis ini dan berkategori Expense.
async function isValidExpenseAccount(businessId: string, accountId: string) {
  const [row] = await db
    .select({ id: chartOfAccounts.id })
    .from(chartOfAccounts)
    .where(
      and(
        eq(chartOfAccounts.id, accountId),
        eq(chartOfAccounts.businessId, businessId),
        eq(chartOfAccounts.category, 'Expense'),
      ),
    )
    .limit(1);
  return !!row;
}

async function attachComputedFields(row: typeof inventoryWriteOffs.$inferSelect) {
  const lines = await db
    .select({
      id: inventoryWriteOffLines.id,
      inventoryItemId: inventoryWriteOffLines.inventoryItemId,
      itemName: inventoryItems.name,
      qty: inventoryWriteOffLines.qty,
      unitCost: inventoryWriteOffLines.unitCost,
    })
    .from(inventoryWriteOffLines)
    .innerJoin(inventoryItems, eq(inventoryWriteOffLines.inventoryItemId, inventoryItems.id))
    .where(eq(inventoryWriteOffLines.inventoryWriteOffId, row.id))
    .orderBy(inventoryWriteOffLines.lineNo);

  const linesOut = lines.map((l) => ({ ...l, subtotal: round2(Number(l.qty) * Number(l.unitCost)) }));
  const totalAmount = round2(linesOut.reduce((sum, l) => sum + l.subtotal, 0));

  const [location] = await db
    .select({ name: inventoryLocations.name })
    .from(inventoryLocations)
    .where(eq(inventoryLocations.id, row.inventoryLocationId))
    .limit(1);

  const [account] = await db
    .select({ name: chartOfAccounts.name })
    .from(chartOfAccounts)
    .where(eq(chartOfAccounts.id, row.allocationAccountId))
    .limit(1);

  return {
    ...row,
    inventoryLocationName: location?.name ?? '',
    allocationAccountName: account?.name ?? '',
    lines: linesOut,
    totalAmount,
  };
}

export async function listInventoryWriteOffs(
  businessId: string,
  page: number,
  pageSize: number,
  filters: { search?: string; dateFrom?: string; dateTo?: string } = {},
) {
  const conds: SQL[] = [eq(inventoryWriteOffs.businessId, businessId)];
  if (filters.dateFrom) conds.push(gte(inventoryWriteOffs.writeOffDate, filters.dateFrom));
  if (filters.dateTo) conds.push(lte(inventoryWriteOffs.writeOffDate, filters.dateTo));
  if (filters.search && filters.search.trim()) {
    const pattern = `%${filters.search.trim()}%`;
    conds.push(or(ilike(inventoryWriteOffs.reference, pattern), ilike(inventoryWriteOffs.description, pattern))!);
  }
  const where = and(...conds);

  const [{ count }] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(inventoryWriteOffs)
    .where(where);

  const rows = await db
    .select(getTableColumns(inventoryWriteOffs))
    .from(inventoryWriteOffs)
    .where(where)
    .orderBy(desc(inventoryWriteOffs.writeOffDate), desc(inventoryWriteOffs.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const data = await Promise.all(rows.map(attachComputedFields));
  return { data, total: Number(count) };
}

export async function getInventoryWriteOffById(businessId: string, writeOffId: string) {
  const [row] = await db
    .select()
    .from(inventoryWriteOffs)
    .where(and(eq(inventoryWriteOffs.id, writeOffId), eq(inventoryWriteOffs.businessId, businessId)))
    .limit(1);
  return row ? attachComputedFields(row) : null;
}

// Posting jurnal saat dibuat: Debit akun alokasi (Expense), Kredit Persediaan per barang,
// sebesar qty x harga rata-rata saat itu.
export async function createInventoryWriteOff(
  businessId: string,
  data: {
    writeOffDate: string;
    inventoryLocationId?: string;
    allocationAccountId: string;
    reference?: string;
    description?: string;
    lines: LineInput[];
  },
) {
  const { lines, inventoryLocationId, ...header } = data;

  const locationId = inventoryLocationId ?? (await getDefaultLocationId(businessId));
  if (!locationId || !(await isValidLocation(businessId, locationId))) {
    return { result: null, error: 'INVALID_LOCATION' as const };
  }
  if (!(await isValidExpenseAccount(businessId, header.allocationAccountId))) {
    return { result: null, error: 'INVALID_ACCOUNT' as const };
  }

  const itemIds = [...new Set(lines.map((l) => l.inventoryItemId))];
  const items = await db
    .select({ id: inventoryItems.id, name: inventoryItems.name })
    .from(inventoryItems)
    .where(and(eq(inventoryItems.businessId, businessId), inArray(inventoryItems.id, itemIds)));
  if (items.length !== itemIds.length) return { result: null, error: 'INVALID_ITEM' as const };
  const itemNames = new Map(items.map((i) => [i.id, i.name]));

  const lockedUntil = await findLockedUntil(businessId, [], header.writeOffDate);
  if (lockedUntil) return { result: null, error: 'PERIOD_LOCKED' as const, lockedUntil };

  const [inventoryAccount] = await db
    .select({ id: chartOfAccounts.id })
    .from(chartOfAccounts)
    .where(
      and(
        eq(chartOfAccounts.businessId, businessId),
        eq(chartOfAccounts.code, INVENTORY_ACCOUNT_CODE),
        eq(chartOfAccounts.category, 'Asset'),
      ),
    )
    .limit(1);
  if (!inventoryAccount) return { result: null, error: 'NO_INVENTORY_ACCOUNT' as const };

  // Qty barang yang sama di beberapa baris dijumlahkan dulu sebelum dicek ke stok.
  const requested = new Map<string, number>();
  for (const l of lines) requested.set(l.inventoryItemId, (requested.get(l.inventoryItemId) ?? 0) + l.qty);

  const stock = await getStockQty(businessId, locationId, itemIds);
  for (const [itemId, qty] of requested) {
    const available = stock.get(itemId) ?? 0;
    if (qty > available) {
      return {
        result: null,
        error: 'INSUFFICIENT_STOCK' as const,
        itemName: itemNames.get(itemId) ?? '',
        available,
      };
    }
  }

  const costs = await getAverageCosts(businessId, itemIds);
  const computed = lines.map((l) => {
    const unitCost = costs.get(l.inventoryItemId) ?? 0;
    return { ...l, unitCost, subtotal: round2(l.qty * unitCost) };
  });
  const totalAmount = round2(computed.reduce((sum, l) => sum + l.subtotal, 0));
  if (totalAmount <= 0) return { result: null, error: 'ZERO_TOTAL' as const };

  // ID dibuat di awal supaya jurnal bisa menyimpan sourceId sebelum write-off-nya ada.
  const writeOffId = randomUUID();

  await db.transaction(async (tx) => {
    const [journalEntry] = await tx
      .insert(journalEntries)
      .values({
        businessId,
        entryDate: header.writeOffDate,
        reference: header.reference,
        sourceModule: 'inventory_write_off',
        sourceId: writeOffId,
        description: header.reference ?? 'Penghapusan Persediaan',
      })
      .returning();

    // Debit: akun alokasi sebesar total.
    await tx.insert(journalEntryLines).values({
      journalEntryId: journalEntry.id,
      accountId: header.allocationAccountId,
      debit: totalAmount.toFixed(2),
      credit: '0.00',
    });

    // Kredit: Persediaan, satu baris per barang supaya jurnal mencatat nama barangnya.
    const perItem = new Map<string, number>();
    for (const l of computed) perItem.set(l.inventoryItemId, (perItem.get(l.inventoryItemId) ?? 0) + l.subtotal);
    for (const [itemId, amount] of perItem) {
      if (amount <= 0) continue;
      await tx.insert(journalEntryLines).values({
        journalEntryId: journalEntry.id,
        accountId: inventoryAccount.id,
        description: itemNames.get(itemId) ?? null,
        debit: '0.00',
        credit: amount.toFixed(2),
      });
    }

    await tx.insert(inventoryWriteOffs).values({
      id: writeOffId,
      businessId,
      inventoryLocationId: locationId,
      ...header,
      journalEntryId: journalEntry.id,
    } as typeof inventoryWriteOffs.$inferInsert);

    await tx.insert(inventoryWriteOffLines).values(
      computed.map((l, i) => ({
        inventoryWriteOffId: writeOffId,
        lineNo: i,
        inventoryItemId: l.inventoryItemId,
        qty: l.qty.toString(),
        unitCost: l.unitCost.toFixed(2),
      })),
    );
  });

  return { result: await getInventoryWriteOffById(businessId, writeOffId), error: null };
}

// Hapus: posting JURNAL PEMBALIK (bukan hapus jurnal asli), lalu hapus write-off.
// Stok otomatis kembali karena dihitung dari dokumen yang masih ada.
export async function deleteInventoryWriteOff(businessId: string, writeOffId: string) {
  const row = await getInventoryWriteOffById(businessId, writeOffId);
  if (!row) return { deleted: false, lockedUntil: null };

  const lockedUntil = await findLockedUntil(businessId, [], row.writeOffDate);
  if (lockedUntil) return { deleted: false, lockedUntil };

  const originalLines = await db
    .select()
    .from(journalEntryLines)
    .where(eq(journalEntryLines.journalEntryId, row.journalEntryId));

  await db.transaction(async (tx) => {
    const [reversal] = await tx
      .insert(journalEntries)
      .values({
        businessId,
        entryDate: new Date().toISOString().slice(0, 10),
        sourceModule: 'inventory_write_off_void',
        sourceId: row.id,
        description: `Pembalik Write-off ${row.reference ?? row.id}`,
      })
      .returning();

    for (const line of originalLines) {
      await tx.insert(journalEntryLines).values({
        journalEntryId: reversal.id,
        accountId: line.accountId,
        contactId: line.contactId,
        projectId: line.projectId,
        description: line.description,
        debit: line.credit,
        credit: line.debit,
      });
    }

    await tx.delete(inventoryWriteOffs).where(eq(inventoryWriteOffs.id, writeOffId));
  });

  return { deleted: true, lockedUntil: null };
}