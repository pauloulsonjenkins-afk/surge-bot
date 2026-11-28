/**
 * The Sending page's figures (GET /internal/sending): the settings, every strategy ever seen with its switch, stakes,
 * limits and stop-loss state, the bet feed's preview and the Betfair balance.
 *
 * Worked out on the report worker (reports.ts "sending") since 28 Nov 2026: on the engine's own thread it reads every
 * pick, and that evening it held the thread for 174 s, so DigitalOcean's health check failed and the engine was taken
 * out of service. Whether the Betfair link is set up and whether GoalBrew bets itself are known only to the engine's
 * thread, so they come in as arguments.
 */
import type { EngineDb } from "../storage/engine-db";
import { buildFeed, EXCHANGE_HOLD_MS, getSendingSettings } from "../inplayguru/bet-feed";
import { computeStopLoss } from "../inplayguru/stop-loss";
import { currentStake, getBank } from "../inplayguru/stake";
import { learnedNames } from "../betfair/name-learning";

export function sendingReport(db: EngineDb, exchangeConfigured: boolean, direct: boolean): Record<string, unknown> {
  const settings = getSendingSettings(db);
  const preview = buildFeed(db, { markSent: false, holdForExchangeMs: exchangeConfigured ? EXCHANGE_HOLD_MS : 0, direct });
  // Every strategy seen so far, so each one gets a switch even before it is turned on.
  const stops = computeStopLoss(db);
  // The same limits run on each strategy's simulated bets: "would have stopped" for Sim strategies.
  const simStops = computeStopLoss(db, new Date(), "sim");
  const counts = new Map(db.listStrategiesForAdmin().map((x) => [x.label.toLowerCase(), x]));
  const seen = new Map<
    string,
    {
      label: string;
      market: string | null;
      enabled: boolean;
      stake: number | null;
      stakePct: number | null;
      stakeNow: number | null;
      minOdds: number | null;
      maxLayOdds: number | null;
      alerts: number;
      sent: number;
      stopLoss: ReturnType<typeof computeStopLoss> extends Map<string, infer V> ? V | null : never;
      simStopLoss: ReturnType<typeof computeStopLoss> extends Map<string, infer V> ? V | null : never;
    }
  >();
  // Every strategy ever seen, whatever the Leagues page hides, so a switch can always be turned off.
  for (const st of db.listStrategiesSeen()) {
    const key = st.label.toLowerCase();
    seen.set(key, {
      label: st.label,
      market: st.market,
      enabled: settings.strategies[key] === true,
      stake: settings.stakes[key] ?? null,
      stakePct: settings.stakePct[key] ?? null,
      // What a percentage stake comes to now, in pounds (null for a flat stake, or while the balance is unknown).
      stakeNow: settings.stakePct[key] === undefined ? null : currentStake(db, settings, key),
      minOdds: settings.minOdds[key] ?? null,
      maxLayOdds: settings.maxLayOdds[key] ?? null,
      alerts: counts.get(key)?.alerts ?? 0,
      sent: counts.get(key)?.sent ?? 0,
      stopLoss: stops.get(key) ?? null,
      simStopLoss: simStops.get(key) ?? null,
    });
  }
  return {
    settings,
    strategies: [...seen.values()],
    // The Betfair balance percentage stakes work from (null until it has been read).
    bank: getBank(db),
    preview: { rows: preview.rows, skipped: preview.skipped.slice(-20), blockedReason: preview.blockedReason },
    // Team names learned by themselves (name-learning.ts), newest first, with Undo on Betting -> Limits -> Match names.
    learnedNames: learnedNames(db).slice(0, 20),
  };
}
