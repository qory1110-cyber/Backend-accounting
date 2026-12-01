import { and, eq, inArray, sql } from 'drizzle-orm';
import db from '../db/index.js';
import {
  purchaseInvoices,
  paymentLines,
  purchaseInvoiceLines,
  chartOfAccounts,
  contacts,
  journalEntries,
  journalEntryLines,
  purchaseOrders,
  purchaseOrderLines,
  projects,
  debitNotes,
  debitNoteLines,
  inventoryItems,
} from '../db/schema.js';
import { findLockedUntil } from '../libs/period-lock.js';

export class BusinessError extends Error {}

type LineInput = {
  purchaseOrderLineId?: string;
  projectId?: string;
  inventoryItemId?: string;
  accountId?: string;
  qty: number;
  unitPrice: number;
};

async function findApControlAccount(businessId: string) {
  const [row] = await db
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.businessId, businessId), eq(chartOfAccounts.code, '2000')))
    .limit(1);
  return row ?? null;
}

// Validasi di backend (bukan cuma frontend): pemasok harus is_supplier & milik bisnis ini.
async function isValidSupplier(businessId: string, supplierId: string) {
  const [row] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.id, supplierId), eq(contacts.businessId, businessId), eq(contacts.isSupplier, true)))
    .limit(1);
  return !!row;
}

// Semua akun baris harus milik bisnis ini dan berkategori Expense.
async function areValidExpenseAccounts(businessId: string, accountIds: string[]) {
  const unique = [...new Set(accountIds)];
  const rows = await db
    .select({ id: chartOfAccounts.id })
    .from(chartOfAccounts)
    .where(
      and(
        inArray(chartOfAccounts.id, unique),
        eq(chartOfAccounts.businessId, businessId),
        eq(chartOfAccounts.category, 'Expense'),
      ),
    );
  return rows.length === unique.length;
}

// Kode akun Persediaan bawaan (Asset), seperti kode 2000 untuk Utang Usaha.
const INVENTORY_ACCOUNT_CODE = '1400';

type ResolvedLine = Omit<LineInput, 'accountId'> & { accountId: string };

// Baris berbarang memakai akun Persediaan secara otomatis. Baris tanpa barang
// memakai akun Expense pilihan pengguna.
async function resolveLines(businessId: string, lines: LineInput[]) {
  const itemIds = [...new Set(lines.map((l) => l.inventoryItemId).filter((v): v is string => !!v))];

  let inventoryAccountId: string | null = null;
  if (itemIds.length > 0) {
    const items = await db
      .select({ id: inventoryItems.id })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.businessId, businessId), inArray(inventoryItems.id, itemIds)));
    if (items.length !== itemIds.length) return { lines: null, error: 'INVALID_ITEM' as const };

    const [account] = await db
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
    if (!account) return { lines: null, error: 'NO_INVENTORY_ACCOUNT' as const };
    inventoryAccountId = account.id;
  }

  const plainLines = lines.filter((l) => !l.inventoryItemId);
  if (plainLines.some((l) => !l.accountId)) return { lines: null, error: 'INVALID_ACCOUNT' as const };
  const expenseIds = plainLines.map((l) => l.accountId!);
  if (expenseIds.length > 0 && !(await areValidExpenseAccounts(businessId, expenseIds))) {
    return { lines: null, error: 'INVALID_ACCOUNT' as const };
  }

  const resolved: ResolvedLine[] = lines.map((l) => ({
    ...l,
    accountId: l.inventoryItemId ? inventoryAccountId! : l.accountId!,
  }));
  return { lines: resolved, error: null };
}

// Proyek baris: harus milik bisnis ini dan berstatus Active.
async function validateProjects(businessId: string, projectIds: (string | null | undefined)[]) {
  const unique = [...new Set(projectIds.filter((id): id is string => !!id))];
  if (unique.length === 0) return null;
  const rows = await db
    .select({ id: projects.id, status: projects.status })
    .from(projects)
    .where(and(eq(projects.businessId, businessId), inArray(projects.id, unique)));
  if (rows.length !== unique.length) return 'INVALID_PROJECT' as const;
  if (rows.some((p) => p.status !== 'active')) return 'INACTIVE_PROJECT' as const;
  return null;
}

