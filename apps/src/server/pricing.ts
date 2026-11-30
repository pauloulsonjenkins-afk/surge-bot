/**
 * How one settled pick is priced in pounds. Shared by Win/Loss, the stop loss and the Strategies page, so
 * every figure in the app agrees.
 *
 *   A pick with a matched Betfair bet is priced from that bet: the amount matched, the price matched and Betfair's
 *   profit (less commission on a win), so live figures are real money. A pick that was sent but never placed staked
 *   nothing and isn't priced. Everything below is the estimate, used for simulation picks, bets placed by hand,
 *   picks from before Betfair bets were known, and (with `estimate`) for Reconcile's estimate-vs-actual comparison.
 *
 *   stake  live pick (sent):          the stake it was sent with
 *          sim pick, recorded:         the stake recorded when it arrived (see recordSimBets in bet-feed.ts);
 *                                      a pick the bet feed's rules would have held back is not priced at all
 *          sim pick from before
 *          recording existed:          the strategy's stake today
 *   odds   for a bet placed by hand (logged on Live), the price taken; otherwise the first of: the price printed in the alert (the "Over" price on the alert's Over/Under line for Next
 *          Goal bets, the favourite's live price for Favourite to win); the price the pick's bet actually matched at
 *          on Betfair; the Betfair price of that bet when the alert arrived (read by betfair/exchange.ts, so Sim
 *          picks of strategies whose alerts carry no price, such as Both Teams to Score, are priced too); and last,
 *          the odds set for the strategy on Win/Loss
 *   profit hit: stake x (odds - 1), less commission on the winnings; miss: minus the stake
 */
import { isLayMarket } from "../inplayguru/parse-alert";

export interface PriceableResult {
  market: string | null;
  result: "hit" | "miss";
  targetLine: number | null;
  overLine: number | null;
  overOdds: number | null;
  favouriteOdds: number | null;
  /** For away-win-lay picks: the away side's pre-match win price printed in the alert (the price laid). */
  layOdds?: number | null;
  sent: boolean;
  sentStake: number | null;
  /** What was recorded for a simulation pick when it arrived, or null for one from before recording existed. */
  sim: SimRecord | null;
  /** The price the pick's bet matched at on Betfair, when it has one. */
  betOdds?: number | null;
  /** The price taken on a bet placed by hand (logged on Live): what was actually bet, so it comes first. */
  takenOdds?: number | null;
  /** The Betfair price of the bet the feed would send, read when the alert arrived. */
  exchangeOdds?: number | null;
  /** How the pick was bet (see Placement in engine-db.ts); missing means as `sent` says. */
  placement?: "betfair" | "manual" | "legacy" | "notPlaced" | "sim";
  /** For a Betfair bet: the amount matched and, once settled, Betfair's profit before commission. */
  betStake?: number | null;
  betProfit?: number | null;
}

/** Where a pick's price came from. */
export type OddsSource = "taken" | "alert" | "bet" | "exchange" | "assumed";

/** The simulated bet stored on a pick that wasn't sent. */
export interface SimRecord {
  /** Null when the bet feed's rules would have held it back (then `skipped` says why). */
  stake: number | null;
  minPrice: number | null;
  skipped: string | null;
}

export type PriceOutcome =
  | { kind: "priced"; stake: number; odds: number; profit: number; usedAlertOdds: boolean; oddsSource: OddsSource }
  | { kind: "noStake" }
  | { kind: "noOdds" }
  /** A simulation pick the bet feed would not have placed (below the minimum odds, daily limit, stop loss...). */
  | { kind: "notPlaced"; reason: string };

