import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import db from '../db/index.js';
import {
  goodsReceipts,
  goodsReceiptLines,
  inventoryTransfers,
  inventoryTransferLines,
  inventoryWriteOffs,
  inventoryWriteOffLines,
  purchaseInvoices,
  purchaseInvoiceLines,
} from '../db/schema.js';

const round2 = (n: number) => Math.round(n * 100) / 100;

// Stok per barang di satu lokasi = total Goods Receipt dikurangi total Write-off di lokasi itu.
// (Transfer ditambahkan di tahap berikutnya.)
// Stok per barang di satu lokasi = Goods Receipt + Transfer masuk - Write-off - Transfer keluar.
// excludeTransferId: abaikan satu transfer (dipakai saat mengecek perubahan atau hapus transfer itu sendiri).
export async function getStockQty(
  businessId: string,
  locationId: string,
  itemIds: string[],
  excludeTransferId?: string,
) {
  const stock = new Map<string, number>(itemIds.map((id) => [id, 0]));
  if (itemIds.length === 0) return stock;

  const received = await db
    .select({
      itemId: goodsReceiptLines.inventoryItemId,
      total: sql<string>`COALESCE(SUM(${goodsReceiptLines.qty}), 0)`,
    })
    .from(goodsReceiptLines)
    .innerJoin(goodsReceipts, eq(goodsReceiptLines.goodsReceiptId, goodsReceipts.id))
    .where(
      and(
        eq(goodsReceipts.businessId, businessId),
        eq(goodsReceipts.inventoryLocationId, locationId),
        inArray(goodsReceiptLines.inventoryItemId, itemIds),
      ),
    )
    .groupBy(goodsReceiptLines.inventoryItemId);
  for (const r of received) {
    if (r.itemId) stock.set(r.itemId, (stock.get(r.itemId) ?? 0) + Number(r.total));
  }

  const writtenOff = await db
    .select({
      itemId: inventoryWriteOffLines.inventoryItemId,
      total: sql<string>`COALESCE(SUM(${inventoryWriteOffLines.qty}), 0)`,
    })
    .from(inventoryWriteOffLines)
    .innerJoin(inventoryWriteOffs, eq(inventoryWriteOffLines.inventoryWriteOffId, inventoryWriteOffs.id))
    .where(
      and(
        eq(inventoryWriteOffs.businessId, businessId),
        eq(inventoryWriteOffs.inventoryLocationId, locationId),
        inArray(inventoryWriteOffLines.inventoryItemId, itemIds),
      ),
    )
    .groupBy(inventoryWriteOffLines.inventoryItemId);
  for (const r of writtenOff) {
    stock.set(r.itemId, (stock.get(r.itemId) ?? 0) - Number(r.total));
  }

  const notExcluded = excludeTransferId ? ne(inventoryTransfers.id, excludeTransferId) : undefined;

  const transferredIn = await db
    .select({
      itemId: inventoryTransferLines.inventoryItemId,
      total: sql<string>`COALESCE(SUM(${inventoryTransferLines.qty}), 0)`,
    })
    .from(inventoryTransferLines)
    .innerJoin(inventoryTransfers, eq(inventoryTransferLines.inventoryTransferId, inventoryTransfers.id))
    .where(
      and(
        eq(inventoryTransfers.businessId, businessId),
        eq(inventoryTransfers.toLocationId, locationId),
        inArray(inventoryTransferLines.inventoryItemId, itemIds),
        notExcluded,
      ),
    )
    .groupBy(inventoryTransferLines.inventoryItemId);
  for (const r of transferredIn) {
    stock.set(r.itemId, (stock.get(r.itemId) ?? 0) + Number(r.total));
  }

  const transferredOut = await db
    .select({
      itemId: inventoryTransferLines.inventoryItemId,
      total: sql<string>`COALESCE(SUM(${inventoryTransferLines.qty}), 0)`,
    })
    .from(inventoryTransferLines)
    .innerJoin(inventoryTransfers, eq(inventoryTransferLines.inventoryTransferId, inventoryTransfers.id))
    .where(
      and(
        eq(inventoryTransfers.businessId, businessId),
        eq(inventoryTransfers.fromLocationId, locationId),
        inArray(inventoryTransferLines.inventoryItemId, itemIds),
        notExcluded,
      ),
    )
    .groupBy(inventoryTransferLines.inventoryItemId);
  for (const r of transferredOut) {
    stock.set(r.itemId, (stock.get(r.itemId) ?? 0) - Number(r.total));
  }

  for (const [id, qty] of stock) stock.set(id, round2(qty));
  return stock;
}