// Validasi tautan ke Purchase Order: PO harus milik bisnis ini, pemasoknya sama
// dengan faktur, dan setiap purchaseOrderLineId harus baris milik PO tersebut.
async function validatePurchaseOrderLink(
  businessId: string,
  supplierId: string,
  purchaseOrderId: string | null | undefined,
  poLineIds: (string | null | undefined)[],
) {
  const linkedLineIds = poLineIds.filter((id): id is string => !!id);

  // Tanpa PO, tidak boleh ada baris yang menunjuk baris PO.
  if (!purchaseOrderId) {
    return linkedLineIds.length > 0 ? ('INVALID_PO_LINE' as const) : null;
  }

  const [po] = await db
    .select({ supplierId: purchaseOrders.supplierId })
    .from(purchaseOrders)
    .where(and(eq(purchaseOrders.id, purchaseOrderId), eq(purchaseOrders.businessId, businessId)))
    .limit(1);
  if (!po) return 'INVALID_PURCHASE_ORDER' as const;
  if (po.supplierId !== supplierId) return 'PO_SUPPLIER_MISMATCH' as const;

  const unique = [...new Set(linkedLineIds)];
  if (unique.length > 0) {
    const rows = await db
      .select({ id: purchaseOrderLines.id })
      .from(purchaseOrderLines)
      .where(and(inArray(purchaseOrderLines.id, unique), eq(purchaseOrderLines.purchaseOrderId, purchaseOrderId)));
    if (rows.length !== unique.length) return 'INVALID_PO_LINE' as const;
  }
  return null;
}

async function attachComputedFields(invoice: typeof purchaseInvoices.$inferSelect) {
  const lines = await db
    .select({
      id: purchaseInvoiceLines.id,
      purchaseOrderLineId: purchaseInvoiceLines.purchaseOrderLineId,
      inventoryItemId: purchaseInvoiceLines.inventoryItemId,
      itemName: inventoryItems.name,
      accountId: purchaseInvoiceLines.accountId,
      accountName: chartOfAccounts.name,
      qty: purchaseInvoiceLines.qty,
      unitPrice: purchaseInvoiceLines.unitPrice,
      projectId: purchaseInvoiceLines.projectId,
      projectName: projects.name,
    })
    .from(purchaseInvoiceLines)
    .innerJoin(chartOfAccounts, eq(purchaseInvoiceLines.accountId, chartOfAccounts.id))
    .leftJoin(projects, eq(purchaseInvoiceLines.projectId, projects.id))
    .leftJoin(inventoryItems, eq(purchaseInvoiceLines.inventoryItemId, inventoryItems.id))
    .where(eq(purchaseInvoiceLines.purchaseInvoiceId, invoice.id))
    .orderBy(purchaseInvoiceLines.lineNo);

  const linesWithSubtotal = lines.map((l) => ({ ...l, subtotal: Number(l.qty) * Number(l.unitPrice) }));
  const invoiceAmount = linesWithSubtotal.reduce((sum, l) => sum + l.subtotal, 0);

  // Balance due dihitung dari Payments yang dialokasikan (§1.10 dokumen analisis).
  // Modul Payments BELUM ada, jadi selama status 'approved' balanceDue = invoiceAmount penuh.
  let balanceDue = 0;
let paymentStatus: 'Coming due' | 'Overdue' | 'Paid in full' | null = null;

if (invoice.status === 'approved') {
  const [paidRow] = await db
    .select({ total: sql<string>`COALESCE(SUM(${paymentLines.amount}), 0)` })
    .from(paymentLines)
    .where(eq(paymentLines.purchaseInvoiceId, invoice.id));

    const [debitRow] = await db
    .select({ total: sql<string>`COALESCE(SUM(${debitNoteLines.qty} * ${debitNoteLines.unitPrice}), 0)` })
    .from(debitNoteLines)
    .innerJoin(debitNotes, eq(debitNoteLines.debitNoteId, debitNotes.id))
    .where(eq(debitNotes.purchaseInvoiceId, invoice.id));

  balanceDue = invoiceAmount - Number(paidRow.total) - Number(debitRow.total);
  const isOverdue = invoice.dueDate ? new Date(invoice.dueDate) < new Date() : false;
  paymentStatus = balanceDue <= 0 ? 'Paid in full' : isOverdue ? 'Overdue' : 'Coming due';
}

  const [supplier] = await db
    .select({ name: contacts.name })
    .from(contacts)
    .where(eq(contacts.id, invoice.supplierId))
    .limit(1);

    let purchaseOrderReference: string | null = null;
  if (invoice.purchaseOrderId) {
    const [po] = await db
      .select({ reference: purchaseOrders.reference })
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, invoice.purchaseOrderId))
      .limit(1);
    purchaseOrderReference = po?.reference ?? null;
  }

  return {
    ...invoice,
    purchaseOrderReference,
    supplierName: supplier?.name ?? '',
    lines: linesWithSubtotal,
    invoiceAmount,
    balanceDue,
    paymentStatus,
  };
}

