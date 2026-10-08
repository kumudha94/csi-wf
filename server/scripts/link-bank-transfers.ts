// One-time migration for the Cash Fund "to/from bank" toggle:
//   1. adds the linked-transfer columns (additive, IF NOT EXISTS)
//   2. links existing Cash Fund rows that were bank movements typed by hand
//      -- expenses "Deposit to bank..." and income "Withdrawal from bank..."
//      -- by creating their Bank Fund twin, exactly as the toggle would.
// Dry run by default; pass --apply to commit. Safe to re-run: already-linked
// rows are skipped.
//
// Usage: npx tsx --env-file=.env server/scripts/link-bank-transfers.ts [--apply]
import pg from "pg";
import dns from "node:dns";

dns.setDefaultResultOrder("ipv4first");

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL must be set");
const apply = process.argv.includes("--apply");

async function main() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000 });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(`ALTER TABLE bank_transactions ADD COLUMN IF NOT EXISTS linked_from_cash boolean NOT NULL DEFAULT false`);
    for (const table of ["cash_fund_income", "cash_fund_expenses"]) {
      await client.query(
        `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS bank_transaction_id integer
         REFERENCES bank_transactions(id) ON DELETE SET NULL`
      );
    }

    const { rows: deposits } = await client.query(
      `SELECT id, description, amount, date, receipt_photo_url FROM cash_fund_expenses
       WHERE bank_transaction_id IS NULL AND description ILIKE 'deposit to bank%' ORDER BY date, id`
    );
    const { rows: withdrawals } = await client.query(
      `SELECT id, note, amount, date FROM cash_fund_income
       WHERE bank_transaction_id IS NULL AND note ILIKE 'withdrawal from bank%' ORDER BY date, id`
    );

    for (const d of deposits) {
      const { rows } = await client.query(
        `INSERT INTO bank_transactions (type, description, amount, date, receipt_photo_url, linked_from_cash)
         VALUES ('deposit', $1, $2, $3, $4, true) RETURNING id`,
        [d.description, d.amount, d.date, d.receipt_photo_url]
      );
      await client.query(`UPDATE cash_fund_expenses SET bank_transaction_id = $1 WHERE id = $2`, [rows[0].id, d.id]);
      console.log(`deposit     ${d.date}  ${String(d.amount).padStart(10)}  ${d.description}`);
    }
    for (const w of withdrawals) {
      const { rows } = await client.query(
        `INSERT INTO bank_transactions (type, description, amount, date, linked_from_cash)
         VALUES ('withdrawal', $1, $2, $3, true) RETURNING id`,
        [w.note, w.amount, w.date]
      );
      await client.query(
        `UPDATE cash_fund_income SET bank_transaction_id = $1, type = 'bank', donor_name = NULL WHERE id = $2`,
        [rows[0].id, w.id]
      );
      console.log(`withdrawal  ${w.date}  ${String(w.amount).padStart(10)}  ${w.note}`);
    }

    const { rows: [bank] } = await client.query(
      `SELECT s.opening_balance
         + coalesce((SELECT sum(amount) FROM bank_transactions WHERE type = 'deposit'), 0)
         - coalesce((SELECT sum(amount) FROM bank_transactions WHERE type = 'withdrawal'), 0) AS balance
       FROM settings s LIMIT 1`
    );
    console.log(`\n${deposits.length} deposits, ${withdrawals.length} withdrawals linked. Bank balance after: ${bank.balance}`);

    await client.query(apply ? "COMMIT" : "ROLLBACK");
    console.log(apply ? "Committed." : "Dry run -- rolled back. Re-run with --apply to commit.");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
