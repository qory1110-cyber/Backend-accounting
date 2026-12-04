import {
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  timestamp,
  boolean,
  numeric,
  jsonb,
  integer,
  date,
  unique,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// Skema ini adalah port langsung dari LAPORAN_FASE_1_1_Desain_Database.docx
// (termasuk Adendum 1.1: Soft-Delete) ke Drizzle ORM. Nama tabel/kolom tidak
// boleh berubah tanpa memperbarui laporan itu dulu.
//
// `casing: 'snake_case'` diset di db/index.ts dan drizzle.config.ts — jadi
// properti camelCase di sini (mis. businessId) otomatis jadi kolom
// snake_case (business_id) tanpa perlu ditulis manual.

export const businessRoleEnum = pgEnum('business_role', ['admin', 'accountant', 'viewer']);
export const accountCategoryEnum = pgEnum('account_category', ['Asset', 'Liability', 'Equity', 'Income', 'Expense']);
export const auditActionEnum = pgEnum('audit_action', ['CREATE', 'UPDATE', 'DELETE']);
export const salesInvoiceStatusEnum = pgEnum('sales_invoice_status', ['draft', 'sent', 'void']);
export const purchaseInvoiceStatusEnum = pgEnum('purchase_invoice_status', ['draft', 'approved', 'void']);
export const projectStatusEnum = pgEnum('project_status', ['active', 'inactive', 'completed']);

// --- Bisnis & Pengguna (Multi-Tenant & Access) ------------------------------

export const businesses = pgTable('businesses', {
  id: uuid().defaultRandom().primaryKey(),
  name: varchar({ length: 225 }).notNull(),
  baseCurrencyCode: varchar({ length: 3 }).notNull().default('IDR'),
  createdAt: timestamp().notNull().defaultNow(),
  deletedAt: timestamp(), // Adendum 1.1 §A.2 — entitas tenant
  hiddenModules: text().array().notNull().default(sql`'{}'::text[]`),
    lockDate: date(), // kunci global: transaksi bertanggal <= lockDate tidak bisa dibuat/dihapus; berdampingan dengan lockDate per bank
});

export const users = pgTable('users', {
  id: uuid().defaultRandom().primaryKey(),
  name: varchar({ length: 225 }).notNull(),
  email: varchar({ length: 225 }).notNull().unique(),
  passwordHash: varchar({ length: 225 }).notNull(),
  createdAt: timestamp().notNull().defaultNow(),
  // TIDAK ada deletedAt — direktori global, lihat Adendum 1.1 §A.3
});

export const userBusinessRoles = pgTable(
  'user_business_roles',
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    businessId: uuid()
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    role: businessRoleEnum().notNull(),
    // 'invited' | 'active' — lihat LAPORAN_FASE_1_2_Backend.docx §2.5.2
    status: varchar({ length: 20 }).notNull().default('active'),
  },
  (table) => [unique().on(table.userId, table.businessId)],
);

// --- Master Data Akuntansi ---------------------------------------------------

export const chartOfAccounts = pgTable(
  'chart_of_accounts',
  {
    id: uuid().defaultRandom().primaryKey(),
    businessId: uuid()
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    code: varchar({ length: 50 }).notNull(),
    name: varchar({ length: 225 }).notNull(),
    category: accountCategoryEnum().notNull(),
    groupName: varchar({ length: 100 }),
    currencyCode: varchar({ length: 3 }).notNull().default('IDR'),
    isControlAccount: boolean().notNull().default(false),
    isActive: boolean().notNull().default(true), // <- baris baru: toggle §7.4-7.5 dokumen analisis
    updatedAt: timestamp().notNull().defaultNow(),
    deletedAt: timestamp(), // Adendum 1.1 §A.2
    
  },
  (table) => [unique().on(table.businessId, table.code)],
);

