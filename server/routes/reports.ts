import { Router } from "express";
import { z } from "zod";
import { wrap } from "../lib/asyncHandler";
import * as reportsStorage from "../storage/reports";
import { getSettings } from "../storage/settings";
import { fromMoney } from "../lib/money";
import { computeBalance } from "../lib/balance";
import { generateReportPdf, generateCashFundReportPdf, generateBankFundReportPdf } from "../lib/pdf";
import { db } from "../db";
import { members } from "@shared/schema";

export const reportsRouter = Router();

const rangeSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "from must be YYYY-MM-DD"),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "to must be YYYY-MM-DD"),
});

async function buildReport(from: string, to: string) {
  const totals = await reportsStorage.getReportTotals({ from, to });
  const settingsRow = await getSettings();

  // `settings.bankOpeningBalance` is the balance at the ledger's inception, which
  // is only this report's opening balance when `from` is that inception. For
  // any later range, roll it forward through everything that happened before
  // `from` — otherwise the closing balance silently omits all of that history.
  const inceptionBalance = settingsRow ? fromMoney(settingsRow.bankOpeningBalance) : 0;
  const prior = await reportsStorage.getPriorActivity(from);
  const openingBalance = computeBalance({
    openingBalance: inceptionBalance,
    totalContributions: fromMoney(prior.totalContributions),
    totalPaidExpenses: fromMoney(prior.totalPaidExpenses),
  });

  const totalContributions = fromMoney(totals.totalContributions);
  const totalPaidExpenses = fromMoney(totals.totalPaidExpenses);
  const totalPendingExpenses = fromMoney(totals.totalPendingExpenses);
  const closingBalance = computeBalance({ openingBalance, totalContributions, totalPaidExpenses });

  const expenseRows = await reportsStorage.getExpensesByEvent({ from, to });
  const contributionRows = await reportsStorage.getContributionsInRange({ from, to });

  const memberRows = await db.select({ id: members.id, name: members.name }).from(members);
  const memberNameById = new Map(memberRows.map((m) => [m.id, m.name]));

  const cashInceptionBalance = settingsRow ? fromMoney(settingsRow.cashOpeningBalance) : 0;
  const cashPrior = await reportsStorage.getCashPriorActivity(from);
  const cashOpeningBalance = computeBalance({
    openingBalance: cashInceptionBalance,
    totalContributions: fromMoney(cashPrior.totalCashIncome),
    // Cash-sourced event expenses reduce Cash Fund balance exactly like
    // meeting expenses -- roll them into the same prior-activity figure.
    totalPaidExpenses: fromMoney(cashPrior.totalCashExpenses) + fromMoney(cashPrior.totalCashEventExpenses),
  });

  const cashTotals = await reportsStorage.getCashReportTotals({ from, to });
  const totalCashIncome = fromMoney(cashTotals.totalCashIncome);
  const totalOffering = fromMoney(cashTotals.totalOffering);
  const totalDonation = fromMoney(cashTotals.totalDonation);
  const totalCashExpenses = fromMoney(cashTotals.totalCashExpenses) + fromMoney(cashTotals.totalCashEventExpenses);
  const totalFromBank = fromMoney(cashTotals.totalFromBank);
  const totalToBank = fromMoney(cashTotals.totalToBank);
  const cashClosingBalance = computeBalance({
    openingBalance: cashOpeningBalance,
    totalContributions: totalCashIncome,
    totalPaidExpenses: totalCashExpenses,
  });

  const cashEntries = await reportsStorage.getCashFundEntriesInRange({ from, to });

  return {
    from,
    to,
    openingBalance,
    totalContributions,
    totalPaidExpenses,
    totalPendingExpenses,
    closingBalance,
    expenses: expenseRows,
    contributions: contributionRows.map((c) => ({
      memberName: memberNameById.get(c.memberId) ?? "Unknown",
      amount: c.amount,
      date: c.date,
      note: c.note,
    })),
    cashFund: {
      openingBalance: cashOpeningBalance,
      // Bank transfers move the balance but are reported on their own lines,
      // not as income/expenses.
      totalIncome: computeBalance({ openingBalance: 0, totalContributions: totalCashIncome, totalPaidExpenses: totalFromBank }),
      totalOffering,
      totalDonation,
      totalFromBank,
      totalExpenses: computeBalance({ openingBalance: 0, totalContributions: totalCashExpenses, totalPaidExpenses: totalToBank }),
      totalToBank,
      closingBalance: cashClosingBalance,
      income: cashEntries.income,
      expenses: cashEntries.expenses,
    },
  };
}

