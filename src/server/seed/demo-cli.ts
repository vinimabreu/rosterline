import { createPool } from "../db/pool.ts";
import { localDateOf, weekStartOf } from "../rules/time.ts";
import { DEMO_ORG, seedDemo } from "./demo.ts";

// Usage: DATABASE_URL=... ROSTERLINE_DEMO_PASSWORD=... npm run db:seed [-- --week YYYY-MM-DD]
// The password is read from the environment and never printed.
const url = process.env.DATABASE_URL;
const password = process.env.ROSTERLINE_DEMO_PASSWORD;
if (!url || !password || password.length < 12) {
  console.error("set DATABASE_URL and ROSTERLINE_DEMO_PASSWORD (at least 12 characters)");
  process.exit(2);
}
const flag = process.argv.indexOf("--week");
const weekStart = flag > 0 ? (process.argv[flag + 1] ?? "") : weekStartOf(localDateOf(Date.now(), DEMO_ORG.timeZone));
const pool = createPool(url, 2);
try {
  console.log(JSON.stringify(await seedDemo(pool, { weekStart, password }), null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