export const contacts = pgTable('contacts', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  code: varchar({ length: 50 }),
  name: varchar({ length: 225 }).notNull(),
  email: varchar({ length: 225 }),
  billingAddress: text(),
  deliveryAddress: text(), // baru - §8.3 dokumen analisis Customers
  isCustomer: boolean().notNull().default(false),
  isSupplier: boolean().notNull().default(false),
  creditLimit: numeric({ precision: 18, scale: 2 }).notNull().default('0.00'),
  updatedAt: timestamp().notNull().defaultNow(),
  autofillSalesInvoiceDueDate: boolean().notNull().default(false), // baru - §8.3
  isActive: boolean().notNull().default(true), // baru - toggle §8.4-8.5, BUKAN deletedAt
  deletedAt: timestamp(), // dibiarkan menganggur, sama seperti chart_of_accounts
});

export const bankAccounts = pgTable('bank_accounts', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  controlAccountId: uuid().notNull().unique().references(() => chartOfAccounts.id),
  code: varchar({ length: 50 }), // BARU - "Code" di dokumen (§4.3), beda dari accountNumber (IBAN)
  name: varchar({ length: 255 }).notNull(),
  accountNumber: varchar({ length: 50 }), // IBAN
  openingBalance: numeric({ precision: 18, scale: 2 }).notNull().default('0.00'),
  openingBalanceDate: date(),
  canHavePendingTransactions: boolean().notNull().default(true),
  creditLimit: numeric({ precision: 18, scale: 2 }).notNull().default('0.00'),
  isActive: boolean().notNull().default(true), // BARU - toggle, pola sama seperti COA/Customer/Supplier
  lockDate: date(), // transaksi bertanggal <= lockDate pada bank ini terkunci (maju otomatis lewat rekonsiliasi)
  deletedAt: timestamp(),
  updatedAt: timestamp().notNull().defaultNow(),
});

// --- Double-Entry Ledger — PERMANEN, tidak ada deletedAt (Adendum 1.1 §A.3) --

export const journalEntries = pgTable('journal_entries', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid()
    .notNull()
    .references(() => businesses.id, { onDelete: 'cascade' }),
  entryDate: date().notNull(),
  reference: varchar({ length: 100 }),
  sourceModule: varchar({ length: 50 }).notNull(),
  sourceId: uuid(),
  description: text(),
  createdAt: timestamp().notNull().defaultNow(),
});

export const journalEntryLines = pgTable('journal_entry_lines', {
  id: uuid().defaultRandom().primaryKey(),
  journalEntryId: uuid()
    .notNull()
    .references(() => journalEntries.id, { onDelete: 'cascade' }),
  accountId: uuid()
    .notNull()
    .references(() => chartOfAccounts.id),
  contactId: uuid().references(() => contacts.id),
  projectId: uuid().references(() => projects.id), // tag proyek (opsional), dasar laba-rugi per proyek
  currencyCode: varchar({ length: 3 }).notNull().default('IDR'),
  exchangeRate: numeric({ precision: 12, scale: 6 }).notNull().default('1.000000'),
  amountForeign: numeric({ precision: 18, scale: 2 }).notNull().default('0.00'),
  debit: numeric({ precision: 18, scale: 2 }).notNull().default('0.00'),
  credit: numeric({ precision: 18, scale: 2 }).notNull().default('0.00'),
  description: text(),
});

// --- Audit Trail — PERMANEN, tidak ada deletedAt (Adendum 1.1 §A.3) ----------

export const auditLogs = pgTable('audit_logs', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid()
    .notNull()
    .references(() => businesses.id, { onDelete: 'cascade' }),
  userId: uuid()
    .notNull()
    .references(() => users.id),
  action: auditActionEnum().notNull(),
  entityType: varchar({ length: 100 }).notNull(),
  entityId: uuid().notNull(),
  oldValues: jsonb(),
  newValues: jsonb(),
  createdAt: timestamp().notNull().defaultNow(),
});

// --- Autentikasi (LAPORAN_FASE_1_2_Backend.docx §2.3.2) ----------------------

