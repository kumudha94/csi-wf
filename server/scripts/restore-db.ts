// Restores tables from a backup-db.ts snapshot. Each listed table is
// TRUNCATEd and reloaded in one transaction, parents before children, and
// its id sequence is reset past the restored rows. No CASCADE: if a table
// you didn't list references one you did, Postgres refuses and nothing
// changes -- list the dependents too.
//
// Usage: npx tsx --env-file=.env server/scripts/restore-db.ts backups/<stamp> [table ...]
//        (no tables = every table in the backup)
import pg from "pg";
import dns from "node:dns";
import fs from "node:fs";
import path from "node:path";

dns.setDefaultResultOrder("ipv4first");

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL must be set");

const [dir, ...only] = process.argv.slice(2);
if (!dir) throw new Error("Usage: restore-db.ts <backupDir> [table ...]");

type Manifest = {
  foreignKeys: { child: string; parent: string }[];
  tables: Record<string, { rowCount: number }>;
};
const manifest: Manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));

const selected = only.length ? only : Object.keys(manifest.tables);
for (const t of selected) if (!manifest.tables[t]) throw new Error(`Table not in backup: ${t}`);

// Parents first, so FK checks pass while inserting.
function insertOrder(tables: string[]): string[] {
  const ordered: string[] = [];
  const visit = (t: string, seen: Set<string>) => {
    if (ordered.includes(t) || seen.has(t)) return;
    seen.add(t);
    for (const fk of manifest.foreignKeys)
      if (fk.child === t && fk.parent !== t && tables.includes(fk.parent)) visit(fk.parent, seen);
    ordered.push(t);
  };
  for (const t of tables) visit(t, new Set());
  return ordered;
}

async function main() {
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10000,
  });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(`TRUNCATE ${selected.map((t) => `"${t}"`).join(", ")}`);

    for (const table of insertOrder(selected)) {
      const rows: Record<string, string | null>[] = JSON.parse(
        fs.readFileSync(path.join(dir, `${table}.json`), "utf8")
      );
      for (const row of rows) {
        const cols = Object.keys(row);
        await client.query(
          `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(", ")})
           VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`,
          cols.map((c) => row[c])
        );
      }
      const { rows: seq } = await client.query<{ seq: string | null }>(
        `SELECT pg_get_serial_sequence($1, 'id') AS seq`,
        [`"${table}"`]
      );
      if (seq[0]?.seq) {
        await client.query(
          `SELECT setval($1, COALESCE((SELECT MAX(id) FROM "${table}"), 0) + 1, false)`,
          [seq[0].seq]
        );
      }
      console.log(`${table.padEnd(28)} ${rows.length} rows restored`);
    }

    await client.query("COMMIT");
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
