import { db } from "../db";
import { bankTransactions, expenses, settings, cashFundIncome, cashFundExpenses } from "@shared/schema";
import { sql, eq, isNotNull, and } from "drizzle-orm";
import { CASH_INCOME_BANK_TYPE } from "@shared/schema";
import { fromMoney } from "../lib/money";

export type BalanceInputs = {
  bankOpeningBalance: number;
  totalDeposits: number;
  totalWithdrawals: number;
  totalWithdrawalsToHand: number;
  totalCashExpenseFromHand: number;
  totalEventExpensesPaidFromBank: number;
  totalEventExpensesPaidFromCash: number;
  cashOpeningBalance: number;
  totalCashIncome: number;
  totalOffering: number;
  totalDonation: number;
  totalFromBank: number;
  totalCashExpenses: number;
  totalToBank: number;
};

export async function getBalanceInputs(): Promise<BalanceInputs> {
  const [settingsRow] = await db.select().from(settings).limit(1);
  const bankOpeningBalance = settingsRow ? fromMoney(settingsRow.bankOpeningBalance) : 0;
  const cashOpeningBalance = settingsRow ? fromMoney(settingsRow.cashOpeningBalance) : 0;

  const [depositRow] = await db
    .select({ total: sql<string>`coalesce(sum(${bankTransactions.amount}), 0)` })
    .from(bankTransactions)
    .where(eq(bankTransactions.type, "deposit"));
  const totalDeposits = fromMoney(depositRow.total);

  const [withdrawalRow] = await db
    .select({ total: sql<string>`coalesce(sum(${bankTransactions.amount}), 0)` })
    .from(bankTransactions)
    .where(eq(bankTransactions.type, "withdrawal"));
  const totalWithdrawals = fromMoney(withdrawalRow.total);

  // Withdrawals logged from the Cash Fund ("Received from bank") land in
  // the Cash Fund, not Balance in Hand -- counting them here too would
  // double-count that money.
  const [withdrawalToHandRow] = await db
    .select({ total: sql<string>`coalesce(sum(${bankTransactions.amount}), 0)` })
    .from(bankTransactions)
    .where(and(eq(bankTransactions.type, "withdrawal"), eq(bankTransactions.linkedFromCash, false)));
  const totalWithdrawalsToHand = fromMoney(withdrawalToHandRow.total);

  const [cashExpenseFromHandRow] = await db
    .select({ total: sql<string>`coalesce(sum(${bankTransactions.amount}), 0)` })
    .from(bankTransactions)
    .where(eq(bankTransactions.type, "cash_expense"));
  const totalCashExpenseFromHand = fromMoney(cashExpenseFromHandRow.total);

  // Event spending is never paid directly from the bank -- it comes out of
  // whichever pot the treasurer picks when logging the expense: bank
  // hand-cash (reduces Balance in Hand) or the Cash Fund (reduces Cash Fund
  // balance). `event_id IS NOT NULL` is defensive: no new eventId-null
  // ("general") expense rows get created after the bank_transactions
  // migration shipped, but this guards against any stray ones.
  const [eventExpensesPaidFromBankRow] = await db
    .select({ total: sql<string>`coalesce(sum(${expenses.amount}), 0)` })
    .from(expenses)
    .where(and(isNotNull(expenses.eventId), eq(expenses.status, "paid"), eq(expenses.fundSource, "bank")));
  const totalEventExpensesPaidFromBank = fromMoney(eventExpensesPaidFromBankRow.total);

  const [eventExpensesPaidFromCashRow] = await db
    .select({ total: sql<string>`coalesce(sum(${expenses.amount}), 0)` })
    .from(expenses)
    .where(and(isNotNull(expenses.eventId), eq(expenses.status, "paid"), eq(expenses.fundSource, "cash")));
  const totalEventExpensesPaidFromCash = fromMoney(eventExpensesPaidFromCashRow.total);

  const [cashIncomeRow] = await db
    .select({ total: sql<string>`coalesce(sum(${cashFundIncome.amount}), 0)` })
    .from(cashFundIncome);
  const totalCashIncome = fromMoney(cashIncomeRow.total);

  const [offeringRow] = await db
    .select({ total: sql<string>`coalesce(sum(${cashFundIncome.amount}), 0)` })
    .from(cashFundIncome)
    .where(eq(cashFundIncome.type, "offering"));
  const totalOffering = fromMoney(offeringRow.total);

  const [donationRow] = await db
    .select({ total: sql<string>`coalesce(sum(${cashFundIncome.amount}), 0)` })
    .from(cashFundIncome)
    .where(eq(cashFundIncome.type, "donation"));
  const totalDonation = fromMoney(donationRow.total);

  const [fromBankRow] = await db
    .select({ total: sql<string>`coalesce(sum(${cashFundIncome.amount}), 0)` })
    .from(cashFundIncome)
    .where(eq(cashFundIncome.type, CASH_INCOME_BANK_TYPE));
  const totalFromBank = fromMoney(fromBankRow.total);

  const [cashExpenseRow] = await db
    .select({ total: sql<string>`coalesce(sum(${cashFundExpenses.amount}), 0)` })
    .from(cashFundExpenses);
  const totalCashExpenses = fromMoney(cashExpenseRow.total);

  const [toBankRow] = await db
    .select({ total: sql<string>`coalesce(sum(${cashFundExpenses.amount}), 0)` })
    .from(cashFundExpenses)
    .where(isNotNull(cashFundExpenses.bankTransactionId));
  const totalToBank = fromMoney(toBankRow.total);

  return {
    bankOpeningBalance,
    totalDeposits,
    totalWithdrawals,
    totalWithdrawalsToHand,
    totalCashExpenseFromHand,
    totalEventExpensesPaidFromBank,
    totalEventExpensesPaidFromCash,
    cashOpeningBalance,
    totalCashIncome,
    totalOffering,
    totalDonation,
    totalFromBank,
    totalCashExpenses,
    totalToBank,
  };
}