/** The price printed in the alert, but only when it is for the very line that was bet. */
export function alertOddsOf(r: Pick<PriceableResult, "market" | "targetLine" | "overLine" | "overOdds" | "favouriteOdds" | "layOdds">): number | null {
  // A lay at price A, risking the stake as the liability, pays like a back bet at A / (A - 1): win the stake / (A - 1),
  // lose the stake. So the stake on an away-win-lay strategy is its liability (the most one bet can lose).
  if (r.market === "AWAY_WIN_LAY") {
    const a = r.layOdds ?? null;
    return a !== null && a > 1.01 ? Math.round((a / (a - 1)) * 1000) / 1000 : null;
  }
  // LAY the next goal: priced from the lay price of Over (given as layOdds), turned into its back equivalent.
  if (r.market === "NEXT_GOAL_LAY" || r.market === "HOME_WIN_LAY") {
    const a = r.layOdds ?? null;
    return a !== null && a > 1.01 ? Math.round((a / (a - 1)) * 1000) / 1000 : null;
  }
  if (r.market === "NEXT_GOAL" || r.market === "OVER_1_5" || r.market === "OVER_2_5" || r.market === "TWO_MORE_GOALS") {
    return r.targetLine !== null && r.overLine === r.targetLine && r.overOdds !== null && r.overOdds > 1 ? r.overOdds : null;
  }
  if (r.market === "FAVOURITE_TO_WIN" || r.market === "HOME_TO_WIN") return r.favouriteOdds !== null && r.favouriteOdds > 1 ? r.favouriteOdds : null;
  return null;
}

export function priceResult(
  r: PriceableResult,
  ctx: { strategyStake: number | null; assumedOdds: number | null; commission: number; estimate?: boolean },
): PriceOutcome {
  if (r.placement === "notPlaced") return { kind: "notPlaced", reason: "Sent to bet, but no bet was placed on Betfair." };
  // Real money: what Betfair matched and paid.
  if (!ctx.estimate && r.placement === "betfair" && r.betStake && r.betOdds && r.betOdds > 1 && isLayMarket(r.market)) {
    // A matched LAY: Betfair's stake is the backer's, so the money risked is the liability, stake x (price - 1), and
    // the odds that make the sums work are price / (price - 1).
    const liability = r.betStake * (r.betOdds - 1);
    const raw = r.betProfit ?? (r.result === "hit" ? r.betStake : -liability);
    const profit = raw > 0 ? raw * (1 - ctx.commission) : raw;
    return { kind: "priced", stake: liability, odds: r.betOdds / (r.betOdds - 1), profit, usedAlertOdds: false, oddsSource: "bet" };
  }
  if (!ctx.estimate && r.placement === "betfair" && r.betStake && r.betOdds && r.betOdds > 1) {
    const raw = r.betProfit ?? (r.result === "hit" ? r.betStake * (r.betOdds - 1) : -r.betStake);
    const profit = raw > 0 ? raw * (1 - ctx.commission) : raw;
    return { kind: "priced", stake: r.betStake, odds: r.betOdds, profit, usedAlertOdds: false, oddsSource: "bet" };
  }

  let stake: number | null;
  if (r.sent) stake = r.sentStake ?? ctx.strategyStake;
  else if (r.sim) {
    if (r.sim.skipped !== null || r.sim.stake === null) return { kind: "notPlaced", reason: r.sim.skipped ?? "No stake set" };
    stake = r.sim.stake;
  } else stake = ctx.strategyStake;
  if (stake === null) return { kind: "noStake" };

  const found = pickOdds(r, ctx.assumedOdds);
  if (found === null) return { kind: "noOdds" };
  const { odds, source } = found;

  const profit = r.result === "hit" ? stake * (odds - 1) * (1 - ctx.commission) : -stake;
  return { kind: "priced", stake, odds, profit, usedAlertOdds: source === "alert", oddsSource: source };
}

/**
 * The hit rate a strategy needs at these odds just to break even after commission:
 * 1 / (1 + (odds - 1) x (1 - commission)). At 1.50 odds and no commission that is 66.7%, so a 63.8% hit rate loses.
 * Returned as a percent (0-100), or null without odds.
 */
export function breakevenHitRate(odds: number | null, commission: number): number | null {
  if (odds === null || !(odds > 1)) return null;
  return Math.round((1000 / (1 + (odds - 1) * (1 - commission)))) / 10;
}

/**
 * The range the true hit rate is likely to be in (95% Wilson interval), as percents. With few picks it is wide:
 * 37 hits from 58 is 63.8%, but anything from about 51% to 75% fits.
 */
export function hitRateRange(hits: number, settled: number): { low: number; high: number } | null {
  if (settled <= 0) return null;
  const z = 1.96;
  const p = hits / settled;
  const denom = 1 + (z * z) / settled;
  const centre = (p + (z * z) / (2 * settled)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / settled + (z * z) / (4 * settled * settled))) / denom;
  return { low: Math.round(Math.max(0, centre - half) * 1000) / 10, high: Math.round(Math.min(1, centre + half) * 1000) / 10 };
}