export const refreshTokens = pgTable('refresh_tokens', {
  id: uuid().defaultRandom().primaryKey(),
  userId: uuid()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: varchar({ length: 255 }).notNull(),
  expiresAt: timestamp().notNull(),
  revokedAt: timestamp(),
  userAgent: text(),
  createdAt: timestamp().notNull().defaultNow(),
});

export const salesInvoices = pgTable('sales_invoices', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  customerId: uuid().notNull().references(() => contacts.id),
  issueDate: date().notNull(),
  dueDate: date(),
  reference: varchar({ length: 100 }),
  billingAddress: text(),
  description: text(),
  status: salesInvoiceStatusEnum().notNull().default('draft'),
  journalEntryId: uuid().references(() => journalEntries.id), // diisi saat status jadi 'sent'
});

export const salesInvoiceLines = pgTable('sales_invoice_lines', {
  id: uuid().defaultRandom().primaryKey(),
  salesInvoiceId: uuid().notNull().references(() => salesInvoices.id, { onDelete: 'cascade' }),
  projectId: uuid().references(() => projects.id),
  accountId: uuid().notNull().references(() => chartOfAccounts.id), // akun Income
  qty: numeric({ precision: 18, scale: 2 }).notNull(),
  unitPrice: numeric({ precision: 18, scale: 2 }).notNull(),
});

export const purchaseOrders = pgTable('purchase_orders', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  supplierId: uuid().notNull().references(() => contacts.id),
  orderDate: date().notNull(),
  reference: varchar({ length: 100 }),
  billingAddress: text(),
  description: text(),
  createdAt: timestamp().notNull().defaultNow(),
});

export const purchaseOrderLines = pgTable('purchase_order_lines', {
  id: uuid().defaultRandom().primaryKey(),
  purchaseOrderId: uuid().notNull().references(() => purchaseOrders.id, { onDelete: 'cascade' }),
  lineNo: integer().notNull().default(0), // urutan baris sesuai input
  accountId: uuid().notNull().references(() => chartOfAccounts.id), // akun Expense
  description: text(),
  qty: numeric({ precision: 18, scale: 2 }).notNull(),
  unitPrice: numeric({ precision: 18, scale: 2 }).notNull(),
});

export const purchaseInvoices = pgTable('purchase_invoices', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  supplierId: uuid().notNull().references(() => contacts.id),
  issueDate: date().notNull(),
  dueDate: date(),
  reference: varchar({ length: 100 }),
  description: text(),
  status: purchaseInvoiceStatusEnum().notNull().default('draft'),
  journalEntryId: uuid().references(() => journalEntries.id), // diisi saat status jadi 'approved'
  purchaseOrderId: uuid().references(() => purchaseOrders.id), // diisi bila faktur dibuat dari Purchase Order
});

export const purchaseInvoiceLines = pgTable('purchase_invoice_lines', {
  id: uuid().defaultRandom().primaryKey(),
  purchaseInvoiceId: uuid().notNull().references(() => purchaseInvoices.id, { onDelete: 'cascade' }),
  accountId: uuid().notNull().references(() => chartOfAccounts.id), // akun Expense
  inventoryItemId: uuid().references(() => inventoryItems.id),
  purchaseOrderLineId: uuid().references(() => purchaseOrderLines.id), // diisi bila baris berasal dari baris PO
  projectId: uuid().references(() => projects.id), // tag proyek (opsional)
  lineNo: integer().notNull().default(0), // urutan baris dalam faktur
  qty: numeric({ precision: 18, scale: 2 }).notNull(),
  unitPrice: numeric({ precision: 18, scale: 2 }).notNull(),
});

export const receipts = pgTable('receipts', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  receiptDate: date().notNull(),
  reference: varchar({ length: 100 }).notNull(),
  receivedInBankAccountId: uuid().notNull().references(() => bankAccounts.id),
  paidByContactId: uuid().references(() => contacts.id),
  description: text(),
  cleared: boolean().notNull().default(true),
  journalEntryId: uuid().notNull().references(() => journalEntries.id),
});

