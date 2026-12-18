// Sends an evaluation round to Sentry Agent Tracing. Loaded with --import before the
// eval CLI, so Sentry is set up before the AI SDK loads:
//
//   SENTRY_DSN=... npm run assistant:eval:traced -- record --round N --confirm
//
// The Sentry SDK traces the AI SDK by itself (agent run, model calls, tool calls, tokens).
// This file adds one trace per question, named after the question and the model, with
// the eval's verdict on it. SENTRY_CAPTURE_FILE=<path> also appends every envelope to
// that file; without SENTRY_DSN, the file is the only place they go.
// Without either variable this file does nothing.
import { appendFileSync } from "node:fs";
import * as Sentry from "@sentry/node";

const dsn = process.env.SENTRY_DSN;
const captureFile = process.env.SENTRY_CAPTURE_FILE;

// The eval CLI's own arguments: "record --round 2" and "replay --round 1" land apart.
const argv = process.argv.slice(2);
const mode = argv.find((a) => a === "record" || a === "replay") ?? "eval";
const roundAt = argv.indexOf("--round");
const round = roundAt >= 0 ? (argv[roundAt + 1] ?? "0") : "0";
const run = `round-${round}-${mode}`;

/** The provider keys the eval reads (KEY_ENV in models.ts, not imported here so nothing loads the AI SDK first). */
const secrets = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"]
  .map((name) => process.env[name])
  .filter((value): value is string => typeof value === "string" && value.length >= 12);

/** A provider error can echo part of a key (OpenAI prints its first and last characters). */
const KEY_SHAPES = /sk-[A-Za-z0-9_*.-]{4,}|AIza[A-Za-z0-9_-]{8,}/g;

/** Integrations that would send this machine's details, local variables or every HTTP request. */
const LEFT_OUT = new Set(["Context", "LocalVariables", "LocalVariablesAsync", "Modules", "Http", "NodeFetch", "Console", "ContextLines"]);

const toText = (body: string | Uint8Array) => (typeof body === "string" ? body : Buffer.from(body).toString("utf8"));

export const TRACING = Symbol.for("rosterline.eval-tracing");

if (dsn || captureFile) {
  Sentry.init({
    dsn: dsn ?? "https://public@capture.invalid/1",
    environment: "eval",
    release: `rosterline-eval@${run}`,
    serverName: "rosterline-eval",
    integrations: (defaults) => defaults.filter((i) => !LEFT_OUT.has(i.name)),
    // Only the per-question traces are kept. The replay that checks each fresh recording
    // runs outside them and would count every answer twice.
    tracesSampler: ({ name, parentSampled }) => parentSampled ?? (name.startsWith("eval ") ? 1 : 0),
    // Spans only. An error event carries a stack and a message, and a provider message can carry part of a key.
    beforeSend: () => null,
    transport: (options) =>
      Sentry.createTransport(options, async (request) => {
        const raw = toText(request.body);
        // The last check before anything leaves: no envelope that holds a whole provider key.
        if (secrets.some((s) => raw.includes(s))) {
          console.error("eval-tracing: an envelope held a provider key and was not sent");
          return { statusCode: 200 };
        }
        const body = raw.replace(KEY_SHAPES, "[key removed]");
        if (captureFile) appendFileSync(captureFile, `${body}\n`);
        if (!dsn) return { statusCode: 200 };
        const response = await Sentry.suppressTracing(() => fetch(options.url, { method: "POST", body, headers: { "content-type": "application/x-sentry-envelope" } }));
        if (!response.ok) console.error(`eval-tracing: Sentry answered ${response.status} to an envelope of ${body.length} bytes`);
        return {
          statusCode: response.status,
          headers: { "x-sentry-rate-limits": response.headers.get("x-sentry-rate-limits"), "retry-after": response.headers.get("retry-after") },
        };
      }),
  });
  (globalThis as Record<symbol, unknown>)[TRACING] = true;
}

interface Scored {
  status: string;
  unsupported: { text: string }[];
  missingRed: string[];
  expectation: { pass: boolean; failed: string[] };
  steps: number;
  usdAtListPrice: number;
}

/**
 * One trace per question: the agent's spans inside, the eval's verdict on the root span.
 * Sent as soon as the answer is scored, so a run that stops halfway keeps what it paid for.
 */
export async function traceQuestion<T extends Scored>(question: { model: string; id: string; location: string }, answer: () => Promise<T>): Promise<T> {
  try {
    return await Sentry.withIsolationScope(() =>
      Sentry.startNewTrace(() => {
        // "|", not "/": Sentry's conversation page answers 404 to an id with an encoded slash.
        Sentry.setConversationId(`${run}|${question.model}|${question.id}`);
        return Sentry.startSpan(
          {
            name: `eval ${question.id} ${question.model}`,
            op: "eval.question",
            attributes: { "eval.run": run, "eval.question": question.id, "eval.model": question.model, "eval.location": question.location },
          },
          async (span) => {
            const entry = await answer();
            const unsupported = entry.unsupported.map((u) => u.text).join(", ");
            const failed = entry.expectation.failed.join("; ");
            span.setAttributes({
              "eval.status": entry.status,
              "eval.missing_red": entry.missingRed.length,
              "eval.expectation_pass": entry.expectation.pass,
              "eval.steps": entry.steps,
              "eval.usd_at_list_price": entry.usdAtListPrice,
              // Left off when empty, so has:eval.unsupported finds only the answers that had some.
              ...(unsupported ? { "eval.unsupported": unsupported } : {}),
              ...(failed ? { "eval.expectation_failed": failed } : {}),
            });
            return entry;
          },
        );
      }),
    );
  } finally {
    await Sentry.flush(15_000);
  }
}
