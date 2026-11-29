/**
 * The Golden page: every watched slice of a strategy (segments.ts) with its record since it started, its stage, and
 * the Golden finder's suggestions for new ones.
 *
 * STAGE, from the slice's priced picks since its start (Live and Sim together):
 *   quiet            fewer than CANDIDATE_FROM (50) so far — a finder-found slice is watched silently, no notification
 *   candidate        CANDIDATE_FROM+, in profit (one notification)
 *   trial            TRIAL_FROM+ (150), in profit in BOTH halves of the record: a small Live trial is suggested
 *                    (1% stake, with a stop loss — never switched automatically; real money stays the admin's call)
 *   full             FULL_FROM+ (300), AND its own Live trial bets are in profit: full stake suggested
 *   not holding up   it reached candidate or further, but its last 30 priced picks lost more than 5% per £1
 * The strict loss rule applies at every stage from candidate on: lost at once on a bad last 30, and only regained
 * after 30 more picks back in profit. A notification goes out once per stage first reached, and once when it's lost.
 *
 * THE FINDER looks through each strategy with 150+ priced settled picks for a slice that did clearly better than the
 * rest: one or two FEATURES (from different groups) that held 40+ picks, made +4% or more per £1, and beat the rest by
 * 5+ points in BOTH halves of the record (older and newer), and still hold ROBUST.minRoi once the country that made the
 * most profit is taken away (leagueRobustness). With ~200 slices tried per strategy, some will look good by luck, which
 * is why a suggestion is only ever watched (from the day it's added, quietly), never bet by the finder itself.
 *
 * PLACES (owner, 29 Nov 2026: "identify opportunity by leagues AND time within that league"): each country and league
 * where a strategy has MIN_IN+ priced picks is tried as a slice on its own and with each match-minute band and UK time
 * window (segments.ts PLACES). The same tests apply, but the "not one country's doing" check can't: a country slice must
 * instead still pay once its most profitable LEAGUE is taken away, and a one-league slice, which can't be split further,
 * must have its whole likely range above break-even. Each strategy's best place slice gets a slot of its own, so they
 * aren't crowded out. (On 29 Nov 2026 no strategy yet had 40 priced picks in any one league, so league slices start
 * appearing as picks build up; 32 strategy-and-country pairs had.)
 * Worked out at most every 6 hours, and checked around the clock (main.ts).
 */
import { withChangeSource } from "../inplayguru/change-log";
import type { EngineDb } from "../storage/engine-db";
import { getSendingSettings, saveSendingSettings, strategyLabel } from "../inplayguru/bet-feed";
import { displayName } from "../inplayguru/strategy-names";
import { computeStrategyReturns, pricingInputs } from "./winloss";
import { isLivePlacement, leagueIdentity } from "../storage/engine-db";
import { countryRule, FEATURES, finderFeatures, isPlaceRule, isRuleItem, leagueRule, ruleLabel, ruleTest, SEGMENTS, segmentsOf, setCustomSegments, type CustomSegment, type Feature, type PlaceRule, type RuleItem } from "./segments";
import type { StrategyReturn } from "./winloss";
import { sendPush } from "./push";
import { log } from "./log";
import { getGoldenNotify } from "./golden-notify";
import { reportWorkerReady, workerReport } from "./report-client";

const CUSTOM_KEY = "custom_segments";
const FOUND_KEY = "golden_suggestions";
const TOLD_KEY = "golden_suggestions_told";
const SIX_HOURS = 6 * 3_600_000;

/** Below this many priced picks a slice is watched quietly (finder-found ones only — no notification yet). */
export const CANDIDATE_FROM = 50;
/** A small Live trial (1% stake, with a stop loss) is suggested from here, if it's in profit in both halves. */
export const TRIAL_FROM = 150;
/** Full stake is suggested from here, once its own Live trial bets are in profit too. */
export const FULL_FROM = 300;
/** Keeping a stage: the last `recent` priced picks may not lose more than `worstRoi`; once lost, `regainFrom` picks
 * after the loss back above `regainRoi` win it back. */
const KEEP = { recent: 30, worstRoi: -0.05, regainFrom: 30, regainRoi: 0 };
const BADGES_KEY = "golden_badges";
const STAGE_RANK = { candidate: 1, trial: 2, full: 3 } as const;
type ToldStage = keyof typeof STAGE_RANK;

interface Badge {
  /** The highest stage ever notified for (never goes down, even while the stage is currently lost). */
  stage: ToldStage | null;
  /** When it last fell to "not holding up"; cleared once it's back to a real stage. */
  lostAt?: string;
}
function badges(db: EngineDb): Record<string, Badge> {
  try {
    return JSON.parse(db.getSetting(BADGES_KEY) ?? "{}") as Record<string, Badge>;
  } catch {
    return {};
  }
}

interface Tally {
  n: number;
  won: number;
  roi: number | null;
}
function tally(list: Array<{ stake: number; profit: number; won: boolean }>): Tally {
  const staked = list.reduce((a, p) => a + p.stake, 0);
  return { n: list.length, won: list.filter((p) => p.won).length, roi: staked > 0 ? list.reduce((a, p) => a + p.profit, 0) / staked : null };
}
const MIN_PICKS = 150;
const MIN_IN = 40;

export function loadCustomSegments(db: EngineDb): CustomSegment[] {
  let list: CustomSegment[] = [];
  try {
    list = JSON.parse(db.getSetting(CUSTOM_KEY) ?? "[]") as CustomSegment[];
  } catch {
    list = [];
  }
  // Its own betting (segmentBets) is always keyed lower-case; an id saved with mixed case (older slices) would never
  // be found there, so normalize it once here rather than leaving that mismatch to every lookup site.
  if (list.some((c) => c.id !== c.id.toLowerCase())) {
    list = list.map((c) => ({ ...c, id: c.id.toLowerCase() }));
    db.setSetting(CUSTOM_KEY, JSON.stringify(list));
  }
  setCustomSegments(list);
  return list;
}

function saveCustom(db: EngineDb, list: CustomSegment[]): void {
  db.setSetting(CUSTOM_KEY, JSON.stringify(list));
  setCustomSegments(list);
}

const ruleId = (rule: RuleItem[]) => [...rule].sort().join("+").toLowerCase();

/** Starts watching a suggested slice from now. `auto` marks one the finder added itself (watched quietly). */
export function watchSegment(db: EngineDb, strategyKey: string, rule: RuleItem[], now = new Date(), auto = false): CustomSegment {
  const c = newSegment(strategyKey, rule, now, auto, []);
  saveCustom(db, [...loadCustomSegments(db), c]);
  log.info(`Golden: now watching ${ruleLabel(rule)} for ${displayName(db, c.strategyKey)}${auto ? " (found by the finder, watched quietly)" : ""}.`);
  return c;
}

