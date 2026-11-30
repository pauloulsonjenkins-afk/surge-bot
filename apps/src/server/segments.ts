/**
 * GOLDEN: slices of a strategy being watched, a part of its alerts that may be worth more than the rest. Each is
 * counted from its start date only, so the matches that suggested it can't also confirm it. Nothing is bet differently
 * unless the admin sets the slice's own betting (Sending settings segmentBets, "Bet it separately").
 *
 * Status (golden.ts): a candidate until it has 50 priced picks since its start; then Golden if it's making +3% or more
 * per £1 and beating the rest of its strategy, otherwise "not holding up".
 *
 * Built in (found by hand):
 *   Second Pour (Favourite pressure 2nd half), 18 Oct 2026: 0-0, or the pre-match favourite with 2x the opponent's
 *     dangerous attacks. Over its first 80 bets these won 85% (+26.8% per £1); the rest about half, losing.
 *   Wake-up Call (Time to fight), 20 Oct 2026: the sides 2+ goals apart. +6.2% over 265 bets; one-goal games -9.1% (732).
 *   Comeback Roast (Losing team pushing hard), 20 Oct 2026: the home side one goal down. +3.4% (128); the rest -14.6% (175).
 * Found by the Golden finder (golden.ts) and watched by the admin: kept in the "custom_segments" setting, as a rule of
 * FEATURES that must all be true.
 */

/** What a slice can see of the alert when it fired. */
export interface AlertFacts {
  goalsHome: number | null;
  goalsAway: number | null;
  /** Every "Label: a - b" stat in the alert (e.g. "Dangerous Attacks"). */
  stats: Record<string, [number, number]>;
  preMatch1x2: [number, number, number] | null;
  live1x2: [number, number, number] | null;
  /** The alert's minute (null for pre-match alerts). */
  minute?: number | null;
  /** The league's country, from the alert's flag (null for international competitions or when unknown). */
  country?: string | null;
  /** The alert's own price for its bet (the Over price of its line), when it has one. */
  price?: number | null;
  /** Minutes since the last goal; with no goal yet, the minute itself. */
  sinceGoal?: number | null;
  /** A youth, women's or reserves match (from the league and team names). */
  youth?: boolean | null;
  /** The UK hour (0-23) the alert fired. */
  ukHour?: number | null;
  /** The league, as leagueIdentity keys it (storage/engine-db.ts), for slices of one league (null when unknown). */
  leagueKey?: string | null;
}

const ukHourFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" });
/** The UK hour (0-23) at an instant, or null for a time that doesn't read. */
export function ukHourOf(iso: string | null | undefined): number | null {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return null;
  const h = Number(ukHourFormat.format(new Date(t)));
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : null;
}

/** The extra facts (price, time since the last goal, youth, the UK hour) from a parsed alert, for pickFacts and the stored results. */
export function extraFacts(a: {
  lastGoal?: string | null;
  minute?: number | null;
  targetLine?: number | null;
  odds?: { over?: number | null; overUnderLine?: number | null } | null;
  competition?: string | null;
  home?: string | null;
  away?: string | null;
  /** When the alert fired (ISO). */
  alertAt?: string | null;
}): Pick<AlertFacts, "price" | "sinceGoal" | "youth" | "ukHour"> {
  const over = a.odds?.over ?? null;
  const price = over !== null && over > 1 && a.targetLine != null && a.odds?.overUnderLine === a.targetLine ? over : null;
  const ago = /\((\d+) minutes? ago\)/.exec(a.lastGoal ?? "");
  const sinceGoal = ago ? Number(ago[1]) : /^none$/i.test((a.lastGoal ?? "").trim()) && a.minute != null ? a.minute : null;
  const names = `${a.competition ?? ""} ${a.home ?? ""} ${a.away ?? ""}`;
  const youth = names.trim() ? /\(W\)|women|\bU(1[6-9]|2[0-3])\b|youth|reserves?\b|\(Res\)/i.test(names) : null;
  return { price, sinceGoal, youth, ukHour: ukHourOf(a.alertAt) };
}