export const receiptLines = pgTable('receipt_lines', {
  id: uuid().defaultRandom().primaryKey(),
  receiptId: uuid().notNull().references(() => receipts.id, { onDelete: 'cascade' }),
  accountId: uuid().notNull().references(() => chartOfAccounts.id),
  salesInvoiceId: uuid().references(() => salesInvoices.id), // diisi kalau baris ini melunasi faktur
  projectId: uuid().references(() => projects.id),
  amount: numeric({ precision: 18, scale: 2 }).notNull(),
});

export const payments = pgTable('payments', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  paymentDate: date().notNull(),
  reference: varchar({ length: 100 }).notNull(),
  paidFromBankAccountId: uuid().notNull().references(() => bankAccounts.id),
  payeeContactId: uuid().notNull().references(() => contacts.id), // wajib, beda dari Receipts
  description: text(),
  cleared: boolean().notNull().default(true),
  journalEntryId: uuid().notNull().references(() => journalEntries.id),
});

export const paymentLines = pgTable('payment_lines', {
  id: uuid().defaultRandom().primaryKey(),
  paymentId: uuid().notNull().references(() => payments.id, { onDelete: 'cascade' }),
  accountId: uuid().notNull().references(() => chartOfAccounts.id),
  purchaseInvoiceId: uuid().references(() => purchaseInvoices.id), // diisi kalau baris ini melunasi faktur
  expenseClaimId: uuid().references(() => expenseClaims.id), // diisi kalau baris ini melunasi klaim biaya
  projectId: uuid().references(() => projects.id),
  amount: numeric({ precision: 18, scale: 2 }).notNull(),
});

export const expenseClaimPayers = pgTable('expense_claim_payers', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  contactId: uuid().notNull().unique().references(() => contacts.id), // kontak tersembunyi (bukan customer/supplier) untuk Payments & jurnal
  name: varchar({ length: 225 }).notNull(),
  isActive: boolean().notNull().default(true),
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp().notNull().defaultNow(),
});

export const expenseClaims = pgTable('expense_claims', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  claimDate: date().notNull(),
  reference: varchar({ length: 100 }),
  payerId: uuid().notNull().references(() => expenseClaimPayers.id),
  payee: varchar({ length: 225 }), // teks bebas: tempat/pihak tujuan pengeluaran (mis. SPBU)
  description: text(),
  journalEntryId: uuid().notNull().references(() => journalEntries.id),
  createdAt: timestamp().notNull().defaultNow(),
});

export const expenseClaimLines = pgTable('expense_claim_lines', {
  id: uuid().defaultRandom().primaryKey(),
  expenseClaimId: uuid().notNull().references(() => expenseClaims.id, { onDelete: 'cascade' }),
  lineNo: integer().notNull().default(0),
  accountId: uuid().notNull().references(() => chartOfAccounts.id), // akun beban/aset
  projectId: uuid().references(() => projects.id), // tag proyek (opsional)
  description: text(),
  amount: numeric({ precision: 18, scale: 2 }).notNull(),
});

export const interAccountTransfers = pgTable('inter_account_transfers', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  transferDate: date().notNull(),
  reference: varchar({ length: 100 }).notNull(),
  description: text(),
  paidFromBankAccountId: uuid().notNull().references(() => bankAccounts.id),
  receivedInBankAccountId: uuid().notNull().references(() => bankAccounts.id),
  amount: numeric({ precision: 18, scale: 2 }).notNull(),
  paidFromCleared: boolean().notNull().default(true),
  receivedInCleared: boolean().notNull().default(true),
  journalEntryId: uuid().notNull().references(() => journalEntries.id),
});

export const bankReconciliations = pgTable('bank_reconciliations', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  bankAccountId: uuid().notNull().references(() => bankAccounts.id),
  reconciliationDate: date().notNull(),
  statementBalance: numeric({ precision: 18, scale: 2 }).notNull(),
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp().notNull().defaultNow(),
});