/** A slice to watch, checked (a rule the finder makes, not watched already, nor in `adding`); not saved yet. */
function newSegment(strategyKey: string, rule: RuleItem[], now: Date, auto: boolean, adding: CustomSegment[]): CustomSegment {
  // The finder makes one or two parts; a slice set up by hand may add a third (e.g. leaving out some countries). One place at most.
  if (!Array.isArray(rule) || rule.length === 0 || rule.length > 3 || !rule.every(isRuleItem) || rule.filter((r) => isPlaceRule(r)).length > 1)
    throw new Error("That isn't a rule the finder makes.");
  const key = strategyKey.toLowerCase();
  const id = `f-${ruleId(rule)}`;
  const same = (s: { id: string; rule?: RuleItem[] }) => s.id === id || (!!s.rule && ruleId(s.rule) === ruleId(rule));
  if (segmentsOf(key).some(same) || adding.some((c) => c.strategyKey === key && same(c))) throw new Error("That one is already being watched.");
  return { strategyKey: key, id, rule, since: now.toISOString(), ...(auto ? { auto: true } : {}) };
}

/** Stops watching a slice added from the finder (built-in ones stay). Its own betting setting is removed with it. */
export function unwatchSegment(db: EngineDb, strategyKey: string, id: string): void {
  const key = strategyKey.toLowerCase();
  const list = loadCustomSegments(db);
  const next = list.filter((c) => !(c.strategyKey === key && c.id === id));
  if (next.length === list.length) throw new Error("Only slices added from the finder can be stopped.");
  saveCustom(db, next);
}

interface Row {
  at: string;
  hit: boolean;
  stake: number;
  profit: number;
  facts: NonNullable<ReturnType<EngineDb["listResultsForWinLoss"]>[number]["facts"]>;
  /** The pick's league as a rule part, and its name for showing (null when the alert gave none). */
  league?: { rule: PlaceRule; name: string } | null;
}

function stats(rows: Row[]): { n: number; hits: number; roi: number | null; low: number | null } {
  const n = rows.length;
  if (n === 0) return { n: 0, hits: 0, roi: null, low: null };
  const staked = rows.reduce((t, r) => t + r.stake, 0);
  const profit = rows.reduce((t, r) => t + r.profit, 0);
  const rs = rows.map((r) => r.profit / r.stake);
  const mean = rs.reduce((t, x) => t + x, 0) / n;
  const sd = Math.sqrt(rs.reduce((t, x) => t + (x - mean) ** 2, 0) / Math.max(1, n - 1));
  const roi = staked > 0 ? profit / staked : null;
  return { n, hits: rows.filter((r) => r.hit).length, roi, low: roi === null ? null : roi - (1.96 * sd) / Math.sqrt(n) };
}

/** A slice's running totals, for the finder's one-pass search. */
interface RunningTally {
  n: number;
  hits: number;
  staked: number;
  profit: number;
  sumR: number;
  sumR2: number;
}
const tallyNew = (): RunningTally => ({ n: 0, hits: 0, staked: 0, profit: 0, sumR: 0, sumR2: 0 });
function tallyAdd(t: RunningTally, r: Row): void {
  t.n++;
  if (r.hit) t.hits++;
  t.staked += r.stake;
  t.profit += r.profit;
  const x = r.profit / r.stake;
  t.sumR += x;
  t.sumR2 += x * x;
}
const tallyJoin = (a: RunningTally, b: RunningTally): RunningTally => ({
  n: a.n + b.n,
  hits: a.hits + b.hits,
  staked: a.staked + b.staked,
  profit: a.profit + b.profit,
  sumR: a.sumR + b.sumR,
  sumR2: a.sumR2 + b.sumR2,
});
/** The same figures as stats() gives for the same picks, from their totals. */
function tallyStats(t: RunningTally): { n: number; hits: number; roi: number | null; low: number | null } {
  if (t.n === 0) return { n: 0, hits: 0, roi: null, low: null };
  const roi = t.staked > 0 ? t.profit / t.staked : null;
  const mean = t.sumR / t.n;
  const sd = Math.sqrt(Math.max(0, t.sumR2 - t.n * mean * mean) / Math.max(1, t.n - 1));
  return { n: t.n, hits: t.hits, roi, low: roi === null ? null : roi - (1.96 * sd) / Math.sqrt(t.n) };
}

/**
 * A slice's return pulled towards its strategy's, by how few picks it has: weight n / (n + SHRINK_PICKS) on its own
 * figure. A slice is the best-looking part of a strategy out of ~200 tried, so its raw return flatters it; 40 picks at
 * +30% in a strategy at -2% is worth about +3%, and 400 picks at +30% about +19% (site review S2, 11 Nov 2026).
 */
export const SHRINK_PICKS = 200;
export function shrunkRoi(sliceRoi: number, slicePicks: number, parentRoi: number): number {
  const w = slicePicks / (slicePicks + SHRINK_PICKS);
  return Math.round((w * sliceRoi + (1 - w) * parentRoi) * 1000) / 1000;
}

/** The countries (or, for a country slice, the leagues) in a slice's picks: how much of its profit one supplies, and what is left without it. */
export interface LeagueRobustness {
  /** The country (or league) that made the most profit, its picks and return; null when no pick has a profit. */
  top: { country: string; n: number; roi: number } | null;
  /** Everything outside it: picks and return per £1 (null with none). */
  without: { n: number; roi: number | null };
  ok: boolean;
  /** What was taken away: a country (the default, and every slice saved before 29 Nov 2026), or a league. */
  by?: "country" | "league";
}

/** A slice must keep this many picks, at this return or better, once its best country is taken away. */
export const ROBUST = { minOutside: 20, minRoi: 0.02 };

/**
 * "Worth checking against different leagues" (owner, 22 Nov 2026): a slice that only works in one country is a country
 * effect (or luck in a handful of matches), not a slice. Leave-one-country-out: take away the country that made the most
 * profit and the rest must still be ROBUST.minOutside+ picks at ROBUST.minRoi+ per £1. Picks with no country (international
 * or unknown) are one group of their own. Pure.
 */
export function leagueRobustness(rows: Array<{ stake: number; profit: number; facts: { country?: string | null } }>): LeagueRobustness {
  return placeRobustness(rows, (r) => r.facts.country?.trim() || "(unknown)", "country");
}

/** The same check, one level down, for a slice of one country: take away its most profitable league. Pure. */
export function leagueOutRobustness(rows: Array<{ stake: number; profit: number; league?: { name: string } | null }>): LeagueRobustness {
  return placeRobustness(rows, (r) => r.league?.name ?? "(unknown)", "league");
}