export interface Segment {
  id: string;
  /** Shown everywhere ("Golden: ..."), without the start date. */
  label: string;
  /** Counted from here only. */
  since: string;
  /** True when the alert is in the slice. */
  test: (f: AlertFacts) => boolean;
  /** For a slice made of FEATURES (all found by the finder, and the simple built-in ones): its rule, for matching. */
  rule?: RuleItem[];
  /** Added from the Golden finder (can be stopped); built-in ones can't. */
  custom?: boolean;
  /** Added by the finder itself, watched quietly with no notification until it proves itself (golden.ts). */
  auto?: boolean;
}

/** The pre-match favourite (the live price when the alert has no pre-match one), or null. */
function favourite(f: AlertFacts): "home" | "away" | null {
  const o = f.preMatch1x2 ?? f.live1x2;
  if (!o || !(o[0] > 1) || !(o[2] > 1) || o[0] === o[2]) return null;
  return o[0] < o[2] ? "home" : "away";
}
const diff = (f: AlertFacts) => (f.goalsHome === null || f.goalsAway === null ? null : f.goalsHome - f.goalsAway);
const total = (f: AlertFacts) => (f.goalsHome === null || f.goalsAway === null ? null : f.goalsHome + f.goalsAway);
/** The favourite's stat and the other side's, or null. */
function favStat(f: AlertFacts, name: string): [number, number] | null {
  const fav = favourite(f);
  const s = f.stats[name];
  if (!fav || !s) return null;
  return fav === "home" ? [s[0], s[1]] : [s[1], s[0]];
}
/** Goals the favourite is ahead by (negative = behind), or null. */
function favLead(f: AlertFacts): number | null {
  const d = diff(f);
  const fav = favourite(f);
  return d === null || !fav ? null : fav === "home" ? d : -d;
}

/**
 * The alert stats the FEATURES below read: the only ones kept with each settled pick in memory (engine-db.ts
 * listResultsForWinLoss). Each alert carries many more; keeping them all, in the engine's copy and the report worker's,
 * cost memory the 1 GB container hasn't got (29 Nov 2026). A feature reading another stat must add it here.
 */
export const FACT_STATS = ["Dangerous Attacks", "Momentum", "Shots On Target", "Red Cards", "xG"] as const;

/** Just the FACT_STATS from an alert's stats. */
export function factStats(stats: unknown): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  if (!stats || typeof stats !== "object") return out;
  for (const k of FACT_STATS) {
    const v = (stats as Record<string, unknown>)[k];
    if (Array.isArray(v) && v.length === 2) out[k] = v as [number, number];
  }
  return out;
}

