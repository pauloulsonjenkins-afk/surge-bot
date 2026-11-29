/**
 * LAY IDEAS (added 24 Oct 2026): the Golden finder turned round. Instead of slices that did better than the rest, it
 * looks for strategies, or slices of them, that kept LOSING when backed, and works out what laying them would have
 * made.
 *
 * Only next-goal and home-win strategies, the two GoalBrew can lay (lay-groups.ts), and only alerts no LAY group lays
 * already, so an idea is always new money. Each priced settled pick is laid at
 * its back price plus about two ticks (3%), risking £1 of liability: a back win loses the £1, a back loss wins
 * £1 / (lay price - 1), less 2% commission. An idea needs 40+ picks, +4% or more per £1 of liability laid, and to
 * have been profitable laid in BOTH halves of the record. As with the Golden finder, many slices are tried, so some
 * look good by luck: an idea is only ever laid in Sim (£2 liability) once the admin chooses to watch it.
 * Worked out at most every 6 hours.
 */
import type { EngineDb } from "../storage/engine-db";
import { strategyLabel } from "../inplayguru/bet-feed";
import { displayName } from "../inplayguru/strategy-names";
import { pricingInputs } from "./winloss";
import { FEATURES, finderFeatures, ruleLabel, ruleTest, type Feature } from "./segments";
import { layGroups, watchLayGroup } from "../inplayguru/lay-groups";
import { log } from "./log";
import { reportWorkerReady, workerReport } from "./report-client";

// v2: ideas from before LAY groups were left out are dropped, not shown for up to 6 hours.
const FOUND_KEY = "lay_ideas_v2";
const SIX_HOURS = 6 * 3_600_000;
const MIN_IN = 40;
const SPREAD = 1.03;
const COMMISSION = 0.02;

export interface LayIdea {
  strategyKey: string;
  strategy: string;
  source: "NEXT_GOAL" | "HOME_TO_WIN";
  /** Empty for the whole strategy. */
  rule: Feature[];
  label: string;
  n: number;
  /** Backed: per £1 staked. Laid: per £1 of liability. */
  backedRoi: number;
  laidRoi: number;
  /** The laid return in the older and newer half of the record. */
  halves: [number, number];
}

interface Row {
  at: string;
  hit: boolean;
  backR: number;
  layR: number;
  facts: NonNullable<ReturnType<EngineDb["listResultsForWinLoss"]>[number]["facts"]>;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((t, x) => t + x, 0) / xs.length : 0);

export function findLayIdeas(db: EngineDb): LayIdea[] {
  const { price } = pricingInputs(db);
  const groups = layGroups(db);
  const by = new Map<string, { source: LayIdea["source"]; rows: Row[] }>();
  for (const r of db.listResultsForWinLoss("1970-01-01T00:00:00.000Z")) {
    if (!r.facts || (r.market !== "NEXT_GOAL" && r.market !== "HOME_TO_WIN")) continue;
    // Already laid by a LAY group: not an idea, whatever slice it's in.
    if (groups.some((g) => g.source === r.market && g.covers(strategyLabel(r.strategy).toLowerCase(), r.facts!))) continue;
    const { priced } = price(r);
    if (priced.kind !== "priced" || priced.stake <= 0 || !(priced.odds > 1.01)) continue;
    const lay = priced.odds * SPREAD;
    const hit = r.result === "hit";
    const key = strategyLabel(r.strategy).toLowerCase();
    const entry = by.get(key) ?? by.set(key, { source: r.market, rows: [] }).get(key)!;
    entry.rows.push({ at: r.firstSeenAt, hit, backR: priced.profit / priced.stake, layR: hit ? -1 : (1 - COMMISSION) / (lay - 1), facts: r.facts });
  }
  const feats = finderFeatures();
  const rules: Feature[][] = [[], ...feats.map((f) => [f])];
  for (let i = 0; i < feats.length; i++)
    for (let j = i + 1; j < feats.length; j++) if (FEATURES[feats[i]!].group !== FEATURES[feats[j]!].group) rules.push([feats[i]!, feats[j]!]);


  const out: LayIdea[] = [];
  for (const [key, { source, rows }] of by) {
    if (rows.length < MIN_IN) continue;
    rows.sort((a, b) => a.at.localeCompare(b.at));
    const mid = rows[Math.floor(rows.length / 2)]!.at;
    const found: LayIdea[] = [];
    for (const rule of rules) {
      const test = rule.length > 0 ? ruleTest(rule) : () => true;
      const inn = rows.filter((r) => test(r.facts));
      if (inn.length < MIN_IN) continue;
      const laidRoi = mean(inn.map((r) => r.layR));
      if (laidRoi < 0.04) continue;
      const halves = [inn.filter((r) => r.at < mid), inn.filter((r) => r.at >= mid)].map((h) => (h.length >= 10 ? mean(h.map((r) => r.layR)) : null));
      if (!halves.every((h) => h !== null && h > 0)) continue;
      found.push({
        strategyKey: key,
        strategy: displayName(db, key),
        source,
        rule,
        label: rule.length > 0 ? ruleLabel(rule).replace(/^Golden: /, "") : "every alert",
        n: inn.length,
        backedRoi: mean(inn.map((r) => r.backR)),
        laidRoi,
        halves: [halves[0]!, halves[1]!],
      });
    }
    // Best two per strategy, by the worse of its two halves (an idea has to hold up in both).
    found.sort((a, b) => Math.min(...b.halves) - Math.min(...a.halves));
    out.push(...found.slice(0, 2));
  }
  return out.sort((a, b) => Math.min(...b.halves) - Math.min(...a.halves)).slice(0, 10);
}

