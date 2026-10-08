import { db } from "../db";
import {
  cashFundIncome,
  CASH_INCOME_BANK_TYPE,
  type CashFundIncome,
  type CashFundIncomeInput,
  type CashFundIncomeUpdateInput,
} from "@shared/schema";
import { eq, desc } from "drizzle-orm";
import { toMoney } from "../lib/money";
import { syncLinkedBankTransaction, type LinkedBankTransaction } from "./bankTransactions";

function withdrawalTwin(note: string | null | undefined, amount: string, date: string): LinkedBankTransaction {
  return { type: "withdrawal", description: note?.trim() || "Withdrawal from bank", amount, date, receiptPhotoUrl: null };
}

export async function listCashFundIncome(): Promise<CashFundIncome[]> {
  return db.select().from(cashFundIncome).orderBy(desc(cashFundIncome.date));
}

export async function createCashFundIncome(data: CashFundIncomeInput): Promise<CashFundIncome> {
  const { bankTransfer, ...fields } = data;
  const amount = toMoney(fields.amount);
  return db.transaction(async (tx) => {
    const bankTransactionId = await syncLinkedBankTransaction(
      tx,
      null,
      bankTransfer ? withdrawalTwin(fields.note, amount, fields.date) : null
    );
    const [row] = await tx
      .insert(cashFundIncome)
      .values({
        ...fields,
        // The schema's refine guarantees a type whenever bankTransfer is off.
        type: bankTransfer ? CASH_INCOME_BANK_TYPE : fields.type!,
        donorName: bankTransfer ? null : fields.donorName,
        amount,
        bankTransactionId,
      })
      .returning();
    return row;
  });
}

export async function updateCashFundIncome(id: number, data: CashFundIncomeUpdateInput): Promise<CashFundIncome | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(cashFundIncome).where(eq(cashFundIncome.id, id));
    if (!current) return null;

    const { bankTransfer, amount, ...rest } = data;
    const changes = { ...rest, ...(amount !== undefined ? { amount: toMoney(amount) } : {}) };
    const merged = { ...current, ...changes };
    const linked = bankTransfer ?? current.bankTransactionId !== null;

    const bankTransactionId = await syncLinkedBankTransaction(
      tx,
      current.bankTransactionId,
      linked ? withdrawalTwin(merged.note, merged.amount, merged.date) : null
    );
    const [row] = await tx
      .update(cashFundIncome)
      .set({
        ...changes,
        // Unlinking without a type is rejected by updateCashFundIncomeSchema.
        type: linked ? CASH_INCOME_BANK_TYPE : (rest.type ?? current.type),
        ...(linked ? { donorName: null } : {}),
        bankTransactionId,
      })
      .where(eq(cashFundIncome.id, id))
      .returning();
    return row;
  });
}

export async function deleteCashFundIncome(id: number): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .delete(cashFundIncome)
      .where(eq(cashFundIncome.id, id))
      .returning({ bankTransactionId: cashFundIncome.bankTransactionId });
    if (!row) return false;
    await syncLinkedBankTransaction(tx, row.bankTransactionId, null);
    return true;
  });
}
