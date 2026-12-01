import type { AdminStrategy, GoldenSlice, StrategyReturn } from "@/server/engine-client";

/**
 * The Strategies overview needs a few numbers per strategy, but the full strategies and Golden reports run to about
 * 1.4 MB (every strategy's form, segments and before/after splits; every Golden slice). These trims are applied on the
 * server, so the overview downloads, parses and keeps a few KB instead.
 */
export type Money = Pick<StrategyReturn, "counted" | "profit" | "staked">;

export interface StrategySummary {
  label: string;
  market: string | null;
  mode: "live" | "sim";
  mergedInto: string | null;
  sendingOn: boolean;
  lastAlertAt: string;
  returns: { live: Money; sim: Money; all?: Money } | null;
}

/** A Golden slice betting real money on its own. `own` is its own real bets (or the slice's Live record before it had any). */
export interface LiveSlice {
  id: string;
  label: string;
  strategy: string;
  strategyKey: string;
  own: Money;
}

const money = (r: StrategyReturn): Money => ({ counted: r.counted, profit: r.profit, staked: r.staked });

export function summariseStrategy(s: AdminStrategy): StrategySummary {
  const r = s.returns;
  return {
    label: s.label,
    market: s.market,
    mode: s.mode,
    mergedInto: s.mergedInto,
    sendingOn: s.sendingOn,
    lastAlertAt: s.lastAlertAt,
    returns: r ? { live: money(r.live), sim: money(r.sim), ...(r.all ? { all: money(r.all) } : {}) } : null,
  };
}

/** A day's figures as Home's "By strategy today" shows them. */
export type DayMoney = Pick<StrategyReturn, "settled" | "counted" | "hits" | "pricedHits" | "staked" | "profit" | "roi">;

/**
 * Home's "By strategy today" card: each strategy's day so far and its longer Sim record, a few KB. It used to load the
 * full strategies report (1.1 MB on 1 Dec 2026) on every Home visit for a card that opens folded.
 */
export interface StrategyToday {
  label: string;
  sendingOn: boolean;
  today: { live: DayMoney; sim: DayMoney } | null;
  sim: { counted: number; roi: number | null } | null;
}

const dayMoney = (r: StrategyReturn): DayMoney => ({
  settled: r.settled,
  counted: r.counted,
  hits: r.hits,
  pricedHits: r.pricedHits,
  staked: r.staked,
  profit: r.profit,
  roi: r.roi,
});

export function strategyToday(s: AdminStrategy): StrategyToday {
  return {
    label: s.label,
    sendingOn: s.sendingOn,
    today: s.today ? { live: dayMoney(s.today.live), sim: dayMoney(s.today.sim) } : null,
    sim: s.returns ? { counted: s.returns.sim.counted, roi: s.returns.sim.roi } : null,
  };
}

/**
 * What Live's Golden lines and the strategy cards need of each watched slice: its stage and how many picks it has. The
 * full Golden report is about 1 MB (every slice's splits); this is a few KB.
 */
export interface SliceStatus {
  strategyKey: string;
  id: string;
  status: GoldenSlice["status"];
  counted: number;
}

export interface GoldenStatus {
  slices: SliceStatus[];
  candidateFrom?: number;
  trialFrom?: number;
}

export function goldenStatus(report: { slices: GoldenSlice[]; candidateFrom?: number; trialFrom?: number }): GoldenStatus {
  return {
    slices: report.slices.map((s) => ({ strategyKey: s.strategyKey, id: s.id, status: s.status, counted: s.slice.all.counted })),
    candidateFrom: report.candidateFrom,
    trialFrom: report.trialFrom,
  };
}

export function liveSlices(slices: GoldenSlice[]): LiveSlice[] {
  return slices
    .filter((s) => s.bet?.live)
    .map((s) => ({
      id: s.id,
      label: s.label,
      strategy: s.strategy,
      strategyKey: s.strategyKey,
      own: s.ownLive ? { counted: s.ownLive.n, profit: s.ownLive.profit, staked: s.ownLive.staked } : money(s.slice.live),
    }));
}