/** The building blocks the Golden finder combines (two at most, from different groups). */
export const FEATURES = {
  score00: { group: "score", label: "0-0", test: (f: AlertFacts) => total(f) === 0 },
  apart1: { group: "score", label: "1 goal apart", test: (f: AlertFacts) => Math.abs(diff(f) ?? 99) === 1 },
  apart2: { group: "score", label: "2+ goals apart", test: (f: AlertFacts) => Math.abs(diff(f) ?? -1) >= 2 },
  homeDown1: { group: "score", label: "home team 1 down", test: (f: AlertFacts) => diff(f) === -1 },
  awayDown1: { group: "score", label: "away team 1 down", test: (f: AlertFacts) => diff(f) === 1 },
  favAhead: { group: "favourite", label: "favourite ahead", test: (f: AlertFacts) => (favLead(f) ?? 0) > 0 },
  favLevel: { group: "favourite", label: "favourite level", test: (f: AlertFacts) => favLead(f) === 0 },
  favBehind: { group: "favourite", label: "favourite behind", test: (f: AlertFacts) => (favLead(f) ?? 0) < 0 },
  goals01: { group: "goals", label: "0-1 goals so far", test: (f: AlertFacts) => (total(f) ?? 99) <= 1 },
  goals23: { group: "goals", label: "2-3 goals so far", test: (f: AlertFacts) => [2, 3].includes(total(f) ?? -1) },
  goals4: { group: "goals", label: "4+ goals so far", test: (f: AlertFacts) => (total(f) ?? -1) >= 4 },
  min0to44: { group: "minute", label: "before 45'", test: (f: AlertFacts) => f.minute != null && f.minute < 45 },
  min45to59: { group: "minute", label: "45-59'", test: (f: AlertFacts) => f.minute != null && f.minute >= 45 && f.minute < 60 },
  min60to69: { group: "minute", label: "60-69'", test: (f: AlertFacts) => f.minute != null && f.minute >= 60 && f.minute < 70 },
  min70: { group: "minute", label: "70'+", test: (f: AlertFacts) => f.minute != null && f.minute >= 70 },
  favDa2x: {
    group: "pressure",
    label: "favourite with 2× the dangerous attacks",
    test: (f: AlertFacts) => {
      const s = favStat(f, "Dangerous Attacks");
      return !!s && s[0] >= 2 * Math.max(1, s[1]);
    },
  },
  favMomentum70: { group: "pressure", label: "favourite's momentum 70+", test: (f: AlertFacts) => (favStat(f, "Momentum")?.[0] ?? 0) >= 70 },
  favShots3: {
    group: "pressure",
    label: "favourite 3+ more shots on target",
    test: (f: AlertFacts) => {
      const s = favStat(f, "Shots On Target");
      return !!s && s[0] - s[1] >= 3;
    },
  },
  strongFav: {
    group: "price",
    label: "strong favourite (1.60 or shorter pre-match)",
    test: (f: AlertFacts) => {
      const o = f.preMatch1x2;
      return !!o && Math.min(o[0], o[2]) <= 1.6;
    },
  },
  closeMatch: {
    group: "price",
    label: "close match (both over 2.20 pre-match)",
    test: (f: AlertFacts) => {
      const o = f.preMatch1x2;
      return !!o && Math.min(o[0], o[2]) > 2.2;
    },
  },
  // The alert's own price for its bet (added 23 Oct 2026: under 1.30 was break-even for several strategies).
  priceUnder130: { group: "odds", label: "priced under 1.30", test: (f: AlertFacts) => f.price != null && f.price < 1.3 },
  price130to149: { group: "odds", label: "priced 1.30-1.49", test: (f: AlertFacts) => f.price != null && f.price >= 1.3 && f.price < 1.5 },
  price150to179: { group: "odds", label: "priced 1.50-1.79", test: (f: AlertFacts) => f.price != null && f.price >= 1.5 && f.price < 1.8 },
  price180plus: { group: "odds", label: "priced 1.80+", test: (f: AlertFacts) => f.price != null && f.price >= 1.8 },
  goalLast10: { group: "lastGoal", label: "a goal in the last 10 minutes", test: (f: AlertFacts) => f.sinceGoal != null && f.sinceGoal <= 10 },
  quiet20: { group: "lastGoal", label: "no goal for 20+ minutes", test: (f: AlertFacts) => f.sinceGoal != null && f.sinceGoal >= 20 },
  redCard: { group: "cards", label: "a red card", test: (f: AlertFacts) => !!f.stats["Red Cards"] && f.stats["Red Cards"][0] + f.stats["Red Cards"][1] > 0 },
  xgHigh: { group: "xg", label: "xG 1.5+ in total", test: (f: AlertFacts) => !!f.stats["xG"] && f.stats["xG"][0] + f.stats["xG"][1] >= 1.5 },
  xgLow: { group: "xg", label: "xG under 0.8 in total", test: (f: AlertFacts) => !!f.stats["xG"] && f.stats["xG"][0] + f.stats["xG"][1] < 0.8 },
  // The home side 0.3+ ahead on xG (owner, 30 Nov 2026, from a GoalSignal recipe: back the home side at 0-0 before 70' at
  // 1.35-2.19 with a home xG lead of 0.3+). Matched odds home, which backs the home side at 0-0, returned -4.4% over 2,616
  // picks, but +5.4% over the 94 with this lead (63% won at 1.72); -2.4% without it. Tried by the finder like any feature.
  homeXgLead: { group: "xgLead", label: "home 0.3+ ahead on xG", test: (f: AlertFacts) => !!f.stats["xG"] && f.stats["xG"][0] - f.stats["xG"][1] >= 0.3 },
  // The UK time the alert fired (owner, 28 Nov 2026). Next-goal picks at 45-59' made +7.2% per £1 from 16:00 (796 picks,
  // profitable in 7 of 9 weeks; the real Betfair bets +17% over 189) and lost 8.0% before 16:00 (674, losing in 8 of 9 weeks),
  // in Europe and the Americas alike. Found by searching the whole record, so the finder tests it like any other feature.
  uk16to22: { group: "time", label: "16:00-22:59 UK", test: (f: AlertFacts) => f.ukHour != null && f.ukHour >= 16 && f.ukHour <= 22 },
  // The rest of the UK day, tried only with a country or league (owner, 29 Nov 2026: "time within that league"): a
  // league's matches cluster at its own hours, so a window is worth trying there, but across whole strategies these
  // would only add more chances for luck to look like skill.
  ukNight: { group: "time", label: "23:00-05:59 UK", placeOnly: true, test: (f: AlertFacts) => f.ukHour != null && (f.ukHour >= 23 || f.ukHour <= 5) },
  ukMorning: { group: "time", label: "06:00-11:59 UK", placeOnly: true, test: (f: AlertFacts) => f.ukHour != null && f.ukHour >= 6 && f.ukHour <= 11 },
  ukAfternoon: { group: "time", label: "12:00-15:59 UK", placeOnly: true, test: (f: AlertFacts) => f.ukHour != null && f.ukHour >= 12 && f.ukHour <= 15 },
  youthWomen: { group: "players", label: "youth, women's or reserves", test: (f: AlertFacts) => f.youth === true },
  seniorMen: { group: "players", label: "senior men's", test: (f: AlertFacts) => f.youth === false },
  // Added by hand only (the finder doesn't try it): next-goal picks there lost heavily in both halves of the record
  // to 22 Oct 2026 (Japan -28.7% over 60, Brazil -23.7% over 60).
  notJapanBrazil: { group: "league", label: "not Japan or Brazil", manual: true, test: (f: AlertFacts) => !/^(japan|brazil)$/i.test((f.country ?? "").trim()) },
  // Added by hand only, for the slices from the 28 Oct 2026 strategy review (every alert to then, at 1 unit at the alert's
  // own price, profitable in both the older and newer half): Blistering Momentum before 70' with 0-2 goals (141, +5.4%),
  // Losing team pushing hard priced 2.10+ (70, +10.1%), Dominant momentum 0-0 before 60' priced under 1.50 (328, +1.7%),
  // Action-packed before 70' (74, +4.0%). Manual so the finder doesn't add them to the many combinations it tries.
  before60: { group: "minute", label: "before 60'", manual: true, test: (f: AlertFacts) => f.minute != null && f.minute < 60 },
  before70: { group: "minute", label: "before 70'", manual: true, test: (f: AlertFacts) => f.minute != null && f.minute < 70 },
  goals02: { group: "goals", label: "0-2 goals so far", manual: true, test: (f: AlertFacts) => (total(f) ?? 99) <= 2 },
  priceUnder150: { group: "odds", label: "priced under 1.50", manual: true, test: (f: AlertFacts) => f.price != null && f.price < 1.5 },
  price210plus: { group: "odds", label: "priced 2.10+", manual: true, test: (f: AlertFacts) => f.price != null && f.price >= 2.1 },
} as const;
export type Feature = keyof typeof FEATURES;

