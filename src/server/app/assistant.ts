import type pg from "pg";
import type { LanguageModel } from "ai";
import { z } from "zod";
import { askAssistant, withheldReason } from "../assistant/answer.ts";
import { weekFacts } from "../assistant/facts.ts";
import { FixtureMissingError, SpendLimitError } from "../assistant/model-fetch.ts";
import { assistantConfig, modelFor, QuestionLimiter, type AssistantConfig } from "../assistant/runtime.ts";
import { requireRole, withSession, type RequestContext } from "./context.ts";
import { currentEntitlement, requireFeature } from "./entitlement.ts";
import { AppError } from "./errors.ts";
import { weekView, WeekQuery } from "./schedule.ts";

export const AskInput = WeekQuery.extend({ question: z.string().trim().min(3).max(500) });

export interface PublicAnswer {
  status: "answered" | "withheld";
  answer: string;
  /** Why the drafted answer was not shown; null when it was. */
  note: string | null;
  toolsUsed: string[];
}

/** Managers and owners on a plan with the assistant, for one week they can see. */
export async function loadAssistantWeek(ctx: RequestContext, client: pg.PoolClient, query: z.infer<typeof WeekQuery>) {
  requireRole(ctx, "owner", "manager");
  requireFeature(await currentEntitlement(client), "assistant", "The assistant");
  const view = await weekView(ctx, client, query);
  return { orgId: ctx.orgId, facts: weekFacts(view), knownNames: view.people.map((p) => p.name) };
}

const defaultLimiter = new QuestionLimiter(20, 60 * 60 * 1000);

export interface AskDeps {
  config?: AssistantConfig | null;
  /** Tests pass a scripted model; otherwise one is built from the config. */
  model?: LanguageModel;
  limiter?: QuestionLimiter;
}

/**
 * One question. The week is read in its own short transaction, which is closed before
 * the model is called; the model only ever sees that copy, through the read-only tools.
 */
export async function ask(pool: pg.Pool, token: string | null, input: z.infer<typeof AskInput>, deps: AskDeps = {}): Promise<PublicAnswer> {
  const week = await withSession(pool, token, (ctx, client) => loadAssistantWeek(ctx, client, input));
  const config = deps.config === undefined ? assistantConfig() : deps.config;
  if (!deps.model && !config) throw new AppError("not_configured", "the assistant is not configured on this server");
  if (!(deps.limiter ?? defaultLimiter).take(week.orgId)) throw new AppError("rate_limited", "too many questions this hour; try again later");
  const model = deps.model ?? modelFor(config as AssistantConfig);
  let result;
  try {
    result = await askAssistant({ model, facts: week.facts, question: input.question, knownNames: week.knownNames });
  } catch (error) {
    // The provider's error can echo the request; log its kind only.
    const kind = error instanceof FixtureMissingError ? "no recorded answer" : error instanceof SpendLimitError ? "spend limit" : (error as Error).name;
    console.error("assistant call failed:", kind);
    if (error instanceof FixtureMissingError) {
      throw new AppError("upstream_failed", "this server only replays recorded answers, and none was recorded for this question on this schedule");
    }
    throw new AppError("upstream_failed", "the assistant could not answer right now; the schedule itself is unaffected");
  }
  if (result.status === "withheld") {
    // Which model and how it ended, so a stop reason nobody expected shows up here first.
    // Never the question or the draft: both can name people.
    const { finishReason, rawFinishReason, check } = result;
    console.warn("assistant draft withheld:", JSON.stringify({ model: typeof model === "string" ? model : model.modelId, finishReason, rawFinishReason, passedCheck: check.grounded }));
  }
  return {
    status: result.status,
    answer: result.answer,
    note: result.status === "withheld" ? withheldReason(result.check) : null,
    toolsUsed: result.toolsUsed,
  };
}