reportsRouter.get(
  "/",
  wrap(async (req, res) => {
    const { from, to } = rangeSchema.parse(req.query);
    const report = await buildReport(from, to);
    // buildReport's expenses/contributions arrays keep amount as the raw
    // numeric-column string (that's what generateReportPdf below expects) —
    // convert to plain numbers here so this JSON response matches every
    // other endpoint's contract.
    res.json({
      ...report,
      expenses: report.expenses.map((e) => ({ ...e, amount: fromMoney(e.amount) })),
      contributions: report.contributions.map((c) => ({ ...c, amount: fromMoney(c.amount) })),
      cashFund: {
        ...report.cashFund,
        income: report.cashFund.income.map((i) => ({ ...i, amount: fromMoney(i.amount) })),
        expenses: report.cashFund.expenses.map((e) => ({ ...e, amount: fromMoney(e.amount) })),
      },
    });
  })
);

reportsRouter.get(
  "/pdf",
  wrap(async (req, res) => {
    const { from, to } = rangeSchema.parse(req.query);
    const report = await buildReport(from, to);
    const pdfBuffer = await generateReportPdf(report);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="csi-wf-report-${from}-to-${to}.pdf"`);
    res.send(pdfBuffer);
  })
);

reportsRouter.get(
  "/cash-fund/pdf",
  wrap(async (req, res) => {
    const { from, to } = rangeSchema.parse(req.query);
    const report = await buildReport(from, to);
    const pdfBuffer = await generateCashFundReportPdf({ ...report.cashFund, from, to });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="csi-wf-cash-fund-report-${from}-to-${to}.pdf"`);
    res.send(pdfBuffer);
  })
);

// Independent of buildReport() above -- that still serves the combined
// report's deferred contributions/expenses formula. This uses the correct,
// current Bank Fund model (deposits/withdrawals/balance-in-hand).
async function buildBankFundReport(from: string, to: string) {
  const settingsRow = await getSettings();
  const inceptionBalance = settingsRow ? fromMoney(settingsRow.bankOpeningBalance) : 0;

  const prior = await reportsStorage.getBankFundPriorActivity(from);
  const openingBalance = computeBalance({
    openingBalance: inceptionBalance,
    totalContributions: fromMoney(prior.totalDeposits),
    totalPaidExpenses: fromMoney(prior.totalWithdrawals),
  });
  const openingBalanceInHand = computeBalance({
    openingBalance: 0,
    totalContributions: fromMoney(prior.totalWithdrawalsToHand),
    totalPaidExpenses: fromMoney(prior.totalCashExpenseFromHand) + fromMoney(prior.totalEventExpensesPaidFromBank),
  });

  const totals = await reportsStorage.getBankFundReportTotals({ from, to });
  const totalDeposits = fromMoney(totals.totalDeposits);
  const totalWithdrawals = fromMoney(totals.totalWithdrawals);
  const totalWithdrawalsToHand = fromMoney(totals.totalWithdrawalsToHand);
  const totalCashExpenseFromHand = fromMoney(totals.totalCashExpenseFromHand);
  const totalEventExpensesPaidFromBank = fromMoney(totals.totalEventExpensesPaidFromBank);

  const closingBalance = computeBalance({
    openingBalance,
    totalContributions: totalDeposits,
    totalPaidExpenses: totalWithdrawals,
  });
  const closingBalanceInHand = computeBalance({
    openingBalance: openingBalanceInHand,
    totalContributions: totalWithdrawalsToHand,
    totalPaidExpenses: totalCashExpenseFromHand + totalEventExpensesPaidFromBank,
  });

  const bankTransactionRows = await reportsStorage.getBankTransactionsInRange({ from, to });
  const eventExpenseRows = await reportsStorage.getBankSourcedEventExpensesInRange({ from, to });

  return {
    from,
    to,
    openingBalance,
    totalDeposits,
    totalWithdrawals,
    closingBalance,
    openingBalanceInHand,
    totalWithdrawalsToHand,
    totalCashExpenseFromHand,
    totalEventExpensesPaidFromBank,
    closingBalanceInHand,
    bankTransactions: bankTransactionRows,
    eventExpenses: eventExpenseRows,
  };
}

reportsRouter.get(
  "/bank-fund/pdf",
  wrap(async (req, res) => {
    const { from, to } = rangeSchema.parse(req.query);
    const report = await buildBankFundReport(from, to);
    const pdfBuffer = await generateBankFundReportPdf(report);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="csi-wf-bank-fund-report-${from}-to-${to}.pdf"`);
    res.send(pdfBuffer);
  })
);
