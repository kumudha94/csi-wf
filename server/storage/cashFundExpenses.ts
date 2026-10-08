import { db } from "../db";
import { cashFundExpenses, type CashFundExpense, type CashFundExpenseInput } from "@shared/schema";
import { eq, desc } from "drizzle-orm";
import { toMoney } from "../lib/money";
import { syncLinkedBankTransaction, type LinkedBankTransaction } from "./bankTransactions";

function depositTwin(row: Pick<CashFundExpense, "description" | "amount" | "date" | "receiptPhotoUrl">): LinkedBankTransaction {
  return {
    type: "deposit",
    description: row.description,
    amount: row.amount,
    date: row.date,
    receiptPhotoUrl: row.receiptPhotoUrl ?? null,
  };
}

export async function listCashFundExpenses(): Promise<CashFundExpense[]> {
  return db.select().from(cashFundExpenses).orderBy(desc(cashFundExpenses.date));
}

export async function createCashFundExpense(data: CashFundExpenseInput): Promise<CashFundExpense> {
  const { bankTransfer, ...fields } = data;
  const values = { ...fields, amount: toMoney(fields.amount), receiptPhotoUrl: fields.receiptPhotoUrl ?? null };
  return db.transaction(async (tx) => {
    const bankTransactionId = await syncLinkedBankTransaction(tx, null, bankTransfer ? depositTwin(values) : null);
    const [row] = await tx
      .insert(cashFundExpenses)
      .values({ ...values, bankTransactionId })
      .returning();
    return row;
  });
}

export async function updateCashFundExpense(
  id: number,
  data: Partial<CashFundExpenseInput>
): Promise<CashFundExpense | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(cashFundExpenses).where(eq(cashFundExpenses.id, id));
    if (!current) return null;

    const { bankTransfer, amount, ...rest } = data;
    const changes = { ...rest, ...(amount !== undefined ? { amount: toMoney(amount) } : {}) };
    const linked = bankTransfer ?? current.bankTransactionId !== null;

    const bankTransactionId = await syncLinkedBankTransaction(
      tx,
      current.bankTransactionId,
      linked ? depositTwin({ ...current, ...changes }) : null
    );
    const [row] = await tx
      .update(cashFundExpenses)
      .set({ ...changes, bankTransactionId })
      .where(eq(cashFundExpenses.id, id))
      .returning();
    return row;
  });
}

export async function deleteCashFundExpense(id: number): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .delete(cashFundExpenses)
      .where(eq(cashFundExpenses.id, id))
      .returning({ bankTransactionId: cashFundExpenses.bankTransactionId });
    if (!row) return false;
    await syncLinkedBankTransaction(tx, row.bankTransactionId, null);
    return true;
  });
}
