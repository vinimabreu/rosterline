import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createPool } from "../db/pool.ts";
import { directoryStore, SpendLimit } from "./model-fetch.ts";
import { KEY_ENV, MODEL_CATALOG, type ModelId, type ProviderName } from "./models.ts";
import { demoWeeks, entryKey, estimateRound, EVAL_WEEK, frozenInputs, QuestionsFile, recordRound, ROUND_LIMITS, runRound, summarize, writeResults, type FrozenWeeks, type RoundEntry, type RoundManifest } from "./eval.ts";

// Usage:
//   npm run assistant:eval -- freeze                      DATABASE_URL + ROSTERLINE_DEMO_PASSWORD, demo seeded for 2026-12-21
//   npm run assistant:eval -- estimate                    offline upper bound on requests and spend
//   npm run assistant:eval -- record --round N --confirm  paid: provider keys from the environment, never printed;
//                                                         run again after a stop to resume the same round
//   npm run assistant:eval -- replay --round N            no network; rebuilds results.json and results.md

const ROOT = path.resolve(import.meta.dirname, "../../../eval/assistant");
const QUESTIONS = path.join(ROOT, "questions.json");
const WEEKS = path.join(ROOT, `week-${EVAL_WEEK}.json`);
const SOURCES = Object.fromEntries(["answer", "checker", "facts", "tools", "models", "eval"].map((n) => [n, path.resolve(import.meta.dirname, `${n}.ts`)]));
const roundDir = (n: number) => path.join(ROOT, `round-${n}`);

const args = process.argv.slice(2);
const command = args[0];
const flag = (name: string) => args.includes(`--${name}`);
const value = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i > 0 ? args[i + 1] : undefined;
};

function load() {
  const questions = QuestionsFile.parse(JSON.parse(readFileSync(QUESTIONS, "utf8"))).questions;
  if (!existsSync(WEEKS)) throw new Error(`${path.relative(process.cwd(), WEEKS)} is missing: run "freeze" first`);
  const weeks = JSON.parse(readFileSync(WEEKS, "utf8")) as FrozenWeeks;
  return { questions, weeks };
}

const models = (): ModelId[] => {
  const only = value("models")?.split(",");
  return MODEL_CATALOG.map((m) => m.id).filter((id) => !only || only.includes(id));
};

async function main() {
  if (command === "freeze") {
    const url = process.env.DATABASE_URL;
    const password = process.env.ROSTERLINE_DEMO_PASSWORD;
    if (!url || !password) throw new Error("set DATABASE_URL and ROSTERLINE_DEMO_PASSWORD");
    const pool = createPool(url, 2);
    try {
      const weeks = await demoWeeks(pool, password);
      mkdirSync(ROOT, { recursive: true });
      writeFileSync(WEEKS, `${JSON.stringify(weeks, null, 2)}\n`);
      console.log(`froze ${weeks.weeks.length} locations to ${path.relative(process.cwd(), WEEKS)}`);
    } finally {
      await pool.end();
    }
    return;
  }

  const { questions, weeks } = load();
  const modelIds = models();
  const estimate = estimateRound(questions, weeks, modelIds);
  if (command === "estimate") {
    for (const m of estimate.models) console.log(`${m.model}: at most ${m.requests} requests; about ${m.inputTokens} input + ${m.outputTokens} output tokens, US$${m.usd.toFixed(4)}`);
    console.log(`total: at most ${estimate.requests} requests; about US$${estimate.usd.toFixed(4)} if each step reads one tool result. The round stops at ${ROUND_LIMITS.maxRequests} requests, or before the next request once spend reaches US$${ROUND_LIMITS.maxUsd}.`);
    return;
  }

  const round = Number(value("round"));
  if (!Number.isInteger(round) || round < 1) throw new Error("pass --round N");
  const dir = roundDir(round);
  const frozen = frozenInputs({ questions: QUESTIONS, weeks: WEEKS }, SOURCES);

  if (command === "record") {
    if (!flag("confirm")) throw new Error("recording spends money: pass --confirm");
    const providers = new Set(modelIds.map((id) => MODEL_CATALOG.find((m) => m.id === id)?.provider as ProviderName));
    const keys: Partial<Record<ProviderName, string>> = {};
    for (const p of providers) {
      const k = process.env[KEY_ENV[p]];
      if (!k) throw new Error(`${KEY_ENV[p]} is not set`);
      keys[p] = k;
    }
    const { entries, manifest } = await recordRound({ dir, round, questions, weeks, models: modelIds, keys, frozen, log: (line) => console.log(line) });
    console.log(`recorded round ${round}: ${manifest.spent.requests} requests, US$${manifest.spent.usd.toFixed(4)} by the providers' usage counts${manifest.runs > 1 ? `, over ${manifest.runs} runs` : ""}`);
    if (manifest.unusedFixturesRemoved.length > 0) console.log(`removed ${manifest.unusedFixturesRemoved.length} recorded responses no final answer uses`);
    for (const s of summarize(entries, modelIds)) console.log(`${s.model}: shown ${s.shown}/${s.asked}, withheld ${s.withheld}, errors ${s.errors}, expectation ${s.draftsMeetingExpectation}/${s.asked}`);
    return;
  }

  if (command === "replay") {
    const recorded = JSON.parse(readFileSync(path.join(dir, "results.json"), "utf8")) as { models: ModelId[]; entries: RoundEntry[] };
    const errors = new Map(recorded.entries.filter((e) => e.status === "error").map((e) => [entryKey(e.model, e.question), e]));
    const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as RoundManifest;
    const changed = Object.keys(manifest.frozen).filter((k) => manifest.frozen[k] !== frozen[k]);
    if (changed.length > 0) console.log(`note: changed since round ${round} was recorded: ${changed.join(", ")}`);
    const entries = await runRound({ mode: "replay", questions, weeks, models: recorded.models, store: directoryStore(path.join(dir, "fixtures")), limit: new SpendLimit({ maxRequests: 10_000, maxUsd: 1 }), recordedErrors: errors });
    writeResults(dir, { round, models: recorded.models, runs: manifest.runs ?? 1, frozen: manifest.frozen, changedBetweenRuns: manifest.changedBetweenRuns ?? [] }, entries, questions);
    for (const s of summarize(entries, recorded.models)) console.log(`${s.model}: shown ${s.shown}/${s.asked}, withheld ${s.withheld}, errors ${s.errors}, expectation ${s.draftsMeetingExpectation}/${s.asked}`);
    return;
  }

  throw new Error("commands: freeze, estimate, record --round N --confirm, replay --round N");
}

main().catch((error: unknown) => {
  // Provider errors can carry request details; print only the error's kind and message.
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exitCode = 1;
});
