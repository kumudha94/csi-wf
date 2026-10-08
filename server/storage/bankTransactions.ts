import { db } from "../db";
import { bankTransactions, type BankTransaction, type BankTransactionInput } from "@shared/schema";
import { eq, desc, and, gte, lte } from "drizzle-orm";
import { toMoney } from "../lib/money";

export async function getBankTransaction(id: number): Promise<BankTransaction | null> {
  const [row] = await db.select().from(bankTransactions).where(eq(bankTransactions.id, id));
  return row ?? null;
}

export async function listBankTransactions(): Promise<BankTransaction[]> {
  return db.select().from(bankTransactions).orderBy(desc(bankTransactions.date));
}

export async function createBankTransaction(data: BankTransactionInput): Promise<BankTransaction> {
  const [row] = await db
    .insert(bankTransactions)
    .values({ ...data, amount: toMoney(data.amount) })
    .returning();
  return row;
}

export async function updateBankTransaction(
  id: number,
  data: Partial<BankTransactionInput>
): Promise<BankTransaction | null> {
  const { amount, ...rest } = data;
  const [row] = await db
    .update(bankTransactions)
    .set({ ...rest, ...(amount !== undefined ? { amount: toMoney(amount) } : {}) })
    .where(eq(bankTransactions.id, id))
    .returning();
  return row ?? null;
}

export async function deleteBankTransaction(id: number): Promise<boolean> {
  const result = await db
    .delete(bankTransactions)
    .where(eq(bankTransactions.id, id))
    .returning({ id: bankTransactions.id });
  return result.length > 0;
}

// Powers the "[Month] deposit completed/pending" status line on the Bank
// screen and Dashboard: a simple existence check, no amount reconciliation.
export async function hasDepositInRange(from: string, to: string): Promise<boolean> {
  const [row] = await db
    .select({ id: bankTransactions.id })
    .from(bankTransactions)
    .where(and(eq(bankTransactions.type, "deposit"), gte(bankTransactions.date, from), lte(bankTransactions.date, to)))
    .limit(1);
  return !!row;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type LinkedBankTransaction = Pick<
  BankTransaction,
  "type" | "description" | "amount" | "date" | "receiptPhotoUrl"
>;

// Creates, updates or removes the Bank Fund twin of a Cash Fund entry so it
// always mirrors that entry -- pass `twin: null` to unlink. Returns the
// twin's id (null once unlinked), for the cash row's bankTransactionId.
export async function syncLinkedBankTransaction(
  tx: Tx,
  currentId: number | null,
  twin: LinkedBankTransaction | null
): Promise<number | null> {
  if (!twin) {
    if (currentId !== null) await tx.delete(bankTransactions).where(eq(bankTransactions.id, currentId));
    return null;
  }
  if (currentId !== null) {
    await tx.update(bankTransactions).set(twin).where(eq(bankTransactions.id, currentId));
    return currentId;
  }
  const [row] = await tx
    .insert(bankTransactions)
    .values({ ...twin, linkedFromCash: true })
    .returning({ id: bankTransactions.id });
  return row.id;
}