/** Features the finder tries across a whole strategy (not those added by hand, nor those kept for places). */
export const finderFeatures = (): Feature[] => (Object.keys(FEATURES) as Feature[]).filter((f) => !("manual" in FEATURES[f]) && !("placeOnly" in FEATURES[f]));

/**
 * PLACES (owner, 29 Nov 2026: "identify opportunity by leagues AND time within that league"). A rule may hold one place:
 *   "country:<country>"            the league's country, as the alert's flag gives it (AlertFacts.country);
 *   "league:<country>|<league>"    one league, as named on the Leagues page; matched on leagueIdentity's key.
 * The finder builds these only for places where a strategy has enough picks (golden.ts findGolden).
 */
export type PlaceRule = `country:${string}` | `league:${string}`;
/** One part of a slice's rule: a feature, or a place. */
export type RuleItem = Feature | PlaceRule;

export const isPlaceRule = (r: string): r is PlaceRule => /^(country|league):./.test(r);
export const isRuleItem = (r: unknown): r is RuleItem => typeof r === "string" && r.length <= 160 && (r in FEATURES || isPlaceRule(r));

/** The rule part for a country. */
export const countryRule = (country: string): PlaceRule => `country:${country.trim()}`;
/** The rule part for a league, from leagueIdentity's names. */
export const leagueRule = (country: string | null, league: string): PlaceRule => `league:${(country ?? "").trim()}|${league.trim()}`;