function placeRobustness<R extends { stake: number; profit: number }>(rows: R[], placeOf: (r: R) => string, kind: "country" | "league"): LeagueRobustness {
  const by = new Map<string, { stake: number; profit: number; n: number }>();
  for (const r of rows) {
    const c = placeOf(r);
    const t = by.get(c) ?? { stake: 0, profit: 0, n: 0 };
    t.stake += r.stake;
    t.profit += r.profit;
    t.n++;
    by.set(c, t);
  }
  let top: [string, { stake: number; profit: number; n: number }] | null = null;
  for (const e of by) if (e[1].profit > 0 && (!top || e[1].profit > top[1].profit)) top = e;
  const outside = [...by].filter(([c]) => c !== top?.[0]).reduce((t, [, v]) => ({ stake: t.stake + v.stake, profit: t.profit + v.profit, n: t.n + v.n }), { stake: 0, profit: 0, n: 0 });
  const withoutRoi = outside.stake > 0 ? outside.profit / outside.stake : null;
  return {
    top: top ? { country: top[0], n: top[1].n, roi: top[1].stake > 0 ? top[1].profit / top[1].stake : 0 } : null,
    without: { n: outside.n, roi: withoutRoi },
    ok: outside.n >= ROBUST.minOutside && withoutRoi !== null && withoutRoi >= ROBUST.minRoi,
    ...(kind === "league" ? { by: kind } : {}),
  };
}

export interface GoldenSuggestion {
  /** How the slice holds up across countries (leagueRobustness). Missing on one saved before 22 Nov 2026. */
  leagues?: LeagueRobustness;
  /** The slice's return shrunk towards its strategy's (shrunkRoi): what the finder ranks by. Missing on one saved before 11 Nov 2026. */
  shrunk?: number;
  strategyKey: string;
  strategy: string;
  rule: RuleItem[];
  label: string;
  /** The slice and the rest of the strategy, all time and in each half of the record. */
  slice: { n: number; hits: number; roi: number; low: number };
  rest: { n: number; roi: number };
  halves: Array<{ slice: number; rest: number }>;
}

const byShrunk = (a: GoldenSuggestion, b: GoldenSuggestion) => (b.shrunk ?? b.slice.low) - (a.shrunk ?? a.slice.low) || b.slice.low - a.slice.low;

/**
 * How hard the finder looks. STRICT is what it suggests: the tests in the header. WIDE is the net it also watches by itself
 * (owner, 29 Nov 2026: "auto watch strategies, not ask me to watch them. Keep firing them in loads and loads"): any slice
 * of MIN_IN+ picks in profit overall (+2% or better) and in both halves of the record, doing better than the rest of its
 * strategy, places included, with no further checks. Many of these are luck, and that is fine for watching: each is
 * counted only from the day it is watched, in Sim, so the matches that found it can't confirm it, and real money only
 * follows the stages (and the auto-adjust's small trial stakes at the trial stage).
 */
export interface FinderHow {
  minRoi: number;
  /** How far ahead of the rest of the strategy it must be in each half. */
  beatBy: number;
  /** The "not one place's doing" checks (leagueRobustness, leagueOutRobustness, a one-league slice's likely range). */
  robust: boolean;
  perStrategy: number;
  placesPerStrategy: number;
  total: number;
}
export const STRICT: FinderHow = { minRoi: 0.04, beatBy: 0.05, robust: true, perStrategy: 2, placesPerStrategy: 1, total: 12 };
export const WIDE: FinderHow = { minRoi: 0.02, beatBy: 0, robust: false, perStrategy: 200, placesPerStrategy: 200, total: 5000 };

/** The finder: new slices worth watching, best first. */
export function findGolden(db: EngineDb, how: FinderHow = STRICT): GoldenSuggestion[] {
  const { price } = pricingInputs(db);
  const by = new Map<string, Row[]>();
  for (const r of db.listResultsForWinLoss("1970-01-01T00:00:00.000Z")) {
    if (!r.facts) continue;
    const { priced } = price(r);
    if (priced.kind !== "priced" || priced.stake <= 0) continue;
    const key = strategyLabel(r.strategy).toLowerCase();
    const id = r.competition ? leagueIdentity(r.competition, r.country ?? null) : null;
    const league = id ? { rule: leagueRule(id.country, id.league), name: id.country ? `${id.league} (${id.country})` : id.league } : null;
    (by.get(key) ?? by.set(key, []).get(key)!).push({ at: r.firstSeenAt, hit: r.result === "hit", stake: priced.stake, profit: priced.profit, facts: r.facts, league });
  }
  const feats = finderFeatures();
  const rules: RuleItem[][] = feats.map((f) => [f]);
  for (let i = 0; i < feats.length; i++)
    for (let j = i + 1; j < feats.length; j++) if (FEATURES[feats[i]!].group !== FEATURES[feats[j]!].group) rules.push([feats[i]!, feats[j]!]);
  // What a place is paired with: when in the match, and when in the UK day (the place-only windows included).
  const times = (Object.keys(FEATURES) as Feature[]).filter((f) => !("manual" in FEATURES[f]) && (FEATURES[f].group === "minute" || FEATURES[f].group === "time"));

  const out: GoldenSuggestion[] = [];
  for (const [key, all] of by) {
    if (all.length < MIN_PICKS) continue;
    all.sort((a, b) => a.at.localeCompare(b.at));
    const mid = all[Math.floor(all.length / 2)]!.at;
    const watched = new Set(segmentsOf(key).filter((s) => s.rule).map((s) => ruleId(s.rule!)));
    const parent = stats(all);
    const older = all.map((r) => r.at < mid);
    const found: GoldenSuggestion[] = [];
    const foundPlaces: GoldenSuggestion[] = [];
    for (const rule of [...rules, ...placeRulesOf(all, times)]) {
      if (watched.has(ruleId(rule))) continue;
      const test = ruleTest(rule);
      // Totals in one pass, by in/out of the slice and older/newer half: no list of picks per slice tried. Building two
      // lists for each of thousands of slices made the hourly search's memory climb (29 Nov 2026, with the wide net and
      // places: the engine ran out of its 1 GB). The picks are listed only for a slice that passes, for the place checks.
      const cells = [tallyNew(), tallyNew(), tallyNew(), tallyNew()]; // in-older, in-newer, out-older, out-newer
      for (let i = 0; i < all.length; i++) tallyAdd(cells[(test(all[i]!.facts) ? 0 : 2) + (older[i] ? 0 : 1)]!, all[i]!);
      const s = tallyStats(tallyJoin(cells[0]!, cells[1]!));
      const o = tallyStats(tallyJoin(cells[2]!, cells[3]!));
      if (s.n < MIN_IN || o.n < MIN_IN) continue;
      if (s.roi === null || o.roi === null || s.roi < how.minRoi || s.roi <= o.roi) continue;
      // Ranked by this, not filtered: a slice of a losing strategy can still be the part that works (what Golden is
      // for), but it starts further back than the same figures in a strategy that is level.
      const shrunk = shrunkRoi(s.roi, s.n, parent.roi ?? 0);
      const halves = [
        { slice: tallyStats(cells[0]!), rest: tallyStats(cells[2]!) },
        { slice: tallyStats(cells[1]!), rest: tallyStats(cells[3]!) },
      ];
      if (!halves.every((h) => h.slice.roi !== null && h.rest.roi !== null && h.slice.n >= 10 && h.slice.roi > 0 && h.slice.roi - h.rest.roi >= how.beatBy)) continue;
      const inn = all.filter((r) => test(r.facts));
      // Not one place's doing: across countries (leagueRobustness); a country slice across its leagues; a one-league
      // slice, which can't be split further, only with its whole likely range above break-even.
      const place = rule.find((r) => isPlaceRule(r));
      if (how.robust && place?.startsWith("league:") && !(s.low !== null && s.low > 0)) continue;
      const leagues = !place ? leagueRobustness(inn) : place.startsWith("country:") ? leagueOutRobustness(inn) : undefined;
      if (how.robust && leagues && !leagues.ok) continue;
      (place ? foundPlaces : found).push({
        leagues,
        shrunk,
        strategyKey: key,
        strategy: displayName(db, key),
        rule,
        label: ruleLabel(rule),
        slice: { n: s.n, hits: s.hits, roi: s.roi, low: s.low ?? s.roi },
        rest: { n: o.n, roi: o.roi },
        halves: halves.map((h) => ({ slice: h.slice.roi!, rest: h.rest.roi! })),
      });
    }
    // Best two per strategy, ranked by the return shrunk towards the strategy's (then the lower end of the likely range),
    // and its best place slice.
    found.sort(byShrunk);
    foundPlaces.sort(byShrunk);
    out.push(...found.slice(0, how.perStrategy), ...foundPlaces.slice(0, how.placesPerStrategy));
  }
  return out.sort(byShrunk).slice(0, how.total);
}