export async function listPurchaseInvoices(businessId: string, page: number, pageSize: number) {
  const [{ count }] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(purchaseInvoices)
    .where(eq(purchaseInvoices.businessId, businessId));

  const rows = await db
    .select()
    .from(purchaseInvoices)
    .where(eq(purchaseInvoices.businessId, businessId))
    .orderBy(purchaseInvoices.issueDate, purchaseInvoices.id)
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const data = await Promise.all(rows.map(attachComputedFields));
  return { data, total: Number(count) };
}

export async function getPurchaseInvoiceById(businessId: string, purchaseInvoiceId: string) {
  const [row] = await db
    .select()
    .from(purchaseInvoices)
    .where(and(eq(purchaseInvoices.id, purchaseInvoiceId), eq(purchaseInvoices.businessId, businessId)))
    .limit(1);
  return row ? attachComputedFields(row) : null;
}

export async function createPurchaseInvoice(
  businessId: string,
  data: {
    purchaseOrderId?: string;
    supplierId: string;
    issueDate: string;
    dueDate?: string;
    reference?: string;
    description?: string;
    lines: LineInput[];
  },
) {
  const { lines, ...header } = data;

  if (!(await isValidSupplier(businessId, header.supplierId))) {
    return { result: null, error: 'INVALID_SUPPLIER' as const };
  }

  const resolved = await resolveLines(businessId, lines);
  if (resolved.error) return { result: null, error: resolved.error };

  const poError = await validatePurchaseOrderLink(
    businessId,
    header.supplierId,
    header.purchaseOrderId,
    lines.map((l) => l.purchaseOrderLineId),
  );
  if (poError) return { result: null, error: poError };

  const projectError = await validateProjects(businessId, lines.map((l) => l.projectId));
  if (projectError) return { result: null, error: projectError };

  const id = await db.transaction(async (tx) => {
    const [invoice] = await tx
      .insert(purchaseInvoices)
      .values({ businessId, ...header } as typeof purchaseInvoices.$inferInsert)
      .returning();

    await tx.insert(purchaseInvoiceLines).values(
      resolved.lines.map((l, index) => ({
        lineNo: index + 1,
        purchaseInvoiceId: invoice.id,
        purchaseOrderLineId: l.purchaseOrderLineId ?? null,
        projectId: l.projectId ?? null,
        inventoryItemId: l.inventoryItemId ?? null,
        accountId: l.accountId,
        qty: l.qty.toString(),
        unitPrice: l.unitPrice.toString(),
      })),
    );
    return invoice.id;
  });

  return { result: await getPurchaseInvoiceById(businessId, id), error: null };
}

