import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

// Smoke test of the running compose demo, over HTTP. Not part of npm test.
//   docker compose up --build -d
//   node test/smoke/demo.ts [http://localhost:3000] [pier-9.pdf]
// Every recorded question for the demo model is asked through the app and must come
// back exactly as the committed scores say; then the Pier 9 week is exported.

const base = process.argv[2] ?? "http://localhost:3000";
const pdfOut = process.argv[3] ?? "pier-9.pdf";
const password = process.env.ROSTERLINE_DEMO_PASSWORD ?? "harbor-street-demo";
const MODEL = "anthropic:claude-haiku-5-5";
const WEEK = "2026-12-21";
const round = path.resolve(import.meta.dirname, "../../eval/assistant/round-1");

interface Entry { model: string; question: string; location: string; status: string; shown: string | null }
interface Question { id: string; location: string; question: string }

for (let attempt = 1; ; attempt++) {
  const ok = await fetch(`${base}/api/health`).then((r) => r.ok, () => false);
  if (ok) break;
  if (attempt >= 60) throw new Error(`${base} did not answer /api/health`);
  await sleep(1_000);
}

const headers = (cookie?: string) => ({ "content-type": "application/json", origin: new URL(base).origin, ...(cookie ? { cookie } : {}) });
const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: headers(), body: JSON.stringify({ email: "manager@harbor-street.example", password }) });
assert.equal(login.status, 200, "manager sign-in");
const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

const me = (await (await fetch(`${base}/api/me`, { headers: headers(cookie) })).json()) as { role: string; locations: Array<{ id: string; name: string }> };
assert.equal(me.role, "manager");
const locationId = (name: string) => me.locations.find((l) => l.name === name)?.id ?? assert.fail(`no location ${name}`);

const scored = JSON.parse(readFileSync(path.join(round, existsSync(path.join(round, "rescored.json")) ? "rescored.json" : "results.json"), "utf8")) as { entries: Entry[] };
const questions = (JSON.parse(readFileSync(path.join(round, "results.json"), "utf8")) as { questions: Question[] }).questions;
let asked = 0;
for (const e of scored.entries.filter((x) => x.model === MODEL && x.status !== "error")) {
  const q = questions.find((x) => x.id === e.question) ?? assert.fail(`no question ${e.question}`);
  const r = await fetch(`${base}/api/assistant`, { method: "POST", headers: headers(cookie), body: JSON.stringify({ locationId: locationId(q.location), weekStart: WEEK, question: q.question }) });
  assert.equal(r.status, 200, e.question);
  const answer = (await r.json()) as { status: string; answer: string };
  assert.deepEqual([answer.status, answer.answer], [e.status, e.shown], e.question);
  asked += 1;
}
assert.equal(asked, 12, "every recorded question for the demo model");

const unrecorded = await fetch(`${base}/api/assistant`, { method: "POST", headers: headers(cookie), body: JSON.stringify({ locationId: locationId("Pier 9"), weekStart: WEEK, question: "What is the weather tomorrow?" }) });
assert.equal(unrecorded.status, 502, "a question nobody recorded is not sent anywhere");
assert.match(((await unrecorded.json()) as { message: string }).message, /only replays recorded answers/);

const pdf = await fetch(`${base}/api/export/pdf?${new URLSearchParams({ locationId: locationId("Pier 9"), weekStart: WEEK })}`, { headers: headers(cookie) });
assert.equal(pdf.status, 200);
assert.equal(pdf.headers.get("content-type"), "application/pdf");
const bytes = Buffer.from(await pdf.arrayBuffer());
assert.equal(bytes.subarray(0, 5).toString("latin1"), "%PDF-");
writeFileSync(pdfOut, bytes);

const csv = await fetch(`${base}/api/export/csv?${new URLSearchParams({ locationId: locationId("Old Mill"), weekStart: WEEK })}`, { headers: headers(cookie) });
assert.equal(csv.status, 200);
const text = await csv.text();
assert.equal(text.split("\r\n").filter(Boolean).length, 48, "header and 47 Old Mill shifts");

console.log(`demo ok: ${asked} recorded answers match, unrecorded question refused, ${bytes.length}-byte PDF written to ${pdfOut}, CSV with 47 shifts`);