/** The lay ideas, worked out again when 6+ hours old (or when one is watched). */
export function layIdeas(db: EngineDb, now = new Date(), force = false): { at: string; list: LayIdea[] } {
  try {
    const saved = JSON.parse(db.getSetting(FOUND_KEY) ?? "null") as { at: string; list: LayIdea[] } | null;
    if (!force && saved && now.getTime() - Date.parse(saved.at) < SIX_HOURS) return saved;
  } catch {
    // work it out again
  }
  const fresh = { at: now.toISOString(), list: findLayIdeas(db) };
  db.setSetting(FOUND_KEY, JSON.stringify(fresh));
  return fresh;
}

const TOLD_KEY = "lay_ideas_told";

/**
 * Hourly (owner, 29 Nov 2026: "auto watch strategies, not ask me to watch them"): every lay idea not already laid is laid
 * at once, in Sim at a £2 liability, as watching one by hand did. Each is remembered once laid, so one stopped by hand
 * (LAY page) isn't laid again. Real money stays the owner's switch. `ideas`: found on the report worker
 * (autoWatchLayIdeasOffThread); without them, the saved ones (worked out here when 6+ hours old). Returns the headers laid.
 */
export function autoWatchLayIdeas(db: EngineDb, now = new Date(), ideas?: LayIdea[]): string[] {
  const groups = layGroups(db);
  const laid = new Set(groups.filter((g) => g.lays).map((g) => `${g.lays}#${[...(g.rule ?? [])].sort().join("+")}`));
  const whole = new Set(groups.filter((g) => g.whole && g.lays).map((g) => g.lays!));
  let told: string[] = [];
  try {
    told = JSON.parse(db.getSetting(TOLD_KEY) ?? "[]") as string[];
  } catch {
    told = [];
  }
  const added: string[] = [];
  const newlyTold: string[] = [];
  for (const i of ideas ?? layIdeas(db, now).list) {
    const id = `${i.strategyKey}#${[...i.rule].sort().join("+")}`;
    if (told.includes(id) || whole.has(i.strategyKey) || laid.has(id)) continue;
    newlyTold.push(id);
    try {
      const why = `Found by the lay finder and laid by itself: ${Math.round(i.laidRoi * 1000) / 10}% per £1 of liability laid over ${i.n} picks, in profit in both halves.`;
      added.push(watchLayGroup(db, i.strategyKey, i.source, i.rule, why, now).header);
    } catch (err) {
      log.warn(`Lay finder: couldn't lay ${i.label} for ${i.strategy}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (newlyTold.length > 0) db.setSetting(TOLD_KEY, JSON.stringify([...told, ...newlyTold].slice(-2000)));
  // Not worked out again here: the LAY page leaves out ideas already laid (http.ts layReport). Doing it here read every
  // settled pick a second time on the engine's thread (7.8 s with the first search, 29 Nov 2026).
  return added;
}

/**
 * The hourly lay ideas, found on the report worker (finding them reads every settled pick: 2.5 s and more on the
 * engine's thread) and laid here; the page's list is kept fresh by it. Without the worker, as autoWatchLayIdeas does it.
 * Never throws.
 */
export async function autoWatchLayIdeasOffThread(db: EngineDb, now = new Date()): Promise<string[]> {
  try {
    if (!reportWorkerReady()) return autoWatchLayIdeas(db, now);
    const { list } = (await workerReport("lay-find", [], db.resultsVersion())) as unknown as { list: LayIdea[] };
    db.setSetting(FOUND_KEY, JSON.stringify({ at: now.toISOString(), list }));
    return autoWatchLayIdeas(db, now, list);
  } catch (err) {
    log.warn(`Lay ideas failed (they run again within the hour): ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}