export const projects = pgTable('projects', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  code: varchar({ length: 50 }),
  name: varchar({ length: 225 }).notNull(),
  customerId: uuid().references(() => contacts.id), // pelanggan pemilik proyek (opsional)
  status: projectStatusEnum().notNull().default('active'),
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp().notNull().defaultNow(),
});

export const salesQuotes = pgTable('sales_quotes', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  customerId: uuid().notNull().references(() => contacts.id),
  issueDate: date().notNull(),
  validDays: integer(), // masa berlaku dalam hari; Expiry date dihitung = issueDate + validDays
  reference: varchar({ length: 100 }),
  billingAddress: text(),
  description: text(),
  createdAt: timestamp().notNull().defaultNow(),
});

export const salesQuoteLines = pgTable('sales_quote_lines', {
  id: uuid().defaultRandom().primaryKey(),
  salesQuoteId: uuid().notNull().references(() => salesQuotes.id, { onDelete: 'cascade' }),
  lineNo: integer().notNull().default(0), // urutan baris sesuai input
  description: text().notNull(),
  qty: numeric({ precision: 18, scale: 2 }).notNull(),
  unitPrice: numeric({ precision: 18, scale: 2 }).notNull(),
});

export const salesOrders = pgTable('sales_orders', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  customerId: uuid().notNull().references(() => contacts.id),
  issueDate: date().notNull(),
  reference: varchar({ length: 100 }),
  description: text(),
  createdAt: timestamp().notNull().defaultNow(),
});

export const salesOrderLines = pgTable('sales_order_lines', {
  id: uuid().defaultRandom().primaryKey(),
  salesOrderId: uuid().notNull().references(() => salesOrders.id, { onDelete: 'cascade' }),
  lineNo: integer().notNull().default(0), // urutan baris sesuai input
  description: text().notNull(),
  qty: numeric({ precision: 18, scale: 2 }).notNull(),
  unitPrice: numeric({ precision: 18, scale: 2 }).notNull(),
});

export const creditNotes = pgTable('credit_notes', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  customerId: uuid().notNull().references(() => contacts.id),
  issueDate: date().notNull(),
  reference: varchar({ length: 100 }),
  description: text(),
  journalEntryId: uuid().notNull().references(() => journalEntries.id), // jurnal diposting saat Credit Note dibuat
  createdAt: timestamp().notNull().defaultNow(),
});

export const creditNoteLines = pgTable('credit_note_lines', {
  id: uuid().defaultRandom().primaryKey(),
  creditNoteId: uuid().notNull().references(() => creditNotes.id, { onDelete: 'cascade' }),
  lineNo: integer().notNull().default(0), // urutan baris sesuai input
  accountId: uuid().notNull().references(() => chartOfAccounts.id), // akun Income yang dikurangi
  qty: numeric({ precision: 18, scale: 2 }).notNull(),
  unitPrice: numeric({ precision: 18, scale: 2 }).notNull(),
});

export const latePaymentFees = pgTable('late_payment_fees', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  customerId: uuid().notNull().references(() => contacts.id),
  salesInvoiceId: uuid().notNull().references(() => salesInvoices.id), // faktur yang terlambat dibayar
  feeDate: date().notNull(),
  amount: numeric({ precision: 18, scale: 2 }).notNull(), // diisi manual
  createdAt: timestamp().notNull().defaultNow(),
});

export const deliveryNotes = pgTable('delivery_notes', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  customerId: uuid().notNull().references(() => contacts.id),
  salesOrderId: uuid().references(() => salesOrders.id, { onDelete: 'set null' }),
  salesInvoiceId: uuid().references(() => salesInvoices.id, { onDelete: 'set null' }),
  deliveryDate: date().notNull(),
  reference: varchar({ length: 100 }),
  deliveryAddress: text(),
  description: text(),
  createdAt: timestamp().notNull().defaultNow(),
});