/** What the finder found: what it suggests (STRICT), the wider net it also watches (WIDE), and its own slices to retire. */
export interface GoldenFinds {
  strict: GoldenSuggestion[];
  wide: GoldenSuggestion[];
  retire?: string[];
}
/** Both searches and the retirement check, for the report worker (reports.ts "golden-find"). Reads only. */
export function goldenFinds(db: EngineDb, now = new Date()): GoldenFinds {
  return { strict: findGolden(db), wide: findGolden(db, WIDE), retire: quietSlicesToRetire(db, now) };
}

/**
 * The place slices to try for one strategy's picks: each country and league with MIN_IN+ of them, alone and with each
 * of `times`. Picks with no country (international or unknown) make no country slice.
 */
export function placeRulesOf(all: Array<{ facts: { country?: string | null }; league?: { rule: PlaceRule } | null }>, times: Feature[]): RuleItem[][] {
  const count = new Map<PlaceRule, number>();
  for (const r of all) {
    const c = r.facts.country?.trim();
    if (c) count.set(countryRule(c), (count.get(countryRule(c)) ?? 0) + 1);
    if (r.league) count.set(r.league.rule, (count.get(r.league.rule) ?? 0) + 1);
  }
  const places = [...count].filter(([, n]) => n >= MIN_IN).map(([p]) => p);
  return places.flatMap((p): RuleItem[][] => [[p], ...times.map((t): RuleItem[] => [p, t])]);
}

/** The finder's suggestions, worked out again when 6+ hours old. */
function goldenSuggestions(db: EngineDb, now = new Date(), force = false): { at: string; list: GoldenSuggestion[] } {
  try {
    const saved = JSON.parse(db.getSetting(FOUND_KEY) ?? "null") as { at: string; list: GoldenSuggestion[] } | null;
    if (!force && saved && now.getTime() - Date.parse(saved.at) < SIX_HOURS) {
      // Drop any now being watched.
      return { at: saved.at, list: saved.list.filter((g) => !segmentsOf(g.strategyKey).some((s) => s.rule && ruleId(s.rule) === ruleId(g.rule))) };
    }
  } catch {
    // work it out again
  }
  const fresh = { at: now.toISOString(), list: findGolden(db) };
  db.setSetting(FOUND_KEY, JSON.stringify(fresh));
  return fresh;
}

/**
 * Limits on what the finder watches by itself (29 Oct 2026: it had 30 quiet slices on top of 32 chosen ones, with nothing
 * ever retired). Testing that many slices makes some look good by luck alone, and they buried the page.
 */
/**
 * Relaxed on 22 Nov 2026 (owner: "I want golden slices to auto watch and add ... constantly analyse and look for new
 * strategies"): 3 per strategy, 24 in all, 7 a week (was 2, 12 and 3). The worry in October was a buried page, not money:
 * a watched slice is Sim only and counted from the day it is added, so it can't confirm itself with the matches that
 * suggested it, and real money only follows the stages (50 / 150 / 300 priced picks, in profit in both halves) and the
 * auto-adjust's trial stake. The Strategies page no longer lists watched slices at all, so there is nothing to bury.
 * Weaker finds are still held back by the league check in findGolden (leagueRobustness).
 */
/**
 * Raised again on 29 Nov 2026 (owner: "auto watch strategies, not ask me to watch them. Keep firing them in loads and
 * loads. Lets maximise our chances"): every STRICT find is watched, without limit, and the WIDE net within these, which
 * count only the finder's own slices. They are there to keep the reports and pages quick; retiring the ones going
 * nowhere (below) makes room. No weekly limit any more.
 */
export const QUIET_LIMITS = { perStrategy: 60, total: 600, retireAfterDays: 14, fewPicks: 10, losingFrom: 30 };

/**
 * Retires the finder's own slices (auto, never one the admin chose or bets on its own) that aren't going anywhere: after
 * QUIET_LIMITS.retireAfterDays, fewer than `fewPicks` priced picks, or `losingFrom`+ and losing. Their place in
 * `TOLD_KEY` stays, so the finder doesn't add them straight back. Returns what was retired.
 */
export function retireQuietSlices(db: EngineDb, now = new Date()): CustomSegment[] {
  return retireSlices(db, quietSlicesToRetire(db, now));
}

/**
 * Which of the finder's own slices are going nowhere ("strategyKey#id"). Reads only, so the report worker works it out
 * (goldenFinds): it reads every settled pick, which held the engine's thread for 5.5 s each hour (29 Nov 2026, 19:30).
 */
