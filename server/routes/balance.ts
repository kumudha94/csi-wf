import { Router } from "express";
import { wrap } from "../lib/asyncHandler";
import { getBalanceInputs } from "../storage/balance";
import { hasDepositInRange } from "../storage/bankTransactions";
import { computeBalance } from "../lib/balance";
import { getDepositWindow, getMonthLabel } from "../lib/dateRange";

export const balanceRouter = Router();

balanceRouter.get(
  "/",
  wrap(async (_req, res) => {
    const inputs = await getBalanceInputs();

    const bankBalance = computeBalance({
      openingBalance: inputs.bankOpeningBalance,
      totalContributions: inputs.totalDeposits,
      totalPaidExpenses: inputs.totalWithdrawals,
    });
    const balanceInHand = computeBalance({
      openingBalance: 0,
      totalContributions: inputs.totalWithdrawalsToHand,
      totalPaidExpenses: inputs.totalCashExpenseFromHand + inputs.totalEventExpensesPaidFromBank,
    });
    // Event expenses can also be paid from the Cash Fund (fundSource
    // "cash"), so those reduce Cash Fund balance the same way meeting
    // expenses do.
    const cashBalance = computeBalance({
      openingBalance: inputs.cashOpeningBalance,
      totalContributions: inputs.totalCashIncome,
      totalPaidExpenses: inputs.totalCashExpenses + inputs.totalEventExpensesPaidFromCash,
    });

    const now = new Date();
    const depositWindow = getDepositWindow(now);
    const depositCompleted = await hasDepositInRange(depositWindow.from, depositWindow.to);

    res.json({
      bankFund: {
        openingBalance: inputs.bankOpeningBalance,
        totalDeposits: inputs.totalDeposits,
        totalWithdrawals: inputs.totalWithdrawals,
        balance: bankBalance,
        balanceInHand,
        depositStatus: { monthLabel: getMonthLabel(now), completed: depositCompleted },
      },
      cashFund: {
        openingBalance: inputs.cashOpeningBalance,
        // Income/expenses exclude bank transfers, which are reported on
        // their own (they move the balance but aren't earning or spending).
        totalIncome: computeBalance({ openingBalance: 0, totalContributions: inputs.totalOffering + inputs.totalDonation, totalPaidExpenses: 0 }),
        totalOffering: inputs.totalOffering,
        totalDonation: inputs.totalDonation,
        totalFromBank: inputs.totalFromBank,
        totalExpenses: computeBalance({ openingBalance: 0, totalContributions: inputs.totalCashExpenses, totalPaidExpenses: inputs.totalToBank }),
        totalToBank: inputs.totalToBank,
        balance: cashBalance,
      },
    });
  })
);

