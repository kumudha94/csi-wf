import { pgTable, pgEnum, serial, varchar, text, integer, numeric, timestamp, uniqueIndex, jsonb, boolean } from "drizzle-orm/pg-core";
import { z } from "zod";

export const dateStringSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD");

// ---------- auth_account ----------
export const authAccount = pgTable("auth_account", {
  id: serial("id").primaryKey(),
  pinHash: varchar("pin_hash", { length: 255 }).notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type AuthAccount = typeof authAccount.$inferSelect;

// ---------- members ----------
export const MEMBER_STATUSES = ["active", "inactive", "died"] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];
export const memberStatusEnum = pgEnum("member_status", MEMBER_STATUSES);

export const members = pgTable(
  "members",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 150 }).notNull(),
    lastName: varchar("last_name", { length: 150 }),
    santhaNumber: varchar("santha_number", { length: 50 }).notNull(),
    oldMemNo: varchar("old_mem_no", { length: 50 }),
    phone: varchar("phone", { length: 20 }),
    address: text("address"),
    age: integer("age"),
    remarks: text("remarks"),
    status: memberStatusEnum("status").notNull().default("active"),
    // The santha amount this member pays each month, so a future bulk
    // "generate this month's contributions" flow can prefill from it
    // instead of a treasurer typing ~300 amounts by hand.
    defaultAmount: numeric("default_amount", { precision: 10, scale: 2 }).notNull().default("0"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    santhaNumberIdx: uniqueIndex("members_santha_number_idx").on(table.santhaNumber),
  })
);
export type Member = typeof members.$inferSelect;

export const insertMemberSchema = z.object({
  name: z.string().min(1, "Name is required").max(150),
  lastName: z.string().max(150).nullable().optional(),
  santhaNumber: z.string().min(1, "Santha number is required").max(50),
  oldMemNo: z.string().max(50).nullable().optional(),
  phone: z.string().max(20).nullable().optional(),
  address: z.string().nullable().optional(),
  age: z.coerce.number().int().positive().max(150).nullable().optional(),
  remarks: z.string().nullable().optional(),
  status: z.enum(MEMBER_STATUSES).default("active"),
  defaultAmount: z.coerce.number().nonnegative("Default amount cannot be negative").default(0),
});
export type MemberInput = z.infer<typeof insertMemberSchema>;

// ---------- attribute_definitions ----------
export const ATTRIBUTE_TYPES = ["text", "number", "date", "list"] as const;
export type AttributeType = (typeof ATTRIBUTE_TYPES)[number];

export const attributeDefinitions = pgTable(
  "attribute_definitions",
  {
    id: serial("id").primaryKey(),
    key: varchar("key", { length: 60 }).notNull(),
    label: varchar("label", { length: 100 }).notNull(),
    type: varchar("type", { length: 20 }).notNull().default("text"),
    options: jsonb("options").$type<string[]>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    keyIdx: uniqueIndex("attribute_definitions_key_idx").on(table.key),
  })
);
export type AttributeDefinition = typeof attributeDefinitions.$inferSelect;

export const insertAttributeDefinitionSchema = z
  .object({
    key: z
      .string()
      .min(1)
      .max(60)
      .regex(/^[a-z][a-z0-9_]*$/, "key must be lowercase letters, numbers, and underscores, starting with a letter"),
    label: z.string().min(1, "Label is required").max(100),
    type: z.enum(ATTRIBUTE_TYPES).default("text"),
    options: z.array(z.string().trim().min(1)).max(50).optional(),
  })
  .refine((data) => data.type !== "list" || (data.options && data.options.length > 0), {
    message: "List fields need at least one option",
    path: ["options"],
  });
export type AttributeDefinitionInput = z.infer<typeof insertAttributeDefinitionSchema>;

// `key` is intentionally excluded here — it's the join column member_attribute_values.attributeKey
// relies on, so renaming it after values exist would silently orphan them. Editing is limited to
// the display-facing fields.
export const updateAttributeDefinitionSchema = z
  .object({
    label: z.string().min(1, "Label is required").max(100).optional(),
    type: z.enum(ATTRIBUTE_TYPES).optional(),
    options: z.array(z.string().trim().min(1)).max(50).optional(),
  })
  .refine((data) => data.type !== "list" || (data.options && data.options.length > 0), {
    message: "List fields need at least one option",
    path: ["options"],
  });