export const deliveryNoteLines = pgTable('delivery_note_lines', {
  id: uuid().defaultRandom().primaryKey(),
  deliveryNoteId: uuid().notNull().references(() => deliveryNotes.id, { onDelete: 'cascade' }),
  lineNo: integer().notNull().default(0), // urutan baris sesuai input
  description: text().notNull(),
  qty: numeric({ precision: 18, scale: 2 }).notNull(),
});

export const billableTimeStatusEnum = pgEnum('billable_time_status', ['uninvoiced', 'invoiced', 'written_off']);

export const billableTimes = pgTable('billable_times', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  customerId: uuid().references(() => contacts.id),
  workDate: date().notNull(),
  description: text(),
  hourlyRate: numeric({ precision: 18, scale: 2 }).notNull().default('0.00'),
  hours: integer().notNull().default(0),
  minutes: integer().notNull().default(0),
  status: billableTimeStatusEnum().notNull().default('uninvoiced'),
  writtenOffDate: date(),
  salesInvoiceId: uuid().references(() => salesInvoices.id, { onDelete: 'set null' }),
  journalEntryId: uuid().references(() => journalEntries.id), // jurnal pembentukan aset (kosong bila amount 0)
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp().notNull().defaultNow(),
});

export const withholdingTaxReceipts = pgTable('withholding_tax_receipts', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  customerId: uuid().notNull().references(() => contacts.id),
  receiptDate: date().notNull(),
  amount: numeric({ precision: 18, scale: 2 }).notNull(),
  description: text(),
  journalEntryId: uuid().references(() => journalEntries.id), // jurnal posting terakhir
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp().notNull().defaultNow(),
});

export const purchaseQuoteStatusEnum = pgEnum('purchase_quote_status', ['active', 'cancelled']);

export const purchaseQuotes = pgTable('purchase_quotes', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  supplierId: uuid().notNull().references(() => contacts.id),
  issueDate: date().notNull(),
  reference: varchar({ length: 100 }),
  description: text(),
  status: purchaseQuoteStatusEnum().notNull().default('active'),
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp().notNull().defaultNow(),
});

export const purchaseQuoteLines = pgTable('purchase_quote_lines', {
  id: uuid().defaultRandom().primaryKey(),
  purchaseQuoteId: uuid().notNull().references(() => purchaseQuotes.id, { onDelete: 'cascade' }),
  lineNo: integer().notNull().default(0), // urutan baris sesuai input
  description: text().notNull(),
  qty: numeric({ precision: 18, scale: 2 }).notNull(),
  unitPrice: numeric({ precision: 18, scale: 2 }).notNull(),
});

export const debitNotes = pgTable('debit_notes', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  supplierId: uuid().notNull().references(() => contacts.id),
  purchaseInvoiceId: uuid().references(() => purchaseInvoices.id), // opsional; bila diisi, memotong sisa tagihan faktur ini
  issueDate: date().notNull(),
  reference: varchar({ length: 100 }),
  description: text(),
  journalEntryId: uuid().notNull().references(() => journalEntries.id), // jurnal diposting saat Debit Note dibuat
  createdAt: timestamp().notNull().defaultNow(),
});

export const debitNoteLines = pgTable('debit_note_lines', {
  id: uuid().defaultRandom().primaryKey(),
  debitNoteId: uuid().notNull().references(() => debitNotes.id, { onDelete: 'cascade' }),
  lineNo: integer().notNull().default(0), // urutan baris sesuai input
  accountId: uuid().notNull().references(() => chartOfAccounts.id), // akun Expense yang dikurangi
  qty: numeric({ precision: 18, scale: 2 }).notNull(),
  unitPrice: numeric({ precision: 18, scale: 2 }).notNull(),
});