export async function updatePurchaseInvoice(
  businessId: string,
  purchaseInvoiceId: string,
  data: Partial<{
    purchaseOrderId: string;
    supplierId: string;
    issueDate: string;
    dueDate: string;
    reference: string;
    description: string;
    lines: LineInput[];
  }>,
) {
  const [existing] = await db
    .select({
      status: purchaseInvoices.status,
      supplierId: purchaseInvoices.supplierId,
      purchaseOrderId: purchaseInvoices.purchaseOrderId,
    })
    .from(purchaseInvoices)
    .where(and(eq(purchaseInvoices.id, purchaseInvoiceId), eq(purchaseInvoices.businessId, businessId)))
    .limit(1);

  if (!existing) return { result: null, error: 'NOT_FOUND' as const };
  if (existing.status !== 'draft') return { result: null, error: 'NOT_DRAFT' as const };

  const { lines, ...header } = data;

  if (lines) {
    const projectError = await validateProjects(businessId, lines.map((l) => l.projectId));
    if (projectError) return { result: null, error: projectError };
  }

  if (header.supplierId && !(await isValidSupplier(businessId, header.supplierId))) {
    return { result: null, error: 'INVALID_SUPPLIER' as const };
  }

  let resolvedLines: ResolvedLine[] | null = null;
  if (lines) {
    const resolved = await resolveLines(businessId, lines);
    if (resolved.error) return { result: null, error: resolved.error };
    resolvedLines = resolved.lines;
  }

  // Cek ulang tautan PO kalau pemasok, PO, atau baris berubah. Kalau baris tidak
  // dikirim, pakai tautan baris yang sudah tersimpan.
  if (header.supplierId || header.purchaseOrderId || lines) {
    const effectiveLineIds = lines
      ? lines.map((l) => l.purchaseOrderLineId)
      : (
          await db
            .select({ id: purchaseInvoiceLines.purchaseOrderLineId })
            .from(purchaseInvoiceLines)
            .where(eq(purchaseInvoiceLines.purchaseInvoiceId, purchaseInvoiceId))
        ).map((r) => r.id);
    const poError = await validatePurchaseOrderLink(
      businessId,
      header.supplierId ?? existing.supplierId,
      header.purchaseOrderId ?? existing.purchaseOrderId,
      effectiveLineIds,
    );
    if (poError) return { result: null, error: poError };
  }

  await db.transaction(async (tx) => {
    if (Object.keys(header).length > 0) {
      await tx.update(purchaseInvoices).set(header).where(eq(purchaseInvoices.id, purchaseInvoiceId));
    }
    if (resolvedLines) {
      await tx.delete(purchaseInvoiceLines).where(eq(purchaseInvoiceLines.purchaseInvoiceId, purchaseInvoiceId));
      await tx.insert(purchaseInvoiceLines).values(
        resolvedLines.map((l, index) => ({
          lineNo: index + 1,
          purchaseInvoiceId,
          purchaseOrderLineId: l.purchaseOrderLineId ?? null,
          projectId: l.projectId ?? null,
          inventoryItemId: l.inventoryItemId ?? null,
          accountId: l.accountId,
          qty: l.qty.toString(),
          unitPrice: l.unitPrice.toString(),
        })),
      );
    }
  });

  return { result: await getPurchaseInvoiceById(businessId, purchaseInvoiceId), error: null };
}

export async function deletePurchaseInvoice(businessId: string, purchaseInvoiceId: string) {
  const [existing] = await db
    .select({ status: purchaseInvoices.status })
    .from(purchaseInvoices)
    .where(and(eq(purchaseInvoices.id, purchaseInvoiceId), eq(purchaseInvoices.businessId, businessId)))
    .limit(1);

  if (!existing) return { deleted: false, blocked: false };
  if (existing.status !== 'draft') return { deleted: false, blocked: true };

  await db.delete(purchaseInvoices).where(eq(purchaseInvoices.id, purchaseInvoiceId));
  return { deleted: true, blocked: false };
}