export type AttributeDefinitionUpdateInput = z.infer<typeof updateAttributeDefinitionSchema>;

// ---------- member_attribute_values ----------
export const memberAttributeValues = pgTable(
  "member_attribute_values",
  {
    id: serial("id").primaryKey(),
    memberId: integer("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    attributeKey: varchar("attribute_key", { length: 60 }).notNull(),
    value: text("value"),
  },
  (table) => ({
    memberKeyIdx: uniqueIndex("member_attribute_values_member_key_idx").on(table.memberId, table.attributeKey),
  })
);
export type MemberAttributeValue = typeof memberAttributeValues.$inferSelect;

// ---------- events ----------
// Once an event has moved its leftover/shortfall to BankFund or CashFund,
// this records where and when -- permanent and irreversible, so the UI can
// stop offering the transfer action and show a settled state instead.
export const EVENT_FUND_TARGETS = ["bank", "cash"] as const;
export type EventFundTarget = (typeof EVENT_FUND_TARGETS)[number];

export const events = pgTable("events", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 150 }).notNull(),
  details: text("details"),
  // Nullable: events created before this field existed have no date, and a
  // treasurer may log an event before its date is finalized. Required only
  // once hasEventFund is set -- see insertEventSchema's refine below.
  eventDate: varchar("event_date", { length: 10 }),
  // Whether this event tracks its own Offering/Donation collection instead
  // of paying its expenses from BankFund/CashFund. Locked once the event has
  // any expense rows -- see routes/events.ts.
  hasEventFund: boolean("has_event_fund").notNull().default(false),
  fundTransferredTo: varchar("fund_transferred_to", { length: 10 }),
  fundTransferredAt: timestamp("fund_transferred_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type Event = typeof events.$inferSelect;

const eventShape = z.object({
  name: z.string().min(1, "Event name is required").max(150),
  details: z.string().nullable().optional(),
  eventDate: dateStringSchema.nullable().optional(),
  hasEventFund: z.boolean().optional().default(false),
});

export const insertEventSchema = eventShape.refine((data) => !data.hasEventFund || !!data.eventDate, {
  message: "Event date is required when tracking a separate event fund",
  path: ["eventDate"],
});
export type EventInput = z.infer<typeof insertEventSchema>;

// Used for PATCH -- a partial update can't re-validate the hasEventFund/
// eventDate cross-field rule from the patch alone (the route merges it
// against the current row instead, same as updateCashFundIncomeSchema).
export const updateEventSchema = eventShape.partial();
export type EventUpdateInput = z.infer<typeof updateEventSchema>;

// ---------- expenses ----------
export const EXPENSE_STATUSES = ["paid", "pending"] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

// Which pot a paid event expense actually comes out of: "bank" = the
// hand-cash withdrawn from the bank for the event (reduces Balance in
// Hand); "cash" = the Offering/Donation pot (reduces Cash Fund balance);
// "eventFund" = the event's own Offering/Donation collection, tracked
// entirely separately from BankFund/CashFund (see events.hasEventFund).
// Defaults to "bank" so existing rows keep their current behavior exactly
// -- this is a pure additive column, no data migration needed.
export const EXPENSE_FUND_SOURCES = ["bank", "cash", "eventFund"] as const;
export type ExpenseFundSource = (typeof EXPENSE_FUND_SOURCES)[number];

// "debit" = money spent (an expense, the historical meaning of this table).
// "credit" = money collected (an event's own Offering/Donation entry).
// Only meaningful for eventFund rows -- every non-event-fund row is a debit.
export const EXPENSE_TXN_TYPES = ["debit", "credit"] as const;
export type ExpenseTxnType = (typeof EXPENSE_TXN_TYPES)[number];

export const expenses = pgTable("expenses", {
  id: serial("id").primaryKey(),
  eventId: integer("event_id").references(() => events.id, { onDelete: "set null" }),
  description: varchar("description", { length: 255 }).notNull(),
  amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
  receiptPhotoUrl: varchar("receipt_photo_url", { length: 500 }),
  status: varchar("status", { length: 10 }).notNull().default("pending"),
  fundSource: varchar("fund_source", { length: 10 }).notNull().default("bank"),
  txnType: varchar("txn_type", { length: 10 }).notNull().default("debit"),
  // Only meaningful on a credit (event fund Offering/Donation) row -- donors
  // are frequently non-members, so this is free text, not a members FK.
  donorName: varchar("donor_name", { length: 150 }),
  date: varchar("date", { length: 10 }).notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type Expense = typeof expenses.$inferSelect;

export const insertExpenseSchema = z.object({
  eventId: z.coerce.number().int().positive().nullable().optional(),
  description: z.string().min(1, "Description is required").max(255),
  amount: z.coerce.number().positive("Amount must be greater than 0"),
  receiptPhotoUrl: z.string().url().nullable().optional(),
  status: z.enum(EXPENSE_STATUSES).default("pending"),
  fundSource: z.enum(EXPENSE_FUND_SOURCES).default("bank"),
  txnType: z.enum(EXPENSE_TXN_TYPES).default("debit"),
  donorName: z.string().max(150).nullable().optional(),
  date: dateStringSchema,
});
export type ExpenseInput = z.infer<typeof insertExpenseSchema>;

// ---------- contributions ----------
export const contributions = pgTable("contributions", {
  id: serial("id").primaryKey(),
  memberId: integer("member_id")
    .notNull()
    .references(() => members.id, { onDelete: "restrict" }),
  amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
  date: varchar("date", { length: 10 }).notNull(),
  // Which calendar month this payment counts toward (always the 1st of the
  // month), distinct from `date` (when it was physically paid). A single
  // gap-clearing payment produces multiple rows: same date, one row per
  // covered forMonth.
  forMonth: varchar("for_month", { length: 10 }).notNull(),
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type Contribution = typeof contributions.$inferSelect;

export const insertContributionSchema = z.object({
  memberId: z.coerce.number().int().positive("A member must be selected"),
  amount: z.coerce.number().positive("Amount must be greater than 0"),
  date: dateStringSchema,
  forMonth: dateStringSchema,
  note: z.string().nullable().optional(),
});
export type ContributionInput = z.infer<typeof insertContributionSchema>;

// Used by POST /api/contributions/collect: a lump-sum payment that may
// cover several unpaid months at once. The server computes which months
// are owed and splits totalAmount across them — see
// server/lib/contributionMonths.ts.
export const collectContributionSchema = z.object({
  memberId: z.coerce.number().int().positive("A member must be selected"),
  totalAmount: z.coerce.number().positive("Amount must be greater than 0"),
  date: dateStringSchema,
});
export type CollectContributionInput = z.infer<typeof collectContributionSchema>;

// ---------- bank_transactions ----------
export const BANK_TRANSACTION_TYPES = ["deposit", "withdrawal", "cash_expense"] as const;
export type BankTransactionType = (typeof BANK_TRANSACTION_TYPES)[number];

export const bankTransactions = pgTable("bank_transactions", {
  id: serial("id").primaryKey(),
  // deposit = money moved into the bank (e.g. depositing collected
  // contributions, or redepositing leftover in-hand cash). withdrawal =
  // money taken out of the bank into hand, for an upcoming event.
  // cash_expense = money spent from the in-hand cash.
  type: varchar("type", { length: 20 }).notNull(),
  description: varchar("description", { length: 255 }).notNull(),
  amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
  date: varchar("date", { length: 10 }).notNull(),
  receiptPhotoUrl: varchar("receipt_photo_url", { length: 500 }),
  // True when this row is the bank-side twin of a Cash Fund entry logged
  // with the "from bank"/"to bank" toggle (see cashFundIncome/
  // cashFundExpenses.bankTransactionId). Edited/deleted only through that
  // cash entry, and a linked withdrawal goes into the Cash Fund rather than
  // Balance in Hand.
  linkedFromCash: boolean("linked_from_cash").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type BankTransaction = typeof bankTransactions.$inferSelect;

export const insertBankTransactionSchema = z.object({
  type: z.enum(BANK_TRANSACTION_TYPES),
  description: z.string().min(1, "Description is required").max(255),
  amount: z.coerce.number().positive("Amount must be greater than 0"),
  date: dateStringSchema,
  receiptPhotoUrl: z.string().url().nullable().optional(),
});
export type BankTransactionInput = z.infer<typeof insertBankTransactionSchema>;

// ---------- cash_fund_income ----------
export const CASH_INCOME_TYPES = ["offering", "donation"] as const;
export type CashIncomeType = (typeof CASH_INCOME_TYPES)[number];
// Stored type of a cash entry received from the bank (bankTransfer on
// input). Never chosen directly -- kept out of CASH_INCOME_TYPES so the
// offering/donation totals exclude it automatically.
export const CASH_INCOME_BANK_TYPE = "bank";

export const cashFundIncome = pgTable("cash_fund_income", {
  id: serial("id").primaryKey(),
  type: varchar("type", { length: 10 }).notNull(),
  // Set when this entry is cash withdrawn from the bank: points at the
  // linked bank_transactions withdrawal kept in sync with this row.
  bankTransactionId: integer("bank_transaction_id").references(() => bankTransactions.id, { onDelete: "set null" }),
  amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
  date: varchar("date", { length: 10 }).notNull(),
  donorName: varchar("donor_name", { length: 150 }),
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type CashFundIncome = typeof cashFundIncome.$inferSelect;

const cashFundIncomeShape = z.object({
  // Required unless bankTransfer is on (then stored as CASH_INCOME_BANK_TYPE).
  type: z.enum(CASH_INCOME_TYPES).optional(),
  amount: z.coerce.number().positive("Amount must be greater than 0"),
  date: dateStringSchema,
  // Free text, not a members FK: donors are frequently non-members. Only
  // meaningful when type is "donation", but not validated against type —
  // an empty/omitted name is always valid.
  donorName: z.string().max(150).nullable().optional(),
  // Doubles as "Reason / Description" for an Offering (required there, see
  // the refine below) and an optional free-text "Note" for a Donation —
  // same column, label/requirement just depend on `type`.
  note: z.string().nullable().optional(),
  // "Received from bank": also records a matching Bank Fund withdrawal.
  bankTransfer: z.boolean().optional(),
});

export const insertCashFundIncomeSchema = cashFundIncomeShape
  .refine((data) => data.bankTransfer || !!data.type, { message: "Type is required", path: ["type"] })
  .refine(
    (data) => data.bankTransfer || data.type !== "offering" || (!!data.note && data.note.trim().length > 0),
    { message: "Reason / description is required for an offering", path: ["note"] }
  );
export type CashFundIncomeInput = z.infer<typeof insertCashFundIncomeSchema>;

// Used for PATCH -- a partial update doesn't re-validate the offering/note
// cross-field rule, since the resulting merged record isn't known from a
// partial payload alone.
// Turning bankTransfer off needs a real type to fall back to.
export const updateCashFundIncomeSchema = cashFundIncomeShape
  .partial()
  .refine((data) => data.bankTransfer !== false || !!data.type, { message: "Type is required", path: ["type"] });
export type CashFundIncomeUpdateInput = z.infer<typeof updateCashFundIncomeSchema>;

// ---------- cash_fund_expenses ----------
export const cashFundExpenses = pgTable("cash_fund_expenses", {
  id: serial("id").primaryKey(),
  description: varchar("description", { length: 255 }).notNull(),
  amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
  date: varchar("date", { length: 10 }).notNull(),
  receiptPhotoUrl: varchar("receipt_photo_url", { length: 500 }),
  // Set when this entry is cash deposited into the bank: points at the
  // linked bank_transactions deposit kept in sync with this row.
  bankTransactionId: integer("bank_transaction_id").references(() => bankTransactions.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type CashFundExpense = typeof cashFundExpenses.$inferSelect;

// No paid/pending status, unlike `expenses` — cash spending happens same-day.
export const insertCashFundExpenseSchema = z.object({
  description: z.string().min(1, "Description is required").max(255),
  amount: z.coerce.number().positive("Amount must be greater than 0"),
  date: dateStringSchema,
  receiptPhotoUrl: z.string().url().nullable().optional(),
  // "Deposited to bank": also records a matching Bank Fund deposit.
  bankTransfer: z.boolean().optional(),
});
export type CashFundExpenseInput = z.infer<typeof insertCashFundExpenseSchema>;

// ---------- settings ----------
export const settings = pgTable("settings", {
  id: serial("id").primaryKey(),
  // Column name stays "opening_balance" (pre-existing) — only the TS
  // property is renamed, so this is a pure additive migration with no
  // rename for drizzle-kit push to negotiate.
  bankOpeningBalance: numeric("opening_balance", { precision: 10, scale: 2 }).notNull().default("0"),
  cashOpeningBalance: numeric("cash_opening_balance", { precision: 10, scale: 2 }).notNull().default("0"),
});
export type Settings = typeof settings.$inferSelect;