export function quietSlicesToRetire(db: EngineDb, now = new Date()): string[] {
  const bets = getSendingSettings(db).segmentBets;
  const auto = loadCustomSegments(db).filter((c) => c.auto && !bets[`${c.strategyKey}#${c.id}`]);
  if (auto.length === 0) return [];
  const returns = computeStrategyReturns(db, null);
  const out: string[] = [];
  for (const c of auto) {
    if (now.getTime() - Date.parse(c.since) < QUIET_LIMITS.retireAfterDays * 86_400_000) continue;
    const inn = returns[c.strategyKey]?.segments?.find((s) => s.id === c.id)?.in.all;
    const n = inn?.counted ?? 0;
    const losing = n >= QUIET_LIMITS.losingFrom && (inn?.roi ?? 0) < 0;
    if (n >= QUIET_LIMITS.fewPicks && !losing) continue;
    out.push(`${c.strategyKey}#${c.id}`);
  }
  return out;
}

/** Stops watching these finder slices ("strategyKey#id"), still auto and with no betting of their own. Returns those retired. */
export function retireSlices(db: EngineDb, keys: string[]): CustomSegment[] {
  if (keys.length === 0) return [];
  const bets = getSendingSettings(db).segmentBets;
  const gone = new Set(keys);
  const list = loadCustomSegments(db);
  const retired = list.filter((c) => gone.has(`${c.strategyKey}#${c.id}`) && c.auto && !bets[`${c.strategyKey}#${c.id}`]);
  if (retired.length === 0) return [];
  const out = new Set(retired.map((c) => `${c.strategyKey}#${c.id}`));
  saveCustom(db, list.filter((c) => !out.has(`${c.strategyKey}#${c.id}`)));
  log.info(`Golden finder: retired ${retired.length} quiet slice(s) going nowhere: ${retired.map((c) => `${displayName(db, c.strategyKey)} ${ruleLabel(c.rule)}`).join("; ")}.`);
  return retired;
}

/** Return and bets a finder idea needs to be watched whatever the limits (the owner, 15 Nov 2026). */
export const PROVEN = { roi: 0.1, bets: 50 };
export const isProven = (g: GoldenSuggestion) => g.slice.n >= PROVEN.bets && g.slice.roi >= PROVEN.roi;

/**
 * Hourly: the finder's new ideas are watched at once, quietly (no notification) and counted from today: every STRICT
 * find, and the WIDE net within QUIET_LIMITS, best first. Each is kept on `TOLD_KEY` once handled, so stopping one by
 * hand (Golden page) doesn't bring it straight back next run. `finds`: worked out on the report worker
 * (autoWatchGoldenFindsOffThread); without them, both searches are made here.
 */
