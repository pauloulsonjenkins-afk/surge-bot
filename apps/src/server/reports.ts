/**
 * The admin's heavy reports, by name (site review A1, 12 Nov 2026).
 *
 * One list, used two ways: the engine's own thread calls a report directly (as it always has), and the report worker
 * (report-worker.ts) calls the same function on its own thread with its own connection to the database. Both get the
 * same answer because it is the same code; nothing here may depend on anything but the database and its arguments,
 * which must be plain values (they cross to the worker as a message).
 */
import type { EngineDb } from "../storage/engine-db";
import { parsePickMode } from "../storage/engine-db";
import { reportTimings } from "./report-timings";
import { todaySnapshot } from "./today";
import { goldenFinds, goldenReport } from "./golden";
import { findLayIdeas } from "./lay-finder";
import { computeWinLoss } from "./winloss";
import { computeStrategyWeeks } from "./strategy-weeks";
import { buildStrategiesReport, layReport } from "./http";
import { computeHitRateContext } from "./winloss";
import { computeByMethod } from "./by-method";
import type { PickMode } from "../storage/engine-db";
import { strategyAdvice } from "./strategy-advice";
import { workOutLeagueForm } from "./league-form";
import { sendingReport } from "./sending-report";
import { BLOCK_FROM, MILESTONES, compactLeagueReturns, computeLeagueReturns } from "./league-returns";

export const REPORTS = {
  // Without the Suggestions: the route adds them from the "advice" report below (today.ts todayAdvice), so they are
  // worked out once, not once here and again for the menus' badge.
  today: (db: EngineDb): Record<string, unknown> => todaySnapshot(db, new Date(), { withAdvice: false }) as unknown as Record<string, unknown>,
  strategies: (db: EngineDb, since: string | null): Record<string, unknown> => buildStrategiesReport(db, since),
  golden: (db: EngineDb): Record<string, unknown> => {
    const { timed, done } = reportTimings("Golden page data");
    const report = timed("golden", () => goldenReport(db));
    return { ...report, timings: done(), at: new Date().toISOString() };
  },
  winloss: (db: EngineDb, mode: string): Record<string, unknown> => {
    const { timed, done } = reportTimings("Profit page data");
    const state = timed("winloss", () => computeWinLoss(db, new Date(), parsePickMode(mode)));
    return { ...state, timings: done(), at: new Date().toISOString() };
  },
  // The strategy suggestions as worked out, before the week's pass and snoozes (strategy-advice.ts adviceFromComputed).
  advice: (db: EngineDb): Record<string, unknown> => ({ advice: strategyAdvice(db), at: new Date().toISOString() }),
  "strategy-weeks": (db: EngineDb): Record<string, unknown> => {
    const { timed, done } = reportTimings("Strategies weekly data");
    const weeks = timed("weeks", () => computeStrategyWeeks(db));
    return { ...weeks, timings: done(), at: new Date().toISOString() };
  },
  // Leagues > Profit: money by league and by strategy within each (league-returns.ts), in the compact form the site
  // writes back out (format 2: about a third of the size, so less to copy from this thread and to send). The blocks are
  // added by the route, fresh, since they change without a result being written.
  "league-returns": (db: EngineDb, since: string | null): Record<string, unknown> => ({
    since,
    milestones: MILESTONES,
    blockFrom: BLOCK_FROM,
    format: 2,
    leagues: compactLeagueReturns(computeLeagueReturns(db, since)),
  }),
  // The Sending page (sending-report.ts): whether the Betfair link is set up and GoalBrew bets itself come from the
  // engine's thread.
  // The Golden finder's hourly search, strict and wide (golden.ts goldenFinds): the engine watches what it finds.
  "golden-find": (db: EngineDb): Record<string, unknown> => goldenFinds(db) as unknown as Record<string, unknown>,
  // Hit-rate figures for a period, strategy and mode (GET /internal/stats), with the odds and return beside them.
  "hit-rate": (db: EngineDb, days: number | null, strategy: string | null, mode: string, since: string | null): Record<string, unknown> => ({
    ...db.hitRateStats(days, strategy, parsePickMode(mode) as PickMode, since),
    context: computeHitRateContext(db, db.statsSettledIds(days, strategy, parsePickMode(mode) as PickMode, since), since),
  }),
  // The LAY page: each LAY group and the lay ideas not already laid.
  lay: (db: EngineDb): Record<string, unknown> => layReport(db),
  // Bets placed by hand against bets GoalBrew placed itself (by-method.ts).
  "by-method": (db: EngineDb): Record<string, unknown> => ({ ...computeByMethod(db), at: new Date().toISOString() }),
  // The lay finder's search (lay-finder.ts findLayIdeas): the engine lays what it finds.
  "lay-find": (db: EngineDb): Record<string, unknown> => ({ list: findLayIdeas(db) }),
  sending: (db: EngineDb, exchangeConfigured: boolean, direct: boolean): Record<string, unknown> => sendingReport(db, exchangeConfigured, direct),
  // The league form and its backtest, for the hourly refresh (league-form.ts refreshLeagueFormOffThread): worked out
  // here, stored by the engine's thread. Not a page's report, so it isn't cached.
  "league-form": (db: EngineDb, nowIso: string): Record<string, unknown> => workOutLeagueForm(db, new Date(nowIso)) as unknown as Record<string, unknown>,
} as const;

export type ReportName = keyof typeof REPORTS;
export const isReportName = (v: unknown): v is ReportName => typeof v === "string" && Object.prototype.hasOwnProperty.call(REPORTS, v);

/** Works a report out on the calling thread. */
export function runReport(db: EngineDb, name: ReportName, args: unknown[]): Record<string, unknown> {
  return (REPORTS[name] as (db: EngineDb, ...a: unknown[]) => Record<string, unknown>)(db, ...args);
}
