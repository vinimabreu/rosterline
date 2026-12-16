import path from "node:path";
import pg from "pg";
import { loadMigrations, migrate } from "./migrate.ts";

const url = process.env.DATABASE_OWNER_URL;
if (!url) {
  console.error("DATABASE_OWNER_URL is not set (connect as rosterline_owner, see db/bootstrap.sql)");
  process.exit(2);
}
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const result = await migrate(client, await loadMigrations(path.resolve(import.meta.dirname, "../../../db/migrations")));
  console.log(`applied: ${result.applied.join(", ") || "none"}; already applied: ${result.skipped.length}`);
} finally {
  await client.end();
}