export const goodsReceipts = pgTable('goods_receipts', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  supplierId: uuid().notNull().references(() => contacts.id),
  inventoryLocationId: uuid().notNull().references(() => inventoryLocations.id),
  purchaseOrderId: uuid().references(() => purchaseOrders.id, { onDelete: 'set null' }),
  purchaseInvoiceId: uuid().references(() => purchaseInvoices.id, { onDelete: 'set null' }),
  receiptDate: date().notNull(),
  reference: varchar({ length: 100 }),
  description: text(),
  createdAt: timestamp().notNull().defaultNow(),
});

export const goodsReceiptLines = pgTable('goods_receipt_lines', {
  id: uuid().defaultRandom().primaryKey(),
  goodsReceiptId: uuid().notNull().references(() => goodsReceipts.id, { onDelete: 'cascade' }),
  inventoryItemId: uuid().references(() => inventoryItems.id),
  lineNo: integer().notNull().default(0), // urutan baris sesuai input
  description: text().notNull(),
  qty: numeric({ precision: 18, scale: 2 }).notNull(),
});

export const inventoryLocations = pgTable('inventory_locations', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  code: varchar({ length: 50 }),
  name: varchar({ length: 225 }).notNull(),
  isDefault: boolean().notNull().default(false), // true = lokasi bawaan bisnis (satu per bisnis)
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp().notNull().defaultNow(),
});

export const inventoryItems = pgTable('inventory_items', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  code: varchar({ length: 50 }),
  name: varchar({ length: 225 }).notNull(),
  unitName: varchar({ length: 50 }), // satuan, contoh: pcs, kg, box
  description: text(),
  salesUnitPrice: numeric({ precision: 18, scale: 2 }), // harga jual bawaan
  purchaseUnitPrice: numeric({ precision: 18, scale: 2 }), // harga beli bawaan
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp().notNull().defaultNow(),
});

export const inventoryWriteOffs = pgTable('inventory_write_offs', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  inventoryLocationId: uuid().notNull().references(() => inventoryLocations.id),
  allocationAccountId: uuid().notNull().references(() => chartOfAccounts.id), // akun Expense yang didebit
  writeOffDate: date().notNull(),
  reference: varchar({ length: 100 }),
  description: text(),
  journalEntryId: uuid().notNull().references(() => journalEntries.id), // jurnal diposting saat write-off dibuat
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp().notNull().defaultNow(),
});

export const inventoryWriteOffLines = pgTable('inventory_write_off_lines', {
  id: uuid().defaultRandom().primaryKey(),
  inventoryWriteOffId: uuid().notNull().references(() => inventoryWriteOffs.id, { onDelete: 'cascade' }),
  inventoryItemId: uuid().notNull().references(() => inventoryItems.id),
  lineNo: integer().notNull().default(0), // urutan baris sesuai input
  qty: numeric({ precision: 18, scale: 2 }).notNull(),
  unitCost: numeric({ precision: 18, scale: 2 }).notNull(), // harga rata-rata saat disimpan
});

export const inventoryTransfers = pgTable('inventory_transfers', {
  id: uuid().defaultRandom().primaryKey(),
  businessId: uuid().notNull().references(() => businesses.id, { onDelete: 'cascade' }),
  fromLocationId: uuid().notNull().references(() => inventoryLocations.id), // lokasi asal stok
  toLocationId: uuid().notNull().references(() => inventoryLocations.id), // lokasi tujuan stok
  transferDate: date().notNull(),
  reference: varchar({ length: 100 }),
  description: text(),
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp().notNull().defaultNow(),
});

export const inventoryTransferLines = pgTable('inventory_transfer_lines', {
  id: uuid().defaultRandom().primaryKey(),
  inventoryTransferId: uuid().notNull().references(() => inventoryTransfers.id, { onDelete: 'cascade' }),
  inventoryItemId: uuid().notNull().references(() => inventoryItems.id),
  lineNo: integer().notNull().default(0), // urutan baris sesuai input
  qty: numeric({ precision: 18, scale: 2 }).notNull(),
});