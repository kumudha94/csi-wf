// Full logical backup of every table in the public schema to
// backups/<timestamp>/<table>.json plus a manifest.json (row counts, column
// types, FK dependencies). Values are kept as Postgres' raw text output so
// a restore (see restore-db.ts) is lossless -- no Date/timezone or numeric
// re-parsing round trip.
//
// Usage: npx tsx --env-file=.env server/scripts/backup-db.ts
import pg from "pg";
import dns from "node:dns";
import fs from "node:fs";
import path from "node:path";

dns.setDefaultResultOrder("ipv4first");

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL must be set");

const rawText = { getTypeParser: () => (v: string) => v };

async function main() {
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10000,
  });
  await client.connect();

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = path.resolve("backups", stamp);
  fs.mkdirSync(outDir, { recursive: true });

  try {
    // One snapshot for all tables so the backup is internally consistent.
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");

    const { rows: tables } = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       ORDER BY table_name`
    );

    const { rows: fks } = await client.query<{ child: string; parent: string }>(
      `SELECT DISTINCT tc.table_name AS child, ccu.table_name AS parent
       FROM information_schema.table_constraints tc
       JOIN information_schema.constraint_column_usage ccu
         ON tc.constraint_name = ccu.constraint_name AND tc.table_schema = ccu.table_schema
       WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'`
    );

    const manifest: Record<string, unknown> = {
      createdAt: new Date().toISOString(),
      foreignKeys: fks,
      tables: {} as Record<string, unknown>,
    };

    for (const { table_name } of tables) {
      const { rows: columns } = await client.query<{ column_name: string; data_type: string }>(
        `SELECT column_name, data_type FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`,
        [table_name]
      );
      const { rows } = await client.query({
        text: `SELECT * FROM "${table_name}" ORDER BY 1`,
        types: rawText,
      });
      fs.writeFileSync(path.join(outDir, `${table_name}.json`), JSON.stringify(rows, null, 2));
      (manifest.tables as Record<string, unknown>)[table_name] = { rowCount: rows.length, columns };
      console.log(`${table_name.padEnd(28)} ${rows.length} rows`);
    }

    await client.query("COMMIT");
    fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
    console.log(`\nBackup written to ${outDir}`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