/** A league rule's country and league names. */
function leagueNames(r: PlaceRule): { country: string | null; league: string } {
  const body = r.slice("league:".length);
  const bar = body.indexOf("|");
  return bar < 0 ? { country: null, league: body } : { country: body.slice(0, bar) || null, league: body.slice(bar + 1) };
}

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/** How a place reads in a slice's name: "in Japan", "in J-League (Japan)". */
function placeLabel(r: PlaceRule): string {
  if (r.startsWith("country:")) return `in ${r.slice("country:".length)}`;
  const { country, league } = leagueNames(r);
  return country ? `in ${league} (${country})` : `in ${league}`;
}

/** "Golden: 0-0, favourite's momentum 70+" from a rule. */
export function ruleLabel(rule: RuleItem[]): string {
  return `Golden: ${rule.map((r) => (isPlaceRule(r) ? placeLabel(r) : FEATURES[r].label)).join(", ")}`;
}

/**
 * One part of a league's key (storage/engine-db.ts leagueIdentity, which uses this): accents and anything but letters
 * and digits dropped, lower case. Here so a league rule is keyed exactly as the facts' leagueKey is.
 */
export function leagueKeyPart(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function itemTest(r: RuleItem): (f: AlertFacts) => boolean {
  if (r.startsWith("country:")) {
    const c = norm(r.slice("country:".length));
    return (f) => norm(f.country) === c;
  }
  if (r.startsWith("league:")) {
    const { country, league } = leagueNames(r as PlaceRule);
    const key = `${leagueKeyPart(country ?? "")}|${leagueKeyPart(league)}`;
    return (f) => f.leagueKey != null && f.leagueKey === key;
  }
  return FEATURES[r as Feature].test;
}
export function ruleTest(rule: RuleItem[]): (f: AlertFacts) => boolean {
  const tests = rule.map(itemTest);
  return (f) => tests.every((t) => t(f));
}

/** Built-in slices, keyed by lower-case strategy name. */
export const SEGMENTS: Record<string, Segment[]> = {
  "time to fight": [{ id: "two-apart", label: "Golden: 2+ goals apart", since: "2026-10-20T00:00:00.000Z", rule: ["apart2"], test: ruleTest(["apart2"]) }],
  "losing team pushing hard": [
    { id: "home-one-down", label: "Golden: home team 1 down", since: "2026-10-20T00:00:00.000Z", rule: ["homeDown1"], test: ruleTest(["homeDown1"]) },
  ],
  "favourite pressure 2nd half": [
    {
      id: "golden",
      label: "Golden: 0-0, or favourite with 2× the dangerous attacks",
      since: "2026-10-18T12:00:00.000Z",
      test: (f) => FEATURES.score00.test(f) || FEATURES.favDa2x.test(f),
    },
  ],
};

/** A slice added from the Golden finder (stored in the "custom_segments" setting). */
export interface CustomSegment {
  strategyKey: string;
  id: string;
  rule: RuleItem[];
  since: string;
  /** Added by the finder itself (golden.ts), not by the admin tapping "Watch it". */
  auto?: boolean;
}

let custom: CustomSegment[] = [];

/** Replaces the watched custom slices (loaded at start-up and after each change, golden.ts). */
export function setCustomSegments(list: CustomSegment[]): void {
  custom = list.filter((c) => Array.isArray(c.rule) && c.rule.length > 0 && c.rule.every(isRuleItem));
}

/** Every slice watched for a strategy: built-in first, then the ones added from the finder. */
export function segmentsOf(strategyKey: string): Segment[] {
  const own = custom
    .filter((c) => c.strategyKey === strategyKey)
    .map((c): Segment => ({ id: c.id, label: ruleLabel(c.rule), since: c.since, rule: c.rule, test: ruleTest(c.rule), custom: true, auto: c.auto === true }));
  return [...(SEGMENTS[strategyKey] ?? []), ...own];
}