// Approve: posting jurnal - Debit akun Expense per baris (dikelompokkan per akun),
// Credit Utang Usaha (2000) sebesar total, atas nama supplier. Kebalikan dari Sales Invoice.
export async function approvePurchaseInvoice(businessId: string, purchaseInvoiceId: string) {
  const invoice = await getPurchaseInvoiceById(businessId, purchaseInvoiceId);
  if (!invoice) return { result: null, error: null };
  if (invoice.status !== 'draft') return { result: null, error: 'STATUS_NOT_DRAFT' as const };
  if (invoice.lines.length === 0) return { result: null, error: 'NO_LINES' as const };

  const apAccount = await findApControlAccount(businessId);
  if (!apAccount) return { result: null, error: 'NO_AP_ACCOUNT' as const };
  const lockedUntil = await findLockedUntil(businessId, [], invoice.issueDate);
  if (lockedUntil) return { result: null, error: 'PERIOD_LOCKED' as const, lockedUntil };

  await db.transaction(async (tx) => {
    const [journalEntry] = await tx
      .insert(journalEntries)
      .values({
        businessId,
        entryDate: invoice.issueDate,
        sourceModule: 'purchase_invoice',
        sourceId: invoice.id,
        description: invoice.reference ?? `Faktur Pembelian - ${invoice.supplierName}`,
      })
      .returning();

        // Baris berbarang dipisah per barang supaya jurnal Persediaan mencatat nama barangnya.
    const grouped = new Map<
      string,
      { accountId: string; projectId: string | null; itemName: string | null; amount: number }
    >();
    for (const line of invoice.lines) {
      const key = `${line.accountId}|${line.projectId ?? ''}|${line.inventoryItemId ?? ''}`;
      const current = grouped.get(key);
      grouped.set(key, {
        accountId: line.accountId,
        projectId: line.projectId ?? null,
        itemName: line.itemName ?? null,
        amount: (current?.amount ?? 0) + line.subtotal,
      });
    }
    for (const { accountId, projectId, itemName, amount } of grouped.values()) {
      await tx.insert(journalEntryLines).values({
        journalEntryId: journalEntry.id,
        accountId,
        projectId,
        description: itemName,
        debit: amount.toString(),
        credit: '0.00',
      });
    }

    await tx.insert(journalEntryLines).values({
      journalEntryId: journalEntry.id,
      accountId: apAccount.id,
      contactId: invoice.supplierId,
      debit: '0.00',
      credit: invoice.invoiceAmount.toString(),
    });

    await tx
      .update(purchaseInvoices)
      .set({ status: 'approved', journalEntryId: journalEntry.id })
      .where(eq(purchaseInvoices.id, purchaseInvoiceId));
  });

  return { result: await getPurchaseInvoiceById(businessId, purchaseInvoiceId), error: null };
}