export function autoWatchGoldenFinds(db: EngineDb, now = new Date(), finds?: GoldenFinds): CustomSegment[] {
  // The worker's retirement list when it worked the finds out; otherwise worked out here.
  if (finds?.retire) retireSlices(db, finds.retire);
  else retireQuietSlices(db, now);
  // The page's suggestions, kept fresh by this hourly search when it comes from the worker.
  if (finds) db.setSetting(FOUND_KEY, JSON.stringify({ at: now.toISOString(), list: finds.strict }));
  const list = finds?.strict ?? goldenSuggestions(db, now).list;
  const wide = finds?.wide ?? findGolden(db, WIDE);
  let told: string[] = [];
  try {
    told = JSON.parse(db.getSetting(TOLD_KEY) ?? "[]") as string[];
  } catch {
    told = [];
  }
  const id = (g: GoldenSuggestion) => `${g.strategyKey}#${ruleId(g.rule)}`;
  // Within the limits: count what the finder already watches, overall and per strategy, and take the best that fit.
  const quiet = loadCustomSegments(db).filter((c) => c.auto);
  const per = new Map<string, number>();
  for (const c of quiet) per.set(c.strategyKey, (per.get(c.strategyKey) ?? 0) + 1);
  let room = QUIET_LIMITS.total - quiet.length;
  const toldSet = new Set(told);
  const fresh: GoldenSuggestion[] = [];
  const taken = new Set<string>();
  // Every strict find (what the Golden page used to ask about). One stopped by hand stays stopped (it is on `told`).
  for (const g of list) {
    if (toldSet.has(id(g)) || taken.has(id(g))) continue;
    fresh.push(g);
    taken.add(id(g));
  }
  // The wide net, best first, within the limits.
  for (const g of [...wide].sort(byShrunk)) {
    if (toldSet.has(id(g)) || taken.has(id(g))) continue;
    if (room <= 0) break;
    if ((per.get(g.strategyKey) ?? 0) >= QUIET_LIMITS.perStrategy) continue;
    fresh.push(g);
    taken.add(id(g));
    per.set(g.strategyKey, (per.get(g.strategyKey) ?? 0) + 1);
    room--;
  }
  if (fresh.length === 0) return [];
  db.setSetting(TOLD_KEY, JSON.stringify([...told, ...fresh.map(id)].slice(-5000)));
  const added: CustomSegment[] = [];
  // Saved once for the lot: one save per slice read and wrote the whole list each time, on the engine's thread.
  for (const g of fresh) {
    try {
      added.push(newSegment(g.strategyKey, g.rule, now, true, added));
    } catch (err) {
      log.warn(`Golden finder: couldn't watch ${g.label} for ${g.strategy}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (added.length > 0) saveCustom(db, [...loadCustomSegments(db), ...added]);
  if (added.length > 0) log.info(`Golden finder: now watching ${added.length} more slice(s) quietly, in Sim, counted from today.`);
  return added;
}

/**
 * The hourly search and watch, with the searching done on the report worker (both searches try thousands of slices: too
 * long for the engine's own thread). Without the worker, as autoWatchGoldenFinds does it. Never throws.
 */
export async function autoWatchGoldenFindsOffThread(db: EngineDb, now = new Date()): Promise<CustomSegment[]> {
  try {
    if (!reportWorkerReady()) return autoWatchGoldenFinds(db, now);
    const finds = (await workerReport("golden-find", [], db.resultsVersion())) as unknown as GoldenFinds;
    return autoWatchGoldenFinds(db, now, finds);
  } catch (err) {
    log.warn(`Golden finder failed (it runs again within the hour): ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

export type GoldenStatus = "quiet" | "candidate" | "trial" | "full" | "not holding up";

/** How close a slice is to its next stage, from its current status and priced picks since it started. Null once it
 * has no next stage to reach ("full"), or while it's "not holding up" (it has to re-prove the stage it already lost
 * before a next one means anything). Shared by the Golden page (a number on the card) and the daily review's
 * "worth watching" line, so the two always agree. */
export function nextStageOf(status: GoldenStatus, counted: number): { name: string; threshold: number; picksAway: number } | null {
  const next = status === "quiet" ? { threshold: CANDIDATE_FROM, name: "a candidate" } : status === "candidate" ? { threshold: TRIAL_FROM, name: "a real-money trial" } : status === "trial" ? { threshold: FULL_FROM, name: "full stake" } : null;
  if (!next) return null;
  const picksAway = next.threshold - counted;
  return picksAway > 0 ? { ...next, picksAway } : null;
}

/** When a slice goes to the page's "Shelved" section (3 Nov 2026: 46 slices, a third of them empty, duplicated or losing). */
export const SHELVE = { emptyAfterDays: 14, losingFrom: 30, losingRoi: -0.05, longLosingFrom: 60 };

interface TidyInput {
  strategyKey: string;
  id: string;
  label: string;
  since: string;
  status: GoldenStatus;
  why: string | null;
  notify: boolean;
  custom: boolean;
  bet: { live: boolean } | null;
  ownLive: { n: number; units: number; roi: number | null } | null;
  slice: { all: { counted: number; roi: number | null; units?: number } };
}

/**
 * Tidies the page without deleting anything: a slice with the same picks as another, none at all for two weeks, a
 * stage it lost, or a clear loss over 30+ picks is `shelved` (with the reason) and shown in its own collapsed section;
 * the record and its strategy's figures are untouched. A slice bet Live on its own, or with notifications on, is never
 * shelved for being quiet or losing (the owner is using it), and one that is losing gets `watchOut` instead, for the top of the page.
 * `signatures` is each slice's pick list as text: equal ones (same strategy) are the same slice worded twice.
 */
export function tidySlices<T extends TidyInput>(slices: T[], signatures: Map<string, string>, now = new Date()): Array<T & { shelved: string | null; watchOut: string | null }> {
  const keyOf = (s: T) => `${s.strategyKey}#${s.id}`;
  const worth = (s: T) => (s.bet?.live ? 4 : 0) + (s.notify ? 2 : 0) + (s.custom ? 0 : 1);
  const name = (s: T) => s.label.replace(/^Golden: /, "");
  // Of slices with identical picks, the one to keep: used or built-in first, then the shortest wording.
  const keep = new Map<string, T>();
  for (const s of slices) {
    const sig = signatures.get(keyOf(s));
    if (!sig) continue;
    const k = `${s.strategyKey}|${sig}`;
    const cur = keep.get(k);
    if (!cur || worth(s) > worth(cur) || (worth(s) === worth(cur) && name(s).length < name(cur).length)) keep.set(k, s);
  }
  return slices.map((s) => {
    const inn = s.slice.all;
    const used = s.bet?.live === true || s.notify;
    const days = (now.getTime() - Date.parse(s.since)) / 86_400_000;
    const sig = signatures.get(keyOf(s));
    const twin = sig ? keep.get(`${s.strategyKey}|${sig}`) : undefined;
    let shelved: string | null = null;
    if (twin && twin !== s && !used) shelved = `Same picks as “${name(twin)}”`;
    else if (!used && inn.counted === 0 && days >= SHELVE.emptyAfterDays) shelved = `No picks in ${Math.floor(days)} days`;
    else if (!used && s.status === "not holding up") shelved = `Not holding up${s.why ? `: ${s.why}` : ""}`;
    else if (!used && inn.roi !== null && ((inn.counted >= SHELVE.losingFrom && inn.roi < SHELVE.losingRoi) || (inn.counted >= SHELVE.longLosingFrom && inn.roi < 0))) shelved = `Losing over ${inn.counted} picks`;
    const live = s.bet?.live === true;
    const own = s.ownLive;
    const watchOut = !live
      ? null
      : s.status === "not holding up"
        ? `Live, and no longer holding up${s.why ? `: ${s.why}` : ""}`
        : inn.roi !== null && inn.counted >= SHELVE.losingFrom && inn.roi < 0
          ? `Live, and losing over ${inn.counted} picks`
          : own && own.n >= 15 && own.roi !== null && own.roi < 0
            ? `on real money, and its own real bets are losing over ${own.n}`
            : null;
    return { ...s, shelved, watchOut };
  });
}

/** The Golden page: each watched slice since its start (Live and Sim together), the rest of its strategy over the same time, its status and its own betting. */
export function goldenReport(db: EngineDb, now = new Date(), opts: { skipFinder?: boolean; rows?: ReturnType<EngineDb["listResultsForWinLoss"]> } = {}) {
  const settings = getSendingSettings(db);
  const notify = getGoldenNotify(db);
  // `rows` (every settled pick, read once by the caller) saves reading and pricing them all again for each report.
  const returns = computeStrategyReturns(db, null, opts.rows ? { rows: opts.rows } : undefined);
  const held = badges(db);
  // Each slice's priced picks in time order (Live and Sim, as its record), for the recent-form test.
  const { price } = pricingInputs(db);
  const segs = Object.keys(returns).flatMap((key) => segmentsOf(key).map((seg) => ({ key, seg })));
  const earliest = segs.reduce((m, x) => (x.seg.since < m ? x.seg.since : m), now.toISOString());
  const picksOf = new Map<string, Array<{ at: string; stake: number; profit: number; won: boolean }>>();
  if (segs.length > 0) {
    // The slices of each strategy together, and each pick priced once however many slices it is in (it was once per slice, over
    // every pick of every strategy: Golden took 4 s on the live data).
    const segsByKey = new Map<string, Array<(typeof segs)[number]["seg"]>>();
    for (const { key, seg } of segs) (segsByKey.get(key) ?? segsByKey.set(key, []).get(key)!).push(seg);
    for (const r of opts.rows ? opts.rows.filter((x) => x.firstSeenAt >= earliest) : db.listResultsForWinLoss(earliest)) {
      if (!r.facts) continue;
      const key = strategyLabel(r.strategy).toLowerCase();
      const mine = segsByKey.get(key);
      if (!mine) continue;
      let priced: ReturnType<typeof price>["priced"] | null = null;
      for (const seg of mine) {
        if (r.firstSeenAt < seg.since || !seg.test(r.facts)) continue;
        priced ??= price(r).priced;
        if (priced.kind !== "priced") continue;
        const k = `${key}#${seg.id}`;
        (picksOf.get(k) ?? picksOf.set(k, []).get(k)!).push({ at: r.firstSeenAt, stake: priced.stake, profit: priced.profit, won: r.result === "hit" });
      }
    }
    for (const list of picksOf.values()) list.sort((a, b) => a.at.localeCompare(b.at));
  }
  const pctOf = (n: number | null) => (n === null ? "–" : `${n > 0 ? "+" : n < 0 ? "\u2212" : ""}${Math.abs(Math.round(n * 1000) / 10)}%`);
  /** The stage its picks alone would earn, ignoring the last-30 and re-proving rules (stage(), below, applies those). */
  function rawStage(inn: StrategyReturn, picks: Array<{ at: string; stake: number; profit: number; won: boolean }>, ownLive: ReturnType<typeof liveSinceRecord> | null): GoldenStatus {
    if (inn.counted < CANDIDATE_FROM) return "quiet";
    if (!(inn.roi !== null && inn.roi > 0)) return "not holding up";
    if (inn.counted >= TRIAL_FROM) {
      const mid = picks[Math.floor(picks.length / 2)]!.at;
      const older = tally(picks.filter((p) => p.at < mid));
      const newer = tally(picks.filter((p) => p.at >= mid));
      const bothHalves = older.roi !== null && older.roi > 0 && newer.roi !== null && newer.roi > 0;
      if (bothHalves && inn.counted >= FULL_FROM && ownLive !== null && ownLive.n > 0 && ownLive.roi !== null && ownLive.roi > 0) return "full";
      if (bothHalves) return "trial";
    }
    return "candidate";
  }
  const slices = [];
  for (const [key, r] of Object.entries(returns)) {
    for (const s of r.segments ?? []) {
      const inn = s.in.all;
      const rest = s.out.all;
      const picks = picksOf.get(`${key}#${s.id}`) ?? [];
      const recent = tally(picks.slice(-KEEP.recent));
      const lostAt = held[`${key}#${s.id}`]?.lostAt ?? null;
      const regain = lostAt ? tally(picks.filter((p) => p.at >= lostAt)) : null;
      const auto = s.auto === true;
      const bet = settings.segmentBets[`${key}#${s.id}`] ?? null;
      const ownLive = bet?.live && bet.liveSince ? liveSinceRecord(db, key, s.id, bet.liveSince) : null;
      const raw = rawStage(inn, picks, ownLive);
      let status: GoldenStatus = raw;
      let why: string | null = null;
      // The strict loss rule, from candidate on: a bad last 30 loses the current stage at once; only 30 good picks
      // (back in profit) after that win it back.
      if (raw !== "quiet") {
        if (raw === "not holding up") {
          why = `${pctOf(inn.roi)} per £1 since it started`;
        } else if (recent.n >= KEEP.recent && recent.roi !== null && recent.roi < KEEP.worstRoi) {
          status = "not holding up";
          why = `its last ${recent.n} picks are ${pctOf(recent.roi)} per £1`;
        } else if (regain && !(regain.n >= KEEP.regainFrom && regain.roi !== null && regain.roi > KEEP.regainRoi)) {
          status = "not holding up";
          why = `re-proving after losing its stage: ${regain.n} of ${KEEP.regainFrom} picks, ${pctOf(regain.roi)} per £1 (needs to be in profit)`;
        }
      }
      slices.push({
        strategyKey: key,
        strategy: displayName(db, key),
        strategyLive: settings.enabled && settings.strategies[key] === true,
        id: s.id,
        label: s.label,
        since: s.since,
        custom: s.custom,
        auto,
        // Found by the finder and not yet at CANDIDATE_FROM picks: watched quietly, in its own collapsed section.
        quiet: auto && status === "quiet",
        status,
        why,
        recent,
        lostAt,
        slice: { live: s.in.live, sim: s.in.sim, all: inn },
        rest: { live: s.out.live, sim: s.out.sim, all: rest },
        bet,
        ownLive,
        notify: notify.slices[`${key}#${s.id}`] === true,
        nextStage: nextStageOf(status, inn.counted),
      });
    }
  }
  // Watched slices with nothing settled since they started (just added, or started today) still show, empty.
  const empty = (): StrategyReturn => ({ settled: 0, hits: 0, counted: 0, staked: 0, profit: 0, units: 0, roi: null } as StrategyReturn);
  const keys = new Set([...Object.keys(SEGMENTS), ...loadCustomSegments(db).map((c) => c.strategyKey)]);
  for (const key of keys) {
    for (const s of segmentsOf(key)) {
      if (slices.some((x) => x.strategyKey === key && x.id === s.id)) continue;
      const bet = settings.segmentBets[`${key}#${s.id}`] ?? null;
      const auto = s.auto === true;
      slices.push({
        strategyKey: key,
        strategy: displayName(db, key),
        strategyLive: settings.enabled && settings.strategies[key] === true,
        id: s.id,
        label: s.label,
        since: s.since,
        custom: s.custom === true,
        auto,
        quiet: auto,
        status: "quiet" as GoldenStatus,
        why: null,
        recent: { n: 0, won: 0, roi: null } as Tally,
        lostAt: null,
        slice: { live: empty(), sim: empty(), all: empty() },
        rest: { live: empty(), sim: empty(), all: empty() },
        bet,
        ownLive: bet?.live && bet.liveSince ? liveSinceRecord(db, key, s.id, bet.liveSince) : null,
        notify: notify.slices[`${key}#${s.id}`] === true,
        nextStage: nextStageOf("quiet", 0),
      });
    }
  }
  const signatures = new Map<string, string>();
  for (const [k, list] of picksOf) if (list.length > 0) signatures.set(k, list.map((p) => `${p.at}:${p.profit}`).join("|"));
  return {
    slices: tidySlices(slices, signatures, now),
    suggestions: opts.skipFinder ? { at: now.toISOString(), list: [] } : goldenSuggestions(db, now),
    candidateFrom: CANDIDATE_FROM,
    trialFrom: TRIAL_FROM,
    fullFrom: FULL_FROM,
    safety: SAFETY,
    // Golden alert notifications: quiet hours on or off (each slice's own switch is on the slice).
    notifyQuiet: notify.quiet,
    notifyAllSlices: notify.allSlices,
    notifyHotToday: notify.hotToday,
    notifyLeagues: notify.leagues,
    notifyHoldingOnly: notify.holdingOnly,
  };
}

/**
 * The Golden safety check: a slice bet Live on its own is switched back to Sim when its OWN Live bets since its latest
 * change (switched Live, or its stake changed) lose more than worstRoi over minBets or more. Until 8 Nov 2026 it also
 * switched a slice off the moment its whole record since it was watched (mostly Sim picks) dipped below its stage, even
 * by 0.4%: four Dominant Momentum slices switched Live by the owner at 18:00 were back in Sim at 19:11, on almost no
 * Live bets of their own.
 */
const SAFETY = { minBets: 30, worstRoi: -0.05 };

/** A slice's own Live bets since it was switched Live (its strategy's Live bets in that slice). */
export function liveSinceRecord(db: EngineDb, strategyKey: string, segmentId: string, since: string): { n: number; won: number; staked: number; profit: number; units: number; roi: number | null } {
  const seg = segmentsOf(strategyKey).find((s) => s.id === segmentId);
  const out = { n: 0, won: 0, staked: 0, profit: 0, units: 0, roi: null as number | null };
  if (!seg) return out;
  const { price } = pricingInputs(db);
  for (const r of db.listResultsForWinLoss(since)) {
    if (strategyLabel(r.strategy).toLowerCase() !== strategyKey || !r.facts || !seg.test(r.facts) || !isLivePlacement(r.placement) || r.byHand) continue;
    const { priced } = price(r);
    if (priced.kind !== "priced") continue;
    out.n++;
    if (r.result === "hit") out.won++;
    out.staked += priced.stake;
    out.profit += priced.profit;
    if (priced.stake > 0) out.units += priced.profit / priced.stake;
  }
  out.units = Math.round(out.units * 100) / 100;
  out.roi = out.staked > 0 ? out.profit / out.staked : null;
  return out;
}

/**
 * Hourly: every slice bet Live on its own is checked. Switched back to Sim (with a notification) when its status turns
 * "not holding up", or its own Live bets have lost more than 5% per £1 over 30+ bets. Turning it back on is the admin's.
 */
export async function monitorGoldenBets(db: EngineDb, now = new Date()): Promise<string[]> {
  const settings = getSendingSettings(db);
  const live = Object.entries(settings.segmentBets).filter(([, c]) => c.live);
  const report = goldenReport(db, now, { skipFinder: true });
  await updateBadges(db, report.slices, now);
  if (live.length === 0) return [];
  const off: string[] = [];
  const lines: string[] = [];
  for (const [k, cfg] of live) {
    const [strategyKey, id] = k.split("#") as [string, string];
    const slice = report.slices.find((s) => s.strategyKey === strategyKey && s.id === id);
    // Counted from its latest change: going Live, or its stake changing by any route.
    const from = [cfg.liveSince, settings.stakeSince[k]].filter((x): x is string => typeof x === "string").sort().at(-1);
    const rec = from ? liveSinceRecord(db, strategyKey, id, from) : null;
    const pct = (n: number) => `${n > 0 ? "+" : n < 0 ? "\u2212" : ""}${Math.abs(Math.round(n * 1000) / 10)}%`;
    if (!rec || rec.n < SAFETY.minBets || rec.roi === null || rec.roi >= SAFETY.worstRoi) continue;
    const why = `its own real bets are ${pct(rec.roi)} per £1 over ${rec.n} bets`;
    withChangeSource("Golden safety", () => saveSendingSettings(db, { segmentBets: { [k]: { live: false } } }));
    const name = `${displayName(db, strategyKey)}, ${(slice?.label ?? "Golden").replace(/^Golden: /, "")}`;
    off.push(name);
    lines.push(`${name}: ${why}`);
    log.info(`Golden safety: ${name} switched to Sim because ${why}.`);
  }
  // One notification for the check, however many slices it switched (they used to arrive one each, all at once).
  if (lines.length > 0)
    await sendPush(db, {
      title: lines.length === 1 ? "Golden switched to trial" : `${lines.length} Golden slices switched to trial`,
      body: `${lines.join("\n")}\nTheir alerts aren't bet until you turn them back on.`,
      url: "/more/admin/golden",
      tag: "golden-off",
    });
  return off;
}

const STAGE_MESSAGE: Record<ToldStage, (name: string) => { title: string; body: string }> = {
  candidate: (name) => ({ title: "Golden candidate", body: `${name} has made ${CANDIDATE_FROM}+ picks with known odds in profit — worth a look.` }),
  trial: (name) => ({
    title: "Golden: small real-money trial suggested",
    body: `${name} has made ${TRIAL_FROM}+ picks with known odds, in profit in both its older and newer bets. Worth a small real-money trial — 1% stake, with a stop loss — the choice is yours.`,
  }),
  full: (name) => ({
    title: "Golden: full stake suggested",
    body: `${name} has made ${FULL_FROM}+ picks with known odds and its own real-money trial is in profit. Worth its full stake now — the choice is yours.`,
  }),
};

/**
 * Hourly, before the Live check: notes each slice's stage. Reaching a new stage (candidate, trial, full) is told once,
 * ever; losing the current stage on a bad last 30 is told once too, until it's won back. The first run only records
 * where things stand, so nothing is announced for slices already past a stage.
 */
async function updateBadges(db: EngineDb, slices: Array<{ strategyKey: string; id: string; label: string; status: GoldenStatus; why: string | null }>, now = new Date()): Promise<void> {
  const first = db.getSetting(BADGES_KEY) === null;
  const held = badges(db);
  const tell: Array<{ title: string; body: string; tag: string }> = [];
  for (const s of slices) {
    const k = `${s.strategyKey}#${s.id}`;
    const was = held[k] ?? { stage: null };
    const name = `${displayName(db, s.strategyKey)}, ${s.label.replace(/^Golden: /, "")}`;
    const wasRank = was.stage ? STAGE_RANK[was.stage] : 0;
    if (s.status === "not holding up") {
      if (was.stage !== null) {
        if (!first && !was.lostAt) tell.push({ title: "Golden stage lost", body: `${name} has slipped: ${s.why ?? "it stopped being profitable"}. It needs ${KEEP.regainFrom} new picks back in profit to be considered again.`, tag: `golden-stage-${k}` });
        held[k] = { stage: was.stage, lostAt: now.toISOString() };
      } else held[k] = { stage: null };
    } else if (s.status !== "quiet") {
      const rank = STAGE_RANK[s.status];
      if (rank > wasRank) {
        for (let lvl = wasRank + 1; lvl <= rank; lvl++) {
          const stageName = (Object.keys(STAGE_RANK) as ToldStage[]).find((n) => STAGE_RANK[n] === lvl)!;
          if (!first) tell.push({ ...STAGE_MESSAGE[stageName](name), tag: `golden-stage-${stageName}-${k}` });
        }
      }
      held[k] = { stage: rank > wasRank ? s.status : was.stage };
    }
  }
  db.setSetting(BADGES_KEY, JSON.stringify(held));
  for (const t of tell) log.info(`Golden: ${t.body}`);
  // One notification per kind of news in a check (several "stage lost" at once used to arrive one each).
  const byTitle = new Map<string, typeof tell>();
  for (const t of tell) byTitle.set(t.title, [...(byTitle.get(t.title) ?? []), t]);
  for (const [title, group] of byTitle) {
    if (group.length === 1) await sendPush(db, { title, body: group[0]!.body, url: "/more/admin/golden", tag: group[0]!.tag });
    else await sendPush(db, { title: `${title} · ${group.length} slices`, body: group.map((t) => t.body).join("\n"), url: "/more/admin/golden", tag: `golden-stage-batch-${title}` });
  }
}