// Harga rata-rata tertimbang per barang = total (qty x harga) baris Faktur Pembelian
// berstatus approved dibagi total qty-nya. Barang tanpa faktur approved berharga 0.
export async function getAverageCosts(businessId: string, itemIds: string[]) {
  const costs = new Map<string, number>(itemIds.map((id) => [id, 0]));
  if (itemIds.length === 0) return costs;

  const rows = await db
    .select({
      itemId: purchaseInvoiceLines.inventoryItemId,
      amount: sql<string>`COALESCE(SUM(${purchaseInvoiceLines.qty} * ${purchaseInvoiceLines.unitPrice}), 0)`,
      qty: sql<string>`COALESCE(SUM(${purchaseInvoiceLines.qty}), 0)`,
    })
    .from(purchaseInvoiceLines)
    .innerJoin(purchaseInvoices, eq(purchaseInvoiceLines.purchaseInvoiceId, purchaseInvoices.id))
    .where(
      and(
        eq(purchaseInvoices.businessId, businessId),
        eq(purchaseInvoices.status, 'approved'),
        inArray(purchaseInvoiceLines.inventoryItemId, itemIds),
      ),
    )
    .groupBy(purchaseInvoiceLines.inventoryItemId);

  for (const r of rows) {
    if (r.itemId && Number(r.qty) > 0) costs.set(r.itemId, round2(Number(r.amount) / Number(r.qty)));
  }
  return costs;
}

// Total stok per barang di SEMUA lokasi (dipakai daftar Inventory Items).
export async function getTotalStockQty(businessId: string, itemIds: string[]) {
  const stock = new Map<string, number>(itemIds.map((id) => [id, 0]));
  if (itemIds.length === 0) return stock;

  const received = await db
    .select({
      itemId: goodsReceiptLines.inventoryItemId,
      total: sql<string>`COALESCE(SUM(${goodsReceiptLines.qty}), 0)`,
    })
    .from(goodsReceiptLines)
    .innerJoin(goodsReceipts, eq(goodsReceiptLines.goodsReceiptId, goodsReceipts.id))
    .where(and(eq(goodsReceipts.businessId, businessId), inArray(goodsReceiptLines.inventoryItemId, itemIds)))
    .groupBy(goodsReceiptLines.inventoryItemId);
  for (const r of received) {
    if (r.itemId) stock.set(r.itemId, (stock.get(r.itemId) ?? 0) + Number(r.total));
  }

  const writtenOff = await db
    .select({
      itemId: inventoryWriteOffLines.inventoryItemId,
      total: sql<string>`COALESCE(SUM(${inventoryWriteOffLines.qty}), 0)`,
    })
    .from(inventoryWriteOffLines)
    .innerJoin(inventoryWriteOffs, eq(inventoryWriteOffLines.inventoryWriteOffId, inventoryWriteOffs.id))
    .where(
      and(eq(inventoryWriteOffs.businessId, businessId), inArray(inventoryWriteOffLines.inventoryItemId, itemIds)),
    )
    .groupBy(inventoryWriteOffLines.inventoryItemId);
  for (const r of writtenOff) {
    stock.set(r.itemId, (stock.get(r.itemId) ?? 0) - Number(r.total));
  } 

  for (const [id, qty] of stock) stock.set(id, round2(qty));
  return stock;
}