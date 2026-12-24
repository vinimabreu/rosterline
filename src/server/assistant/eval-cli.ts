import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createPool } from "../db/pool.ts";
import { KEY_ENV, MODEL_CATALOG, type ModelId, type ProviderName } from "./models.ts";
import { demoWeeks, estimateRound, QuestionsFile, recordRound, ROUND_LIMITS, summarize, type FrozenWeeks } from "./eval.ts";
import { currentFrozen, EVAL_ROOT, replayRound, weeksFile } from "./rescore.ts";

// Usage:
//   npm run assistant:eval -- freeze                      DATABASE_URL + ROSTERLINE_DEMO_PASSWORD, demo seeded for 2026-12-21
//   npm run assistant:eval -- estimate                    offline upper bound on requests and spend
//   npm run assistant:eval -- record --round N --confirm  paid: provider keys from the environment, never printed;
//                                                         run again after a stop to resume the same round
//   npm run assistant:eval -- replay --round N            no network; rebuilds results.json and results.md
//   npm run assistant:eval -- replay --round N --reason "..."  after a frozen input changed: scores the recorded
//                                                         responses again into rescored.json and rescored.md

const ROOT = EVAL_ROOT;
const QUESTIONS = path.join(ROOT, "questions.json");
/** What freeze writes and estimate reads: the week of the next round. */
const NEXT_ROUND = Number.POSITIVE_INFINITY;
const roundDir = (n: number) => path.join(ROOT, `round-${n}`);

const args = process.argv.slice(2);
const command = args[0];
const flag = (name: string) => args.includes(`--${name}`);
const value = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i > 0 ? args[i + 1] : undefined;
};

function load(round: number) {
  const questions = QuestionsFile.parse(JSON.parse(readFileSync(QUESTIONS, "utf8"))).questions;
  const file = weeksFile(round);
  if (!existsSync(file)) throw new Error(`${path.relative(process.cwd(), file)} is missing: run "freeze" first`);
  const weeks = JSON.parse(readFileSync(file, "utf8")) as FrozenWeeks;
  return { questions, weeks };
}

const models = (): ModelId[] => {
  const only = value("models")?.split(",");
  return MODEL_CATALOG.map((m) => m.id).filter((id) => !only || only.includes(id));
};

/** The per-question tracer, when eval-tracing.ts was preloaded (so Sentry is set up before any eval code runs). */
async function tracer() {
  if ((globalThis as Record<symbol, unknown>)[Symbol.for("rosterline.eval-tracing")] !== true) {
    if (process.env.SENTRY_DSN) console.error("SENTRY_DSN is set but nothing is traced: use npm run assistant:eval:traced");
    return undefined;
  }
  return (await import("./eval-tracing.ts")).traceQuestion;
}

async function main() {
  if (command === "freeze") {
    const url = process.env.DATABASE_URL;
    const password = process.env.ROSTERLINE_DEMO_PASSWORD;
    if (!url || !password) throw new Error("set DATABASE_URL and ROSTERLINE_DEMO_PASSWORD");
    const pool = createPool(url, 2);
    try {
      const weeks = await demoWeeks(pool, password);
      mkdirSync(ROOT, { recursive: true });
      const file = weeksFile(NEXT_ROUND);
      writeFileSync(file, `${JSON.stringify(weeks, null, 2)}\n`);
      console.log(`froze ${weeks.weeks.length} locations to ${path.relative(process.cwd(), file)}`);
    } finally {
      await pool.end();
    }
    return;
  }

  const modelIds = models();
  if (command === "estimate") {
    const { questions, weeks } = load(NEXT_ROUND);
    const estimate = estimateRound(questions, weeks, modelIds);
    for (const m of estimate.models) console.log(`${m.model}: at most ${m.requests} requests; about ${m.inputTokens} input + ${m.outputTokens} output tokens, US$${m.usd.toFixed(4)}`);
    console.log(`total: at most ${estimate.requests} requests; about US$${estimate.usd.toFixed(4)} if each step reads one tool result. The round stops at ${ROUND_LIMITS.maxRequests} requests, or before the next request once spend reaches US$${ROUND_LIMITS.maxUsd}.`);
    return;
  }

  const round = Number(value("round"));
  if (!Number.isInteger(round) || round < 1) throw new Error("pass --round N");
  const dir = roundDir(round);
  const { questions, weeks } = load(round);
  const frozen = currentFrozen(round);
  const around = await tracer();

  if (command === "record") {
    if (!flag("confirm")) throw new Error("recording spends money: pass --confirm");
    const providers = new Set(modelIds.map((id) => MODEL_CATALOG.find((m) => m.id === id)?.provider as ProviderName));
    const keys: Partial<Record<ProviderName, string>> = {};
    for (const p of providers) {
      const k = process.env[KEY_ENV[p]];
      if (!k) throw new Error(`${KEY_ENV[p]} is not set`);
      keys[p] = k;
    }
    const { entries, manifest } = await recordRound({ dir, round, questions, weeks, models: modelIds, keys, frozen, log: (line) => console.log(line), ...(around ? { around } : {}) });
    console.log(`recorded round ${round}: ${manifest.spent.requests} requests, US$${manifest.spent.usd.toFixed(4)} by the providers' usage counts${manifest.runs > 1 ? `, over ${manifest.runs} runs` : ""}`);
    if (manifest.unusedFixturesRemoved.length > 0) console.log(`removed ${manifest.unusedFixturesRemoved.length} recorded responses no final answer uses`);
    for (const s of summarize(entries, modelIds)) console.log(`${s.model}: shown ${s.shown}/${s.asked}, withheld ${s.withheld}, errors ${s.errors}, expectation ${s.draftsMeetingExpectation}/${s.asked}`);
    return;
  }

  if (command === "replay") {
    const result = await replayRound({ dir, round, questions, weeks, frozen, reason: value("reason"), ...(around ? { around } : {}) });
    if (result.kind === "rescored") console.log(`re-scored round ${round} into rescored.json and rescored.md (changed: ${result.rescore.history.at(-1)?.changed.map((c) => c.input).join(", ")}); results.json and results.md stay as recorded`);
    if (result.kind === "verified") console.log(`round ${round}: the recorded responses still score as rescored.json says (re-scored ${result.rescore.history.length} time${result.rescore.history.length === 1 ? "" : "s"}); nothing written`);
    for (const s of summarize(result.entries, result.kind === "rewritten" ? [...new Set(result.entries.map((e) => e.model))] : result.rescore.models)) console.log(`${s.model}: shown ${s.shown}/${s.asked}, withheld ${s.withheld}, errors ${s.errors}, expectation ${s.draftsMeetingExpectation}/${s.asked}`);
    return;
  }

  throw new Error('commands: freeze, estimate, record --round N --confirm, replay --round N [--reason "..."]');
}

main().catch((error: unknown) => {
  // Provider errors can carry request details; print only the error's kind and message.
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exitCode = 1;
});