// Void: jurnal PEMBALIK (bukan hapus jurnal asli) - prinsip jurnal permanen (§6.1 tugas 1.1).
export async function voidPurchaseInvoice(businessId: string, purchaseInvoiceId: string) {
  const invoice = await getPurchaseInvoiceById(businessId, purchaseInvoiceId);
  if (!invoice) return { result: null, error: null };
  if (invoice.status !== 'approved') return { result: null, error: 'STATUS_NOT_APPROVED' as const };
  if (!invoice.journalEntryId) return { result: null, error: 'NO_JOURNAL' as const };
  const lockedUntil = await findLockedUntil(businessId, [], invoice.issueDate);
  if (lockedUntil) return { result: null, error: 'PERIOD_LOCKED' as const, lockedUntil };

  // Faktur yang sudah dibayar tidak boleh di-void: jurnal pembayarannya akan menggantung.
  const [existingPayment] = await db
    .select({ id: paymentLines.id })
    .from(paymentLines)
    .where(eq(paymentLines.purchaseInvoiceId, invoice.id))
    .limit(1);
  if (existingPayment) return { result: null, error: 'HAS_PAYMENTS' as const };

  
  // Faktur yang punya Debit Note juga tidak boleh di-void: jurnal Debit Note-nya akan menggantung.
  const [existingDebitNote] = await db
    .select({ id: debitNotes.id })
    .from(debitNotes)
    .where(eq(debitNotes.purchaseInvoiceId, invoice.id))
    .limit(1);
  if (existingDebitNote) return { result: null, error: 'HAS_DEBIT_NOTES' as const };

  const originalLines = await db
    .select()
    .from(journalEntryLines)
    .where(eq(journalEntryLines.journalEntryId, invoice.journalEntryId));

  await db.transaction(async (tx) => {
    const [reversal] = await tx
      .insert(journalEntries)
      .values({
        businessId,
        entryDate: new Date().toISOString().slice(0, 10),
        sourceModule: 'purchase_invoice_void',
        sourceId: invoice.id,
        description: `Pembalik faktur pembelian ${invoice.reference ?? invoice.id} (void)`,
      })
      .returning();

    for (const line of originalLines) {
      await tx.insert(journalEntryLines).values({
        journalEntryId: reversal.id,
        accountId: line.accountId,
        contactId: line.contactId,
        projectId: line.projectId,
        description: line.description,
        debit: line.credit, // dibalik
        credit: line.debit,
      });
    }

    await tx.update(purchaseInvoices).set({ status: 'void' }).where(eq(purchaseInvoices.id, purchaseInvoiceId));
  });

  return { result: await getPurchaseInvoiceById(businessId, purchaseInvoiceId), error: null };
}

// Sama seperti Sales Invoice, tapi tidak ada pengurang alokasi karena modul
// Payments belum ada - balanceDue untuk faktur approved masih penuh.
export async function getPurchaseInvoiceTotals(businessId: string) {
  const [invoiceAmountRow] = await db
    .select({ total: sql<string>`COALESCE(SUM(${purchaseInvoiceLines.qty} * ${purchaseInvoiceLines.unitPrice}), 0)` })
    .from(purchaseInvoiceLines)
    .innerJoin(purchaseInvoices, eq(purchaseInvoiceLines.purchaseInvoiceId, purchaseInvoices.id))
    .where(eq(purchaseInvoices.businessId, businessId));

  const [approvedAmountRow] = await db
    .select({ total: sql<string>`COALESCE(SUM(${purchaseInvoiceLines.qty} * ${purchaseInvoiceLines.unitPrice}), 0)` })
    .from(purchaseInvoiceLines)
    .innerJoin(purchaseInvoices, eq(purchaseInvoiceLines.purchaseInvoiceId, purchaseInvoices.id))
    .where(and(eq(purchaseInvoices.businessId, businessId), eq(purchaseInvoices.status, 'approved')));

  // Kurangi pembayaran yang sudah dialokasikan ke faktur approved - sekarang
  // modul Payments sudah ada, sama seperti pengurang Receipts pada Sales Invoices.
  const [paidRow] = await db
    .select({ total: sql<string>`COALESCE(SUM(${paymentLines.amount}), 0)` })
    .from(paymentLines)
    .innerJoin(purchaseInvoices, eq(paymentLines.purchaseInvoiceId, purchaseInvoices.id))
    .where(and(eq(purchaseInvoices.businessId, businessId), eq(purchaseInvoices.status, 'approved')));

  // Kurangi Debit Note yang dikaitkan ke faktur approved.
  const [debitRow] = await db
    .select({ total: sql<string>`COALESCE(SUM(${debitNoteLines.qty} * ${debitNoteLines.unitPrice}), 0)` })
    .from(debitNoteLines)
    .innerJoin(debitNotes, eq(debitNoteLines.debitNoteId, debitNotes.id))
    .innerJoin(purchaseInvoices, eq(debitNotes.purchaseInvoiceId, purchaseInvoices.id))
    .where(and(eq(purchaseInvoices.businessId, businessId), eq(purchaseInvoices.status, 'approved')));

  return {
    totalInvoiceAmount: Number(invoiceAmountRow.total),
    totalBalanceDue: Number(approvedAmountRow.total) - Number(paidRow.total) - Number(debitRow.total),
  };
}