/**
 * How much higher than the lay price read before betting a lay is priced in Sim (owner, 29 Nov 2026: 2%). Real lays were
 * matched about 2.5% above the price recorded at the alert (22 of 26 Comeback Roast bets and 22 of 28 Dominant momentum
 * bets matched higher), so a lay priced at the recorded price made its Sim record look better than real bets can do.
 * Applies to LAY next goal and LAY home win only; a matched price (a Betfair bet, or one taken by hand) is never changed.
 */
export const SIM_LAY_SLIPPAGE = 0.02;

/** A pick's price and where it came from, in the order described at the top of this file; null when there is none. */
export function pickOdds(
  r: Pick<PriceableResult, "market" | "targetLine" | "overLine" | "overOdds" | "favouriteOdds" | "betOdds" | "exchangeOdds" | "takenOdds">,
  assumedOdds: number | null,
): { odds: number; source: OddsSource } | null {
  // LAY the next goal: Betfair's actual lay price comes first (the alert's own price is a back quote), always turned into
  // what it pays per pound risked, L / (L - 1).
  if (r.market === "NEXT_GOAL_LAY" || r.market === "HOME_WIN_LAY") {
    const eq = (a: number) => Math.round((a / (a - 1)) * 1000) / 1000;
    if (r.takenOdds != null && r.takenOdds > 1.01) return { odds: eq(r.takenOdds), source: "taken" };
    // A price read before betting (Betfair's at the alert, or the alert's own) is laid SIM_LAY_SLIPPAGE higher, as real
    // lays are matched; a price actually matched (taken by hand, or a Betfair bet) is used as it is.
    if (r.exchangeOdds != null && r.exchangeOdds > 1.01) return { odds: eq(r.exchangeOdds * (1 + SIM_LAY_SLIPPAGE)), source: "exchange" };
    if (r.betOdds != null && r.betOdds > 1.01) return { odds: eq(r.betOdds), source: "bet" };
    const quoted = alertOddsOf(r);
    // The alert's quote comes as what the lay pays (L / (L - 1)): back to the lay price L, slipped, and again.
    if (quoted !== null && quoted > 1) return { odds: eq((quoted / (quoted - 1)) * (1 + SIM_LAY_SLIPPAGE)), source: "alert" };
    return assumedOdds !== null ? { odds: assumedOdds, source: "assumed" } : null;
  }
  if (r.takenOdds != null && r.takenOdds > 1) return { odds: r.takenOdds, source: "taken" };
  const alert = alertOddsOf(r);
  if (alert !== null) return { odds: alert, source: "alert" };
  if (r.betOdds != null && r.betOdds > 1) return { odds: r.betOdds, source: "bet" };
  if (r.exchangeOdds != null && r.exchangeOdds > 1) return { odds: r.exchangeOdds, source: "exchange" };
  if (assumedOdds !== null) return { odds: assumedOdds, source: "assumed" };
  return null;
}

/** The odds a pick is judged at, whether or not it could be staked (see pickOdds). */
export function oddsFor(
  r: Pick<PriceableResult, "market" | "targetLine" | "overLine" | "overOdds" | "favouriteOdds" | "betOdds" | "exchangeOdds" | "takenOdds">,
  assumedOdds: number | null,
): number | null {
  return pickOdds(r, assumedOdds)?.odds ?? null;
}

/**
 * A Betfair price this much above the alert's own price is taken to be STALE: read from before a goal the alert already
 * counts (the delayed app key shows prices up to a few minutes old, and alerts often fire just after a goal). Seen
 * 13 Oct 2026: 49 of 382 next-goal picks, e.g. Over 3.5 at 1-2 shown at 4.40 when the alert said 1.62; every one of
 * those bet for real went unmatched, so a win can't be booked at the phantom price.
 */
const STALE_PRICE_RATIO = 1.3;

/** True when Betfair's price is far enough above the alert's own to be a pre-goal snapshot rather than the real price. */
export function isStaleExchangePrice(exchange: number | null | undefined, alert: number | null | undefined): boolean {
  return exchange != null && alert != null && alert > 1 && exchange > alert * STALE_PRICE_RATIO;
}
