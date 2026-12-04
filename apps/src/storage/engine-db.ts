/**
 * The engine's SQLite file: one file, no database server.
 *
 * Tables:
 *   inplayguru_webhooks  every verified webhook, stored exactly as received
 *   trade_log            the trade log (one row per TradeLogSink entry)
 *   settings             small key/value store (currently the "sending" options)
 *   schedule_fixtures    the day's matches from API-Football, for the Schedule tab
 *                        (today and tomorrow, refreshed each morning at 06:00 UK)
 *   live_picks           one row per Telegram alert, parsed into fields. Keyed by
 *                        (chat_id, message_id) so that when Telegram EDITS the
 *                        alert after full time, the same row is updated with the
 *                        result instead of a duplicate being added. The Dashboard,
 *                        Trade Log and Strategies pages are all computed from it.
 *   horse_bets           the admin's daily horse racing bets (NAP, Next best, 3rd, 4th), entered by hand on the
 *                        Horses page; one row per day and choice (see server/horses.ts)
 *   betfair_bets         settled bets imported from the betting software's bet history, each linked to the
 *                        pick it was placed for (see betfair/reconcile.ts). Keyed by the bet id, so importing
 *                        the same history twice changes nothing.
 *
 * The file lives on the container's disk, which DigitalOcean wipes on every
 * redeploy or restart. BackupScheduler copies it to your Space after each
 * change, and startup restores it from there (see spaces-sync.ts).
 */
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { leagueCountryFromText, type ParsedAlert } from "../inplayguru/parse-alert";
import { extraFacts, factStats, leagueKeyPart } from "../server/segments";
import type { ScheduleFixture } from "../fixtures/api-football";
import type { SimRecord } from "../server/pricing";
import type { HorseBet, HorseDay, HorseSuggestion } from "../server/horses";
import type { BetfairCompetition } from "../betfair/competitions";

const sharedStrings = new Map<string, string>();
/**
 * One copy of a string seen many times (strategy, market, league and country names in the kept settled picks): each row
 * read from SQLite otherwise gets its own copy, thousands of times over, in the engine's memory and the worker's.
 */
function shared<T extends string | null>(s: T): T {
  if (s === null) return s;
  const hit = sharedStrings.get(s);
  if (hit !== undefined) return hit as T;
  if (sharedStrings.size < 20_000) sharedStrings.set(s, s);
  return s;
}

/** A change SQLite refused because the database is read-only: during a deploy's hand-over, see EngineDb.setReadOnly. */
export function isReadOnlyError(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "SQLITE_READONLY";
}

export interface CapturedWebhook {
  receivedAt: string;
  bodySha256: string;
  contentType: string | null;
  signatureVerified: boolean;
  body: string;
}

export interface StoredWebhook extends CapturedWebhook {
  id: number;
}

/** What a pick is to be bet as, when direct betting first takes it. */
export interface DirectBetInfo {
  strategy: string;
  eventName: string;
  marketType: string;
  selectionName: string;
  stake: number;
  minPrice: number | null;
}

/**
 * Direct betting's record of one pick (betfair/direct.ts). States: waiting (for a price or an open market), placing
 * (order sent, answer not known yet), placed, shadow (Shadow mode: what it would have done), skipped, failed.
 */
export interface DirectBet extends DirectBetInfo {
  pickId: number;
  mode: "shadow" | "live";
  state: "waiting" | "placing" | "placed" | "shadow" | "skipped" | "failed";
  createdAt: string;
  updatedAt: string;
  marketId: string | null;
  selectionId: number | null;
  price: number | null;
  bestLay: number | null;
  askPrice: number | null;
  overround: number | null;
  betId: string | null;
  sizeMatched: number | null;
  avgPrice: number | null;
  cancelled: number | null;
  reason: string | null;
  attempts: number;
  /** Times the admin retried it by hand (Live: Retry bet). Each retry places under its own order reference. */
  retries: number;
}

interface DirectBetRow {
  pick_id: number;
  mode: string;
  state: string;
  created_at: string;
  updated_at: string;
  strategy: string | null;
  event_name: string | null;
  market_type: string | null;
  selection_name: string | null;
  market_id: string | null;
  selection_id: number | null;
  stake: number | null;
  min_price: number | null;
  price: number | null;
  best_lay: number | null;
  ask_price?: number | null;
  overround: number | null;
  bet_id: string | null;
  size_matched: number | null;
  avg_price: number | null;
  cancelled: number | null;
  reason: string | null;
  attempts: number;
  retries?: number | null;
}

function toDirectBet(r: DirectBetRow): DirectBet {
  return {
    pickId: r.pick_id,
    mode: r.mode === "live" ? "live" : "shadow",
    state: r.state as DirectBet["state"],
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    strategy: r.strategy ?? "",
    eventName: r.event_name ?? "",
    marketType: r.market_type ?? "",
    selectionName: r.selection_name ?? "",
    stake: r.stake ?? 0,
    minPrice: r.min_price,
    marketId: r.market_id,
    selectionId: r.selection_id,
    price: r.price,
    bestLay: r.best_lay,
    askPrice: r.ask_price ?? null,
    overround: r.overround,
    betId: r.bet_id,
    sizeMatched: r.size_matched,
    avgPrice: r.avg_price,
    cancelled: r.cancelled,
    reason: r.reason,
    attempts: r.attempts,
    retries: r.retries ?? 0,
  };
}

/** Hit-rate figures for the Dashboard and Strategies pages. Results come from the alert's own Hit/Miss marker. */
interface HitRateRow {
  label: string;
  alerts: number;
  hits: number;
  misses: number;
  /** Percent 0-100, or null until at least one alert has settled. */
  hitRate: number | null;
}

interface StrategyStats extends HitRateRow {
  market: string | null;
  lastAlertAt: string;
}

interface DailyStats {
  /** YYYY-MM-DD, UK date. */
  date: string;
  hits: number;
  misses: number;
  hitRate: number | null;
}

export interface HitRateStats {
  /** Window in days, or null for all time. */
  days: number | null;
  totals: {
    alerts: number;
    hits: number;
    misses: number;
    /** Alerts still waiting for their result. */
    pending: number;
    /** Alerts that could not be mapped to a market or failed a check. */
    needsReview: number;
    hitRate: number | null;
  };
  byStrategy: StrategyStats[];
  byLeague: HitRateRow[];
  /** Hit rate by the match minute the alert fired at, in fixed order. */
  byMinute: HitRateRow[];
  daily: DailyStats[];
}

function rate(hits: number, misses: number): number | null {
  const n = hits + misses;
  return n === 0 ? null : Math.round((hits / n) * 1000) / 10;
}

/** "Both Teams to Score (Favorite conceded first)" and "... (Underdog scored first)" are one strategy. */
/** The chat id Edge value picks (Best Value Cuppa) are stored under: they come from GoalBrew, not a Telegram chat. */
export const EDGE_CHAT = "edge";

/** In the alert upsert: the stored pick has a result from API-Football and the alert still brings none. */
const KEEP_FALLBACK = "live_picks.score_source IS NOT NULL AND excluded.ft_score IS NULL AND excluded.result IS NULL";

/** The match summary lines an alert's full-time edit carries, for a score from elsewhere (parsed like the real thing). */
export function withScoreSummary(rawText: string, ft: string, ht: string | null): string {
  return `${rawText}\n\n${ht ? `Half-Time Score: ${ht}\n` : ""}Full-Time Score: ${ft}`;
}

/**
 * Strategies whose bet changed: their hit/miss record on the Strategies page counts only alerts from this time, so it
 * describes the bet made now. Money figures still count every real bet. Keyed by lower-case strategy name.
 *   Pass Master 1st half: backed the favourite to WIN (Match Odds) until the change to "favourite to score again" went
 *   live on 1 Oct 2026 (commit 46bc4bf, 19:16 UK); the older alerts were re-marked under the new rule, but the real bets
 *   on them were Match Odds and lost on draws.
 */
export const RECORD_FROM: Record<string, string> = {
  // Pass Master: Match Odds until 1 Oct 2026, the favourite to score until 14 Oct, then two more goals (parse-alert.ts).
  "pass master 1st half": "2026-10-14T13:08:00.000Z",
  // Action-packed: the owner changed its InPlayGuru rules on 11 Oct 2026 (marker set 18:16 UK; its last alert before was 10 Oct).
  "action-packed": "2026-10-11T17:16:00.000Z",
  // Both Teams to Score: loosened in InPlayGuru on 11 Oct 2026 (pre-match favourite under 1.80, was 1.50 or less).
  "both teams to score": "2026-10-11T17:21:00.000Z",
  // Wake-up Call (Time to fight): the owner changed its InPlayGuru rules on 12 Oct 2026 (marker 21:00 UK).
  "time to fight": "2026-10-12T20:00:00.000Z",
  // 2nd half goals last 10 matches 2: capped at 75' in InPlayGuru on 14 Oct 2026 (its 161 alerts after 75' lost 18%).
  "2nd half goals last 10 matches 2": "2026-10-14T15:33:00.000Z",
};

function strategyLabel(raw: string): string {
  return raw.replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim() || raw;
}

/** The name a strategy is reported under (Dashboard, stats): its own name unless it was merged into another. */
function reportLabel(merges: Record<string, string>, raw: string): string {
  const own = strategyLabel(raw);
  return merges[own.toLowerCase()] ?? own;
}

const ukDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" });

/** Match-minute buckets for the "when do alerts hit" chart. Upper bound is inclusive. */
const MINUTE_BUCKETS: Array<{ label: string; max: number }> = [
  { label: "1–15'", max: 15 },
  { label: "16–30'", max: 30 },
  { label: "31–45'", max: 45 },
  { label: "46–60'", max: 60 },
  { label: "61–75'", max: 75 },
  { label: "76'+", max: Infinity },
];

/**
 * Choices made on the admin Leagues page, one entry per league. Stored as JSON in the
 * settings table. Nothing here deletes a pick: hiding and resetting only change what the
 * Dashboard counts.
 */
interface LeaguePref {
  /** Left out of the Dashboard (its list and its headline figures). */
  hidden?: boolean;
  /** ISO time of the last reset: only alerts that arrived at or after it are counted. */
  resetAt?: string;
  countryOverride?: string;
  tierOverride?: number;
  /** Its matches aren't on Betfair: new alerts are recorded but never sent to the betting software. */
  noSend?: boolean;
  /** Reviewed after many matches weren't on Betfair, and kept: it stops being flagged for review. */
  keep?: boolean;
  /** Switched off in the alerts provider's own league filter, so no more of its alerts arrive. */
  ipgDone?: boolean;
}
interface LeaguePrefs {
  leagues: Record<string, LeaguePref>;
}
const LEAGUE_PREFS_KEY = "league_prefs";

export interface LeaguePatch {
  hidden?: boolean;
  /** true = start counting again from now; false = undo a reset. */
  reset?: boolean;
  /** Empty or null clears the override. */
  country?: string | null;
  /** 1-9, or null to clear the override. */
  tier?: number | null;
  /** true = never send this league's alerts (its matches aren't on Betfair); false = send them again. */
  noSend?: boolean;
  /** true = reviewed and kept (stops being flagged); false = flag it again. */
  keep?: boolean;
  /** true = already switched off in the provider's league filter; false = still to do. */
  ipgDone?: boolean;
}

/** One league as the admin Leagues page shows it. */
export interface AdminLeagueRow {
  key: string;
  league: string;
  country: string | null;
  /** What the Dashboard currently counts (alerts since the last reset). */
  alerts: number;
  hits: number;
  misses: number;
  /** Alerts from before the last reset. Still stored, just not counted. */
  earlierAlerts: number;
  lastAlertAt: string;
  hidden: boolean;
  resetAt: string | null;
  countryOverride: string | null;
  tierOverride: number | null;
  /** Whether its alerts' matches were found on Betfair when they arrived (see betfair/exchange.ts). */
  exchange: { checked: number; on: number; nameDiffers: number; off: number; lastOffAt: string | null };
  /** Set on the Leagues page: alerts are recorded but never sent. */
  noSend: boolean;
  keep: boolean;
  ipgDone: boolean;
}

/** Who a pick's league is: the same league gets the same key however many alerts it has. */
export function leagueIdentity(competition: string | null, country: string | null): { key: string; league: string; country: string | null } {
  const cleaned = (competition ?? "").replace(/[\u{E0020}-\u{E007F}]/gu, "").trim();
  const league = stripCountryPrefix(cleaned, country) || "Unknown league";
  return { key: `${leagueKeyPart(country ?? "")}|${leagueKeyPart(league)}`, league, country };
}

/** Strategy merges chosen on the admin Strategies page: lower-case strategy name -> the name it is reported under. */
const STRATEGY_MERGES_KEY = "strategy_merges";
/** Strategies whose new alerts are ignored on arrival: lower-case name -> the name as first written. */
const IGNORED_STRATEGIES_KEY = "ignored_strategies";

/** One strategy as the admin Strategies page shows it. */
/**
 * Live or simulation. A pick is LIVE when it was actually handed to the bet feed (it has a sent time), and a
 * SIMULATION pick otherwise: the alert was recorded and settled exactly the same way, but no bet was placed.
 * It is decided per pick, not by a strategy's switch today, so switching a strategy to Live never rewrites
 * its history. "all" means both.
 */
export type PickMode = "live" | "sim" | "all";

export function parsePickMode(v: unknown): PickMode {
  return v === "live" || v === "sim" ? v : "all";
}

/**
 * A pick is live when money was actually staked on it: a Betfair bet linked to it was matched, or the admin logged on
 * Live that they placed it by hand (manual_bet). Being handed to the bet feed isn't enough, since the betting software
 * may never place it. Picks sent before any Betfair bets are known (no link, or before the first one) can't be
 * checked, so they still count as live when sent ("legacy").
 *
 * A pick that was sent but never placed is neither live nor sim: it counts under "all" only.
 */
/**
 * From when Betfair bets are known: 4 hours (how long after a pick its bet may be placed, see reconcile.ts) before the
 * first one, since the first known bet was itself placed after its pick was sent. Picks sent earlier are "legacy".
 */
const BETFAIR_FROM_SQL = "COALESCE((SELECT strftime('%Y-%m-%dT%H:%M:%fZ', MIN(COALESCE(placed_at, settled_at)), '-4 hours') FROM betfair_bets), '9999')";
const LIVE_SQL = `(manual_bet IS NOT NULL
  OR EXISTS (SELECT 1 FROM betfair_bets b WHERE b.pick_id = live_picks.id AND b.matched > 0)
  OR (sent_at IS NOT NULL AND sent_at < ${BETFAIR_FROM_SQL}))`;
/** A simulation pick: never sent and not bet by hand. */
const SIM_SQL = "(sent_at IS NULL AND manual_bet IS NULL)";

/**
 * How a settled pick was (or wasn't) bet:
 *   betfair    a Betfair bet linked to it was matched: its real stake, price and profit count
 *   manual     the admin placed it by hand and logged it on Live
 *   legacy     sent before any Betfair bets were known, so it can't be checked: priced as sent
 *   notPlaced  sent, but the betting software never placed it: no money was staked
 *   sim        never sent: a simulation pick
 */
export type Placement = "betfair" | "manual" | "legacy" | "notPlaced" | "sim";

/** True for the placements that staked real money (the "live" mode). */
export function isLivePlacement(p: Placement): boolean {
  return p === "betfair" || p === "manual" || p === "legacy";
}

/** Whether a pick with this placement belongs in a mode: live = real money, sim = never sent, all = everything. */
export function inPickMode(p: Placement, mode: PickMode): boolean {
  return mode === "all" || (mode === "live" ? isLivePlacement(p) : p === "sim");
}

/** A bet the admin placed by hand on a pick, logged on Live. */
export interface ManualBet {
  stake: number;
  /** Decimal odds taken. */
  odds: number;
  /** When it was logged. */
  at: string;
}

/** The stored Betfair events offered for a pick, or null. */
function parseCandidates(raw: unknown): Array<{ name: string; id: string }> | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return null;
    const ok = list.filter((c): c is { name: string; id: string } => !!c && typeof c.name === "string" && typeof c.id === "string");
    return ok.length > 0 ? ok : null;
  } catch {
    return null;
  }
}

function parseManualBet(raw: unknown): ManualBet | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const m = JSON.parse(raw) as Partial<ManualBet>;
    return typeof m.stake === "number" && m.stake > 0 && typeof m.odds === "number" && m.odds > 1 && typeof m.at === "string"
      ? { stake: m.stake, odds: m.odds, at: m.at }
      : null;
  } catch {
    return null;
  }
}

/** SQL condition for a mode, to add to a WHERE clause on live_picks. */
function modeSql(mode: PickMode): string {
  return mode === "live" ? ` AND ${LIVE_SQL}` : mode === "sim" ? ` AND ${SIM_SQL}` : "";
}

function parseSimRow(raw: string | null): SimRecord | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Partial<SimRecord>;
    const stake = typeof s.stake === "number" && s.stake > 0 ? s.stake : null;
    const minPrice = typeof s.minPrice === "number" && s.minPrice > 1 ? s.minPrice : null;
    const skipped = typeof s.skipped === "string" && s.skipped ? s.skipped : null;
    return { stake, minPrice, skipped: skipped ?? (stake === null ? "No stake set" : null) };
  } catch {
    return null;
  }
}

export interface AdminStrategyRow {
  label: string;
  market: string | null;
  /** Hits and misses since the "fresh start" date, split into picks that were sent (live) and not (simulation). */
  liveHits: number;
  liveMisses: number;
  simHits: number;
  simMisses: number;
  /** Every stored pick of this strategy, including ones marked "didn't actually bet". Used for the delete messages. */
  alerts: number;
  /** Stored picks since the "fresh start" date (all of them when there is none). */
  alertsSince: number;
  /** Hits and misses since the "fresh start" date. */
  hits: number;
  misses: number;
  /** Picks already handed to the bet feed. They are kept if the strategy is deleted. */
  sent: number;
  /** When the hit/miss record starts because the strategy's bet changed (RECORD_FROM), else null. */
  recordFrom: string | null;
  lastAlertAt: string;
  /** The strategy this one is reported under on the Dashboard, or null if it stands alone. */
  mergedInto: string | null;
}

/**
 * Totals for one league / strategy / minute-bucket combination, for the Dashboard's breakdown.
 * Counts only: no timestamps, ids or individual alerts, the same as the other stats.
 */
export interface PerformanceCell {
  /** Identifies the league for the admin Leagues page. */
  leagueKey: string;
  league: string;
  country: string | null;
  /** Set on the admin Leagues page; replaces the built-in country / tier for this league. */
  countryOverride: string | null;
  tierOverride: number | null;
  strategy: string;
  /** Index into MINUTE_BUCKETS (0 = 1-15', 5 = 76'+), or null when the alert had no minute. */
  bucket: number | null;
  alerts: number;
  hits: number;
  misses: number;
}

function stripCountryPrefix(league: string, country: string | null): string {
  if (!country) return league;
  const prefix = `${country.toLowerCase()} `;
  return league.toLowerCase().startsWith(prefix) && league.length > prefix.length ? league.slice(prefix.length).trim() : league;
}

/** What the Live tab reads. One per Telegram alert. */
export interface LivePick {
  id: number;
  chatId: string;
  messageId: number;
  firstSeenAt: string;
  /** When Telegram says the alert was posted. Null for alerts stored before this was recorded. */
  messageAt: string | null;
  updatedAt: string;
  strategy: string;
  market: string | null;
  selection: string | null;
  competition: string | null;
  home: string | null;
  away: string | null;
  minute: number | null;
  timerRaw: string | null;
  goalsHome: number | null;
  goalsAway: number | null;
  htScore: string | null;
  ftScore: string | null;
  /** The result in force: your amendment if there is one, otherwise the alert's own Hit/Miss. */
  result: "hit" | "miss" | null;
  /** True when the result was set by hand on the Results admin page. */
  resultOverridden: boolean;
  /** True when marked "didn't actually bet" — left out of every count, kept in the raw Picks log. */
  excluded: boolean;
  /** What the alert itself said, kept even when amended. */
  originalResult: "hit" | "miss" | null;
  /** captured = live and unsettled; settled = has a result; unmapped/flagged = must not be sent to bet. */
  status: "captured" | "settled" | "unmapped" | "flagged";
  sendable: boolean;
  /** When the pick was first handed to the bet feed, or null if it never has been. */
  sentAt: string | null;
  /** The exact feed row (as JSON) that was handed over, kept so later polls repeat it unchanged. */
  sentRowJson: string | null;
  flags: string[];
  /**
   * Whether the match was on Betfair when the alert arrived: on, nameDiffers (Betfair spells a team differently;
   * add a Match name), off (not on the exchange), or null when not checked (no Betfair link, or not yet).
   */
  exchange: "on" | "nameDiffers" | "off" | null;
  /** The Betfair event name found (for "on", Betfair's exact name, which the bet feed sends). */
  exchangeEvent: string | null;
  /** The Betfair back price of the bet the feed sends, read when the match was checked (and again while held), or null. */
  exchangeOdds: number | null;
  /** Betfair's id for the match found, or null. */
  exchangeEventId: string | null;
  /** A bet the admin placed by hand on this pick (logged on Live), or null. */
  manualBet: ManualBet | null;
  /** Whether Betfair had the exact market and selection the feed sends (null = not checked), and what was found. */
  marketCheck: "ok" | "noMarket" | "noSelection" | null;
  marketCheckDetail: string | null;
  /** When the admin cleared it from Live's "Waiting for a result" without a result, or null. */
  waitingClearedAt: string | null;
  /** Not found on Betfair: the nearest events its search returned, to choose from if a team is named differently. */
  exchangeCandidates: Array<{ name: string; id: string }> | null;
  /** The league's key on the Leagues page. */
  leagueKey: string;
  /** The full parsed alert (all stats, odds, etc.) for the detail view. */
  detail: ParsedAlert | null;
  rawText: string;
}

/** One bet from the betting software's bet history, as imported. */
export interface BetfairBet {
  betId: string;
  placedAt: string | null;
  settledAt: string | null;
  event: string;
  market: string | null;
  selection: string | null;
  /** "back" or "lay" when the export says. */
  side: string | null;
  /** The tipster / provider column, when the export has one (the bet feed's Provider is the strategy). */
  provider: string | null;
  /**
   * won / lost = settled; matched = matched but not settled yet; pending = placed, waiting to be matched;
   * unmatched = nothing matched (lapsed, cancelled); void = voided or refunded. matched and pending only come from
   * Betfair's own API (the bet history export lists settled bets).
   */
  status: "won" | "lost" | "matched" | "pending" | "unmatched" | "void";
  /** Stake asked for. */
  stake: number | null;
  /** Stake actually matched. */
  matched: number | null;
  /** Average price matched. */
  odds: number | null;
  /** Profit or loss on the bet in £, as the export gives it. */
  profit: number | null;
}

/** One website user as stored. pages is the raw JSON text; server/users.ts parses and checks it. */
export interface AppUserRow {
  id: number;
  email: string;
  name: string;
  /** Chosen at sign-up; null for accounts made before usernames existed. */
  username: string | null;
  passwordHash: string;
  pages: string;
  active: boolean;
  sessionVersion: number;
  createdAt: string;
  lastLoginAt: string | null;
}

/** Claude's per-alert second opinion (server/claude-check.ts). Advisory only: see its file header. */
export interface ClaudeVerdict {
  pickId: number;
  verdict: "stronger" | "in_line" | "weaker";
  confidence: "low" | "medium" | "high";
  note: string;
  model: string;
  checkedAt: string;
}

interface RawClaudeVerdict {
  pick_id: number;
  verdict: string;
  confidence: string;
  note: string;
  model: string;
  checked_at: string;
}

function mapClaudeVerdict(row: RawClaudeVerdict): ClaudeVerdict {
  return {
    pickId: row.pick_id,
    verdict: row.verdict === "stronger" || row.verdict === "weaker" ? row.verdict : "in_line",
    confidence: row.confidence === "low" || row.confidence === "high" ? row.confidence : "medium",
    note: row.note,
    model: row.model,
    checkedAt: row.checked_at,
  };
}

type ResultRows = ReturnType<EngineDb["readResultsForWinLoss"]>;

export class EngineDb {
  private readonly db: Database.Database;
  private readonly onChange: () => void;
  /** See resultsVersion(). */
  private resultWrites = 0;
  /**
   * Every settled pick as listResultsForWinLoss reads them (all leagues, from the first pick), in order, kept up to date
   * from settled_changes (4 Dec 2026): only the picks written since the last look are read again. `seq` is the newest
   * change already taken in; `betfairFrom` is part of every pick's figures, so when it moves everything is read again.
   */
  private settledKept: { seq: number; betfairFrom: string; rows: ResultRows } | null = null;
  /**
   * Each settled pick's figures as readResultsForWinLoss works them out, kept with every raw column they come from
   * (19 Nov 2026). Reading the rows is quick; parsing each pick's alert and working out its figures is what had grown to
   * 2.4-4.3 s on the live data, redone for every pick after every result. Now only a pick whose columns changed is.
   */
  private readonly winLossRowMemo = new Map<number, { key: string; row: unknown }>();

  constructor(path: string, onChange: () => void) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.onChange = onChange;
    // WAL lets reads carry on while a write or a backup snapshot is in progress.
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS inplayguru_webhooks (
        id                  INTEGER PRIMARY KEY AUTOINCREMENT,
        received_at         TEXT NOT NULL,
        body_sha256         TEXT NOT NULL UNIQUE,
        content_type        TEXT,
        signature_verified  INTEGER NOT NULL,
        body                TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS trade_log (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        logged_at   TEXT NOT NULL,
        entry_json  TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key    TEXT PRIMARY KEY,
        value  TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS live_picks (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id        TEXT NOT NULL,
        message_id     INTEGER NOT NULL,
        first_seen_at  TEXT NOT NULL,
        updated_at     TEXT NOT NULL,
        strategy       TEXT NOT NULL,
        market         TEXT,
        selection      TEXT,
        competition    TEXT,
        home           TEXT,
        away           TEXT,
        minute         INTEGER,
        timer_raw      TEXT,
        goals_home     INTEGER,
        goals_away     INTEGER,
        ht_score       TEXT,
        ft_score       TEXT,
        result         TEXT,
        status         TEXT NOT NULL,
        sendable       INTEGER NOT NULL,
        flags_json     TEXT NOT NULL,
        parsed_json    TEXT NOT NULL,
        raw_text       TEXT NOT NULL,
        UNIQUE (chat_id, message_id)
      );

      -- Alerts deleted with a strategy. Telegram still holds those messages, so without this note the
      -- catch-up sync (or a full-time edit) would put them straight back.
      -- Claude's per-alert second opinion (server/claude-check.ts): one row per pick, advisory only, never read
      -- by the bet feed or direct betting. Missing a row just means no verdict yet, or the check failed quietly.
      CREATE TABLE IF NOT EXISTS claude_verdicts (
        pick_id     INTEGER PRIMARY KEY,
        verdict     TEXT NOT NULL,
        confidence  TEXT NOT NULL,
        note        TEXT NOT NULL,
        model       TEXT NOT NULL,
        checked_at  TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS deleted_picks (
        chat_id     TEXT NOT NULL,
        message_id  INTEGER NOT NULL,
        deleted_at  TEXT NOT NULL,
        PRIMARY KEY (chat_id, message_id)
      );

      CREATE TABLE IF NOT EXISTS schedule_fixtures (
        uk_date      TEXT NOT NULL,
        fixture_id   INTEGER NOT NULL,
        kickoff      TEXT NOT NULL,
        kickoff_ts   INTEGER NOT NULL,
        status       TEXT NOT NULL,
        status_long  TEXT NOT NULL,
        league_id    INTEGER NOT NULL,
        league       TEXT NOT NULL,
        country      TEXT NOT NULL,
        round        TEXT,
        home         TEXT NOT NULL,
        away         TEXT NOT NULL,
        venue        TEXT,
        pulled_at    TEXT NOT NULL,
        PRIMARY KEY (uk_date, fixture_id)
      );

      -- Real bets from the betting software's bet history export (see betfair/reconcile.ts).
      CREATE TABLE IF NOT EXISTS betfair_bets (
        bet_id        TEXT PRIMARY KEY,
        placed_at     TEXT,
        settled_at    TEXT,
        event         TEXT NOT NULL,
        market        TEXT,
        selection     TEXT,
        side          TEXT,
        provider      TEXT,
        status        TEXT NOT NULL,
        stake         REAL,
        matched       REAL,
        odds          REAL,
        profit        REAL,
        pick_id       INTEGER,
        imported_at   TEXT NOT NULL
      );

      -- Daily horse racing bets entered on the admin Horses page (server/horses.ts). One per day and choice.
      CREATE TABLE IF NOT EXISTS horse_bets (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        day         TEXT NOT NULL,
        rank        INTEGER NOT NULL,
        horse       TEXT,
        stake       REAL NOT NULL,
        odds        REAL NOT NULL,
        odds_text   TEXT NOT NULL,
        bet_type    TEXT NOT NULL DEFAULT 'win',
        ew_fraction INTEGER,
        ew_places   INTEGER,
        result      TEXT NOT NULL DEFAULT 'pending',
        updated_at  TEXT NOT NULL,
        UNIQUE (day, rank)
      );

      -- A day's extra bets on its horse selections: the EW Yankee's unit stake (server/horses.ts).
      CREATE TABLE IF NOT EXISTS horse_days (
        day           TEXT PRIMARY KEY,
        yankee_stake  REAL
      );

      -- Picks fetched from a tipster site by tools/horse-import. Only suggestions: they fill the Horses page's form for the
      -- admin to check and change; the bet itself (stake, odds) is saved by hand into horse_bets. One per day and choice.
      CREATE TABLE IF NOT EXISTS horse_suggestions (
        day         TEXT NOT NULL,
        rank        INTEGER NOT NULL,
        horse       TEXT NOT NULL,
        course      TEXT,
        race_time   TEXT,
        odds_text   TEXT,
        bet_type    TEXT,
        ew_places   INTEGER,
        points      TEXT,
        source      TEXT,
        imported_at TEXT NOT NULL,
        PRIMARY KEY (day, rank)
      );

      -- Every pick the importer has fetched, kept for good (horse_suggestions above is cleared after a week). A re-run for the
      -- same day replaces that day's rows. The Horses log page shows these beside the bets actually placed.
      CREATE TABLE IF NOT EXISTS horse_tip_log (
        day         TEXT NOT NULL,
        rank        INTEGER NOT NULL,
        horse       TEXT NOT NULL,
        course      TEXT,
        race_time   TEXT,
        odds_text   TEXT,
        bet_type    TEXT,
        ew_places   INTEGER,
        source      TEXT,
        imported_at TEXT NOT NULL,
        PRIMARY KEY (day, rank)
      );

      -- What became of each tipped horse, from Betfair's published starting-price files (server/horse-bsp.ts): won, lost or
      -- not found, its win starting price (bsp) and, for each-way tips, whether it placed and the place starting price.
      CREATE TABLE IF NOT EXISTS horse_tip_results (
        day        TEXT NOT NULL,
        rank       INTEGER NOT NULL,
        result     TEXT NOT NULL,
        bsp        REAL,
        placed     INTEGER,
        place_bsp  REAL,
        source     TEXT NOT NULL,
        checked_at TEXT NOT NULL,
        PRIMARY KEY (day, rank)
      );
      -- Clash choice, Sim only (inplayguru/clash-choice.ts): a pick held back because it would cancel a Live bet on the
      -- same match, and which side the chooser would have placed (filled in later by server/clash-choices.ts). Bets are
      -- never changed by it: it is a record to judge the chooser against results before it is trusted.
      CREATE TABLE IF NOT EXISTS clash_choices (
        pick_id    INTEGER PRIMARY KEY,
        against_id INTEGER NOT NULL,
        pick_side  TEXT NOT NULL,
        seen_at    TEXT NOT NULL,
        side       TEXT,
        reason     TEXT,
        chosen_at  TEXT
      );
      -- Price check (betfair/price-check.ts): the price of a pick's bet read again a little later (2 and 5 minutes after
      -- an in-play alert, or at kick-off for a pre-match one), to see whether the strategy beats the market's later price.
      CREATE TABLE IF NOT EXISTS pick_price_checks (
        pick_id   INTEGER NOT NULL,
        kind      TEXT NOT NULL,
        strategy  TEXT NOT NULL,
        entry     REAL NOT NULL,
        later     REAL,
        at        TEXT NOT NULL,
        PRIMARY KEY (pick_id, kind)
      );

      -- Edge (edge/edge.ts): the pre-match insight card for each upcoming fixture, worked out a few times a day and
      -- read by the Members Fixtures page. Read-only for betting: nothing here is used to bet.
      CREATE TABLE IF NOT EXISTS edge_cards (
        fixture_key TEXT PRIMARY KEY,
        kickoff     TEXT NOT NULL,
        card_json   TEXT NOT NULL
      );

      -- Every notification sent to the admin (server/push.ts), for the Notifications page; 60 days kept.
      CREATE TABLE IF NOT EXISTS push_log (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        at       TEXT NOT NULL,
        title    TEXT NOT NULL,
        body     TEXT NOT NULL,
        url      TEXT,
        reached  INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS push_log_at ON push_log (at);

      -- Devices (browsers, or the installed app) that get the admin's push notifications (server/push.ts).
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint      TEXT PRIMARY KEY,
        keys_json     TEXT NOT NULL,
        label         TEXT,
        created_at    TEXT NOT NULL
      );

      -- Football competitions Betfair has listed, kept as they're seen (betfair/competitions.ts), for the Leagues
      -- page's Betfair coverage check. Betfair only lists a competition while it has matches, hence last_seen.
      CREATE TABLE IF NOT EXISTS betfair_competitions (
        id            TEXT PRIMARY KEY,
        name          TEXT NOT NULL,
        region        TEXT,
        market_count  INTEGER NOT NULL DEFAULT 0,
        first_seen    TEXT NOT NULL,
        last_seen     TEXT NOT NULL
      );

      -- Website users who signed up. Passwords are stored only as salted scrypt hashes.
      -- pages is a JSON list of the page groups the admin has switched on for this person.
      CREATE TABLE IF NOT EXISTS app_users (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        email            TEXT NOT NULL UNIQUE COLLATE NOCASE,
        name             TEXT NOT NULL DEFAULT '',
        password_hash    TEXT NOT NULL,
        pages            TEXT NOT NULL DEFAULT '[]',
        active           INTEGER NOT NULL DEFAULT 1,
        session_version  INTEGER NOT NULL DEFAULT 1,
        created_at       TEXT NOT NULL,
        last_login_at    TEXT
      );

    `);

    // Usernames arrived after the first accounts: those have none and sign in with their email.
    const userCols = this.db.prepare(`PRAGMA table_info(app_users)`).all() as Array<{ name: string }>;
    if (!userCols.some((c) => c.name === "username")) this.db.exec(`ALTER TABLE app_users ADD COLUMN username TEXT`);
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS app_users_username ON app_users (username COLLATE NOCASE) WHERE username IS NOT NULL`);

    // Databases created before the bet feed existed don't have sent_at yet.
    const liveCols = this.db.prepare(`PRAGMA table_info(live_picks)`).all() as Array<{ name: string }>;
    if (!liveCols.some((c) => c.name === "sent_at")) {
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN sent_at TEXT`);
    }
    if (!liveCols.some((c) => c.name === "excluded")) {
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN excluded INTEGER NOT NULL DEFAULT 0`);
    }
    if (!liveCols.some((c) => c.name === "result_override")) {
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN result_override TEXT`);
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN result_override_at TEXT`);
    }
    if (!liveCols.some((c) => c.name === "text_version")) {
      // Counts each write of a pick's parsed alert (the trigger below), so the kept settled picks (listResultsForWinLoss)
      // see which changed without reading every alert's text again (29 Nov 2026: 2.5 s on the engine's thread per result).
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN text_version INTEGER NOT NULL DEFAULT 0`);
    }
    this.db.exec(`CREATE TRIGGER IF NOT EXISTS live_picks_text_version AFTER UPDATE OF parsed_json ON live_picks
      BEGIN UPDATE live_picks SET text_version = OLD.text_version + 1 WHERE id = NEW.id; END`);
    // Which picks were written, and in what order (4 Dec 2026): one row per pick, its seq raised on every write to the pick
    // or to a Betfair bet linked to it, whichever connection made it. The kept settled picks (listResultsForWinLoss) read
    // again only the picks changed since they last looked: re-reading all of them after every result walked every alert's
    // stored text (the later columns sit after it in each row) and held the engine's thread for up to 6 s ("Strategy
    // suggestions took 9556 ms: read 6198", 4 Dec 2026). Any write counts, so nothing a pick's figures read is missed.
    // A pick's earlier entry is taken out and a new one added, so the log keeps one row per pick; AUTOINCREMENT never hands
    // out a seq twice. Plain INSERT/DELETE, not OR REPLACE: inside a trigger the outer statement's conflict rule would apply.
    const noteChange = (id: string, when = "1") =>
      `DELETE FROM settled_changes WHERE pick_id = ${id} AND ${when}; INSERT INTO settled_changes (pick_id) SELECT ${id} WHERE ${id} IS NOT NULL AND ${when};`;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settled_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, pick_id INTEGER NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_settled_changes_pick ON settled_changes (pick_id);
      CREATE TRIGGER IF NOT EXISTS settled_changes_pick_insert AFTER INSERT ON live_picks BEGIN ${noteChange("NEW.id")} END;
      CREATE TRIGGER IF NOT EXISTS settled_changes_pick_update AFTER UPDATE ON live_picks BEGIN ${noteChange("OLD.id", "OLD.id IS NOT NEW.id")} ${noteChange("NEW.id")} END;
      CREATE TRIGGER IF NOT EXISTS settled_changes_pick_delete AFTER DELETE ON live_picks BEGIN ${noteChange("OLD.id")} END;
      CREATE TRIGGER IF NOT EXISTS settled_changes_bet_insert AFTER INSERT ON betfair_bets BEGIN ${noteChange("NEW.pick_id")} END;
      CREATE TRIGGER IF NOT EXISTS settled_changes_bet_update AFTER UPDATE ON betfair_bets BEGIN ${noteChange("OLD.pick_id", "OLD.pick_id IS NOT NEW.pick_id")} ${noteChange("NEW.pick_id")} END;
      CREATE TRIGGER IF NOT EXISTS settled_changes_bet_delete AFTER DELETE ON betfair_bets BEGIN ${noteChange("OLD.pick_id")} END;
    `);
    if (!liveCols.some((c) => c.name === "sent_row")) {
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN sent_row TEXT`);
    }
    if (!liveCols.some((c) => c.name === "sim_row")) {
      // The simulated bet recorded when a pick that isn't sent arrives (see recordSimBets in bet-feed.ts).
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN sim_row TEXT`);
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN sim_at TEXT`);
    }
    if (!liveCols.some((c) => c.name === "message_at")) {
      // Telegram's own posting time. The bet feed's age check uses it, so an alert delivered late is never treated as fresh.
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN message_at TEXT`);
    }
    if (!liveCols.some((c) => c.name === "country")) {
      // The league's country, read from the flag once when the alert is stored, instead of on every stats request.
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN country TEXT`);
      const rows = this.db.prepare(`SELECT id, raw_text FROM live_picks`).all() as Array<{ id: number; raw_text: string }>;
      const upd = this.db.prepare(`UPDATE live_picks SET country = ? WHERE id = ?`);
      this.db.transaction(() => {
        for (const r of rows) upd.run(leagueCountryFromText(r.raw_text), r.id);
      })();
    }
    if (!liveCols.some((c) => c.name === "exchange")) {
      // Whether the alert's match was on Betfair when it arrived (betfair/exchange.ts), and the event found.
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN exchange TEXT`);
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN exchange_event TEXT`);
    }
    if (!liveCols.some((c) => c.name === "manual_bet")) {
      // A bet the admin placed by hand on this pick (JSON ManualBet), logged on Live; it makes the pick a live bet.
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN manual_bet TEXT`);
    }
    // The EU / UN flags were once read as a country ("European Union"); they mark international competitions.
    this.db.exec(`UPDATE live_picks SET country = NULL WHERE country IN ('European Union', 'United Nations', 'Eurozone')`);
    if (!liveCols.some((c) => c.name === "unplaced_alert_at")) {
      // When the admin was notified that this sent pick had no bet on Betfair 3 minutes on (betfair/unplaced.ts).
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN unplaced_alert_at TEXT`);
    }
    if (!liveCols.some((c) => c.name === "unplaced_cleared_at")) {
      // When the admin cleared this pick from the Not placed list on Sending, having looked at it (betfair/unplaced.ts).
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN unplaced_cleared_at TEXT`);
    }
    if (!liveCols.some((c) => c.name === "exchange_candidates")) {
      // When a match wasn't found on Betfair: the nearest events Betfair's search did return (JSON [{ name, id }]), so
      // the admin can pick the right one if Betfair names the teams differently.
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN exchange_candidates TEXT`);
    }
    if (!liveCols.some((c) => c.name === "waiting_cleared_at")) {
      // When the admin cleared this pick from Live's "Waiting for a result" without giving it a result: it leaves that list
      // and the Dashboard's "awaiting result" count, and counts as neither hit nor miss.
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN waiting_cleared_at TEXT`);
    }
    if (!liveCols.some((c) => c.name === "review_ok_at")) {
      // When the admin accepted a result the alert's own tick disagreed with (Amend results, Needs review).
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN review_ok_at TEXT`);
    }
    if (!liveCols.some((c) => c.name === "market_check")) {
      // Whether Betfair had the exact market and selection the feed sends for the pick (betfair/exchange.ts checkBet).
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN market_check TEXT`);
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN market_check_detail TEXT`);
    }
    if (!liveCols.some((c) => c.name === "exchange_odds")) {
      // The Betfair back price of the bet the feed would send, read when the alert arrived (betfair/exchange.ts).
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN exchange_odds REAL`);
    }
    if (!liveCols.some((c) => c.name === "exchange_event_id")) {
      // Betfair's id for the match found, so the price can be read again while a pick waits for it to rise.
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN exchange_event_id TEXT`);
    }
    if (!liveCols.some((c) => c.name === "score_source")) {
      // "api-football" when the full-time score came from API-Football because InPlayGuru's full-time edit never did
      // (fixtures/result-fallback.ts); null when it came from the alert itself.
      this.db.exec(`ALTER TABLE live_picks ADD COLUMN score_source TEXT`);
    }
    const horseCols = this.db.prepare(`PRAGMA table_info(horse_bets)`).all() as Array<{ name: string }>;
    if (!horseCols.some((c) => c.name === "course")) {
      // The racecourse of each horse bet (Horses page: results by racecourse).
      this.db.exec(`ALTER TABLE horse_bets ADD COLUMN course TEXT`);
    }
    const betCols = this.db.prepare(`PRAGMA table_info(betfair_bets)`).all() as Array<{ name: string }>;
    if (!betCols.some((c) => c.name === "acknowledged_at")) {
      // Set when the admin marks an unlinked bet as known (not from the feed), so the list shows only new ones.
      this.db.exec(`ALTER TABLE betfair_bets ADD COLUMN acknowledged_at TEXT`);
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_live_picks_first_seen ON live_picks (first_seen_at);
      CREATE INDEX IF NOT EXISTS idx_live_picks_sent_at ON live_picks (sent_at);
      CREATE INDEX IF NOT EXISTS idx_betfair_bets_pick ON betfair_bets (pick_id, matched);
      -- The daily-limit count on every alert (recentSimBetTimes) and the not-placed check on every Betfair poll
      -- (unplacedAlertTimes) read only these rows: without an index each walked the whole table, a few hundred ms.
      CREATE INDEX IF NOT EXISTS idx_live_picks_sim_at ON live_picks (sim_at) WHERE sim_at IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_live_picks_unplaced_alert ON live_picks (unplaced_alert_at) WHERE unplaced_alert_at IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_live_picks_unplaced_cleared ON live_picks (unplaced_cleared_at) WHERE unplaced_cleared_at IS NOT NULL;
      -- Picks not (yet) marked as on Betfair: markBetPicksOnExchange looks for a bet among these on every poll, and without
      -- it read the whole row of every pick that ever had a bet.
      CREATE INDEX IF NOT EXISTS idx_live_picks_not_on ON live_picks (exchange) WHERE exchange IS NULL OR exchange <> 'on';

      -- Direct betting (betfair/direct.ts): one row per pick it has looked at, so a pick is never placed twice.
      CREATE TABLE IF NOT EXISTS direct_bets (
        pick_id         INTEGER PRIMARY KEY,
        mode            TEXT NOT NULL,
        state           TEXT NOT NULL,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        strategy        TEXT,
        event_name      TEXT,
        market_type     TEXT,
        selection_name  TEXT,
        market_id       TEXT,
        selection_id    INTEGER,
        stake           REAL,
        min_price       REAL,
        price           REAL,
        best_lay        REAL,
        overround       REAL,
        bet_id          TEXT,
        size_matched    REAL,
        avg_price       REAL,
        cancelled       REAL,
        reason          TEXT,
        attempts        INTEGER NOT NULL DEFAULT 0
      );
    `);
    const directCols = this.db.prepare(`PRAGMA table_info(direct_bets)`).all() as Array<{ name: string }>;
    if (!directCols.some((c) => c.name === "retries")) {
      // How many times the admin retried a not-placed bet by hand (each retry gets its own order reference).
      this.db.exec(`ALTER TABLE direct_bets ADD COLUMN retries INTEGER NOT NULL DEFAULT 0`);
    }
    if (!directCols.some((c) => c.name === "ask_price")) {
      // The price each bet asked for (Shadow: would have asked for), as against the price shown.
      this.db.exec(`ALTER TABLE direct_bets ADD COLUMN ask_price REAL`);
    }
    const checkCols = this.db.prepare(`PRAGMA table_info(pick_price_checks)`).all() as Array<{ name: string }>;
    if (!checkCols.some((c) => c.name === "price_side")) {
      // Which side's price the later check read ("back" or "lay"); null on checks saved before this was recorded, when a
      // LAY group's later price was read on the back side against a lay-side entry (price-check.ts leaves those out).
      this.db.exec(`ALTER TABLE pick_price_checks ADD COLUMN price_side TEXT`);
    }
  }

  // ---- Direct betting ----

  /** Takes a pick for direct betting. False when it already has a row (looked at before, by this or another mode). */
  claimDirectBet(pickId: number, mode: "shadow" | "live", info: DirectBetInfo, at: string): boolean {
    const r = this.db
      .prepare(
        `INSERT INTO direct_bets (pick_id, mode, state, created_at, updated_at, strategy, event_name, market_type, selection_name, stake, min_price)
         VALUES (?, ?, 'waiting', ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(pick_id) DO NOTHING`,
      )
      .run(pickId, mode, at, at, info.strategy, info.eventName, info.marketType, info.selectionName, info.stake, info.minPrice);
    if (r.changes === 1) this.onChange();
    return r.changes === 1;
  }

  updateDirectBet(pickId: number, fields: Partial<Omit<DirectBet, "pickId" | "mode" | "createdAt">>, at: string): void {
    const cols: Record<string, string> = {
      state: "state", strategy: "strategy", eventName: "event_name", marketType: "market_type", selectionName: "selection_name",
      marketId: "market_id", selectionId: "selection_id", stake: "stake", minPrice: "min_price", price: "price", bestLay: "best_lay",
      askPrice: "ask_price",
      overround: "overround", betId: "bet_id", sizeMatched: "size_matched", avgPrice: "avg_price", cancelled: "cancelled",
      reason: "reason", attempts: "attempts", retries: "retries",
    };
    const sets: string[] = ["updated_at = ?"];
    const values: unknown[] = [at];
    for (const [k, v] of Object.entries(fields)) {
      const col = cols[k];
      if (!col || v === undefined) continue;
      sets.push(`${col} = ?`);
      values.push(v);
    }
    values.push(pickId);
    this.db.prepare(`UPDATE direct_bets SET ${sets.join(", ")} WHERE pick_id = ?`).run(...values);
    this.onChange();
  }

  getDirectBet(pickId: number): DirectBet | null {
    const r = this.db.prepare(`SELECT * FROM direct_bets WHERE pick_id = ?`).get(pickId) as DirectBetRow | undefined;
    return r ? toDirectBet(r) : null;
  }

  /** Newest first, with the match and what the betting software's own bet on the pick matched at (for comparing in Shadow). */
  listDirectBets(limit = 50): Array<DirectBet & { home: string | null; away: string | null; feedMatched: number | null; feedOdds: number | null }> {
    const rows = this.db
      .prepare(
        `SELECT d.*, p.home AS home, p.away AS away,
                (SELECT SUM(b.matched) FROM betfair_bets b WHERE b.pick_id = d.pick_id AND (d.bet_id IS NULL OR b.bet_id <> d.bet_id)) AS feed_matched,
                (SELECT SUM(b.matched * b.odds) / NULLIF(SUM(b.matched), 0) FROM betfair_bets b
                  WHERE b.pick_id = d.pick_id AND (d.bet_id IS NULL OR b.bet_id <> d.bet_id) AND b.matched > 0) AS feed_odds
         FROM direct_bets d LEFT JOIN live_picks p ON p.id = d.pick_id
         ORDER BY d.created_at DESC LIMIT ?`,
      )
      .all(Math.min(Math.max(limit, 1), 200)) as Array<DirectBetRow & { home: string | null; away: string | null; feed_matched: number | null; feed_odds: number | null }>;
    return rows.map((r) => ({ ...toDirectBet(r), home: r.home, away: r.away, feedMatched: r.feed_matched, feedOdds: r.feed_odds }));
  }

  /** Every record, oldest first, with the pick's match, minute, score and result, and the betting software's own bet on it. For the Excel download. */
  listDirectBetsForExport(): Array<DirectBet & { home: string | null; away: string | null; competition: string | null; minute: number | null; score: string | null; result: string | null; feedMatched: number | null; feedOdds: number | null; feedProfit: number | null; betStatus: string | null; betProfit: number | null }> {
    const rows = this.db
      .prepare(
        `SELECT d.*, p.home AS home, p.away AS away, p.competition AS competition, p.minute AS minute,
                CASE WHEN p.goals_home IS NULL THEN NULL ELSE p.goals_home || '-' || p.goals_away END AS score,
                COALESCE(p.result_override, p.result) AS result,
                (SELECT SUM(b.matched) FROM betfair_bets b WHERE b.pick_id = d.pick_id AND (d.bet_id IS NULL OR b.bet_id <> d.bet_id)) AS feed_matched,
                (SELECT SUM(b.matched * b.odds) / NULLIF(SUM(b.matched), 0) FROM betfair_bets b
                  WHERE b.pick_id = d.pick_id AND (d.bet_id IS NULL OR b.bet_id <> d.bet_id) AND b.matched > 0) AS feed_odds,
                (SELECT SUM(b.profit) FROM betfair_bets b WHERE b.pick_id = d.pick_id AND (d.bet_id IS NULL OR b.bet_id <> d.bet_id)) AS feed_profit,
                (SELECT b.status FROM betfair_bets b WHERE b.bet_id = d.bet_id) AS bet_status,
                (SELECT b.profit FROM betfair_bets b WHERE b.bet_id = d.bet_id) AS bet_profit
         FROM direct_bets d LEFT JOIN live_picks p ON p.id = d.pick_id
         ORDER BY d.created_at`,
      )
      .all() as Array<DirectBetRow & { home: string | null; away: string | null; competition: string | null; minute: number | null; score: string | null; result: string | null; feed_matched: number | null; feed_odds: number | null; feed_profit: number | null; bet_status: string | null; bet_profit: number | null }>;
    return rows.map((r) => ({
      ...toDirectBet(r),
      home: r.home,
      away: r.away,
      competition: r.competition,
      minute: r.minute,
      score: r.score,
      result: r.result,
      feedMatched: r.feed_matched,
      feedOdds: r.feed_odds,
      feedProfit: r.feed_profit,
      betStatus: r.bet_status,
      betProfit: r.bet_profit,
    }));
  }

  /** Rows still being worked on: waiting for a price, being placed, or placed with some of the stake unmatched. */
  listOpenDirectBets(): DirectBet[] {
    const rows = this.db
      .prepare(`SELECT * FROM direct_bets WHERE state IN ('waiting', 'placing') OR (state = 'placed' AND bet_id IS NOT NULL AND COALESCE(size_matched, 0) + COALESCE(cancelled, 0) < stake - 0.001)`)
      .all() as DirectBetRow[];
    return rows.map(toDirectBet);
  }

  /** Total stake placed directly (live) since a time: the daily stake limit. */
  directStakeSince(sinceIso: string): number {
    const r = this.db
      .prepare(`SELECT COALESCE(SUM(stake), 0) AS s FROM direct_bets WHERE mode = 'live' AND state IN ('placing', 'placed') AND created_at >= ?`)
      .get(sinceIso) as { s: number };
    return r.s;
  }

  /** Bets placed directly whose Betfair record isn't linked to its pick yet. */
  linkDirectBets(): number {
    const r = this.db
      .prepare(
        `UPDATE betfair_bets SET pick_id = (SELECT d.pick_id FROM direct_bets d WHERE d.bet_id = betfair_bets.bet_id)
         WHERE pick_id IS NULL AND bet_id IN (SELECT bet_id FROM direct_bets WHERE bet_id IS NOT NULL)`,
      )
      .run();
    if (r.changes > 0) this.resultsChanged();
    return r.changes;
  }

  /**
   * Betfair's settlement is the final word on a pick GoalBrew bet itself: once every matched bet on it has settled, a
   * result that disagrees (InPlayGuru's final score missed a late goal, say) is amended to what Betfair paid, as if
   * done on "Fix a result". Only picks with a bet placed by direct betting (the exact market and selection sent), and
   * never one already amended by hand. Returns the picks changed.
   */
  /**
   * A Live pick still without a result a day after it was sent, whose matched Betfair bets have all settled: settled
   * from how Betfair paid them (any won = hit; for a lay, Betfair's "won" is the lay winning). Its full-time score
   * never came (no InPlayGuru edit, no API-Football match), but the money is known. Returns the picks settled.
   */
  settleOpenFromBetfair(sentBefore: string): Array<{ id: number; result: "hit" | "miss" }> {
    const rows = this.db
      .prepare(
        `SELECT p.id AS id,
                SUM(CASE WHEN b.status = 'won' THEN 1 ELSE 0 END) AS won,
                SUM(CASE WHEN b.status IN ('won', 'lost') THEN 0 ELSE 1 END) AS open
         FROM betfair_bets b CROSS JOIN live_picks p ON p.id = b.pick_id
         WHERE b.matched > 0 AND p.result IS NULL AND p.result_override IS NULL AND p.excluded = 0 AND p.sent_at IS NOT NULL AND p.sent_at < ?
         GROUP BY p.id
         HAVING open = 0`,
      )
      .all(sentBefore) as Array<{ id: number; won: number; open: number }>;
    const out: Array<{ id: number; result: "hit" | "miss" }> = [];
    for (const r of rows) {
      const result: "hit" | "miss" = r.won > 0 ? "hit" : "miss";
      if (this.setResultOverride(r.id, result)) out.push({ id: r.id, result });
    }
    return out;
  }

  applyBetfairResults(): Array<{ id: number; from: "hit" | "miss"; to: "hit" | "miss" }> {
    const rows = this.db
      .prepare(
        `SELECT p.id AS id, p.result AS result,
                SUM(CASE WHEN b.status = 'won' THEN 1 ELSE 0 END) AS won,
                SUM(CASE WHEN b.status IN ('won', 'lost') THEN 0 ELSE 1 END) AS open
         FROM betfair_bets b CROSS JOIN live_picks p ON p.id = b.pick_id
         WHERE b.matched > 0 AND p.result IN ('hit', 'miss') AND p.result_override IS NULL AND p.excluded = 0
           AND EXISTS (SELECT 1 FROM direct_bets d WHERE d.pick_id = p.id AND d.bet_id IS NOT NULL)
         GROUP BY p.id
         HAVING open = 0`,
      )
      .all() as Array<{ id: number; result: "hit" | "miss"; won: number; open: number }>;
    const changed: Array<{ id: number; from: "hit" | "miss"; to: "hit" | "miss" }> = [];
    for (const r of rows) {
      const paid: "hit" | "miss" = r.won > 0 ? "hit" : "miss";
      if (paid === r.result) continue;
      this.setResultOverride(r.id, paid);
      changed.push({ id: r.id, from: r.result, to: paid });
    }
    return changed;
  }

  /** Webhooks that didn't come from the Telegram listener (which stores its messages here too), newest first. */
  listExternalWebhooks(limit = 10): StoredWebhook[] {
    const rows = this.db
      .prepare(
        `SELECT id, received_at, body_sha256, content_type, signature_verified, body FROM inplayguru_webhooks
         WHERE body NOT LIKE '{"source":"telegram"%' ORDER BY id DESC LIMIT ?`,
      )
      .all(Math.min(Math.max(limit, 1), 50)) as Array<{ id: number; received_at: string; body_sha256: string; content_type: string | null; signature_verified: number; body: string }>;
    return rows.map((r) => ({ id: r.id, receivedAt: r.received_at, bodySha256: r.body_sha256, contentType: r.content_type, signatureVerified: !!r.signature_verified, body: r.body }));
  }

  /**
   * The same alert already stored from the other source (Telegram or the webhook): same strategy and teams, first seen
   * within 15 minutes, at the same score. Null when there isn't one.
   */
  findTwinPick(strategy: string, home: string, away: string, goals: [number | null, number | null], at: string, otherSource: "webhook" | "telegram"): { id: number } | null {
    const from = new Date(Date.parse(at) - 15 * 60_000).toISOString();
    const to = new Date(Date.parse(at) + 15 * 60_000).toISOString();
    const r = this.db
      .prepare(
        `SELECT id FROM live_picks
         WHERE lower(strategy) = lower(?) AND lower(home) = lower(?) AND lower(away) = lower(?)
           AND first_seen_at BETWEEN ? AND ?
           AND COALESCE(goals_home, -1) = COALESCE(?, -1) AND COALESCE(goals_away, -1) = COALESCE(?, -1)
           AND ${otherSource === "webhook" ? "chat_id = 'webhook'" : "chat_id <> 'webhook'"}
         ORDER BY id LIMIT 1`,
      )
      .get(strategy, home, away, from, to, goals[0], goals[1]) as { id: number } | undefined;
    return r ?? null;
  }

  /** Moves a pick to another source's key (a webhook pick taken over by its Telegram message, which carries later edits). */
  rekeyLivePick(id: number, chatId: string, messageId: number): void {
    this.db.prepare(`UPDATE live_picks SET chat_id = ?, message_id = ? WHERE id = ?`).run(chatId, messageId, id);
    this.onChange();
  }

  /** Stores a webhook. Returns false if an identical body was already stored (a retry or replay). */
  saveWebhook(w: CapturedWebhook): boolean {
    const result = this.db
      .prepare(
        `INSERT INTO inplayguru_webhooks (received_at, body_sha256, content_type, signature_verified, body)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(body_sha256) DO NOTHING`,
      )
      .run(w.receivedAt, w.bodySha256, w.contentType, w.signatureVerified ? 1 : 0, w.body);
    const isNew = result.changes === 1;
    if (isNew) this.onChange();
    return isNew;
  }

  /** Storage half of the SQLite trade log sink; the TradeLogSink adapter calls this. */
  appendTradeLogEntry(entry: unknown): void {
    this.db
      .prepare(`INSERT INTO trade_log (logged_at, entry_json) VALUES (?, ?)`)
      .run(new Date().toISOString(), JSON.stringify(entry));
    this.onChange();
  }

  countWebhooks(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM inplayguru_webhooks`).get() as { n: number };
    return row.n;
  }

  /** Most recently captured webhooks, newest first. For the admin site's "picks received" view. */
  listRecentWebhooks(limit = 50): StoredWebhook[] {
    const capped = Math.min(Math.max(limit, 1), 200);
    const rows = this.db
      .prepare(
        `SELECT id, received_at, body_sha256, content_type, signature_verified, body
         FROM inplayguru_webhooks
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(capped) as Array<{
      id: number;
      received_at: string;
      body_sha256: string;
      content_type: string | null;
      signature_verified: number;
      body: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      receivedAt: r.received_at,
      bodySha256: r.body_sha256,
      contentType: r.content_type,
      signatureVerified: !!r.signature_verified,
      body: r.body,
    }));
  }

  /**
   * Inserts a parsed alert, or, if this Telegram message was already stored
   * (i.e. this is the edit that adds the full-time result), updates that same
   * row. Returns "inserted" or "updated".
   */
  /**
   * Stores or updates one alert. `messageAt` is Telegram's posting time (ISO); it is kept from the first
   * time the alert is seen, so later edits and re-syncs can't make an old alert look new.
   */
  upsertLivePick(
    chatId: string,
    messageId: number,
    rawText: string,
    parsed: ParsedAlert,
    messageAt: string | null = null,
    /** When a new pick counts as first seen. Defaults to now; the catch-up sync passes the posting time. Never changes an existing pick. */
    firstSeenAt?: string,
  ): "inserted" | "updated" {
    const now = new Date().toISOString();
    const seen = firstSeenAt && firstSeenAt < now ? firstSeenAt : now;
    const settled = parsed.result !== null || parsed.ftScore !== null;
    const status: LivePick["status"] = settled
      ? "settled"
      : parsed.market === null
        ? "unmapped"
        : parsed.flags.length > 0
          ? "flagged"
          : "captured";

    const existing = this.db
      .prepare(`SELECT id FROM live_picks WHERE chat_id = ? AND message_id = ?`)
      .get(chatId, messageId) as { id: number } | undefined;

    this.db
      .prepare(
        `INSERT INTO live_picks (
           chat_id, message_id, first_seen_at, updated_at, strategy, market, selection, competition,
           home, away, minute, timer_raw, goals_home, goals_away, ht_score, ft_score, result,
           status, sendable, flags_json, parsed_json, raw_text, message_at, country
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(chat_id, message_id) DO UPDATE SET
           updated_at  = excluded.updated_at,
           strategy    = excluded.strategy,
           market      = excluded.market,
           selection   = excluded.selection,
           competition = excluded.competition,
           home        = excluded.home,
           away        = excluded.away,
           minute      = COALESCE(live_picks.minute, excluded.minute),
           timer_raw   = COALESCE(live_picks.timer_raw, excluded.timer_raw),
           goals_home  = excluded.goals_home,
           goals_away  = excluded.goals_away,
           -- A result from API-Football stays until the alert itself brings one (a re-read of the unchanged alert
           -- must not wipe it).
           ht_score    = CASE WHEN ${KEEP_FALLBACK} THEN live_picks.ht_score ELSE excluded.ht_score END,
           ft_score    = CASE WHEN ${KEEP_FALLBACK} THEN live_picks.ft_score ELSE excluded.ft_score END,
           result      = CASE WHEN ${KEEP_FALLBACK} THEN live_picks.result ELSE excluded.result END,
           status      = CASE WHEN ${KEEP_FALLBACK} THEN live_picks.status ELSE excluded.status END,
           sendable    = CASE WHEN ${KEEP_FALLBACK} THEN 0 ELSE excluded.sendable END,
           flags_json  = excluded.flags_json,
           parsed_json = CASE WHEN ${KEEP_FALLBACK} THEN live_picks.parsed_json ELSE excluded.parsed_json END,
           score_source = CASE WHEN ${KEEP_FALLBACK} THEN live_picks.score_source ELSE NULL END,
           raw_text    = excluded.raw_text,
           message_at  = COALESCE(live_picks.message_at, excluded.message_at),
           country     = excluded.country`,
      )
      .run(
        chatId,
        messageId,
        seen,
        now,
        parsed.strategyRaw,
        parsed.market,
        parsed.selection,
        parsed.competition,
        parsed.home,
        parsed.away,
        parsed.minute,
        parsed.timerRaw,
        parsed.goalsHome,
        parsed.goalsAway,
        parsed.htScore,
        parsed.ftScore,
        parsed.result,
        status,
        // Once settled, nothing can be sent to bet, whatever the alert said earlier.
        parsed.sendable && !settled ? 1 : 0,
        JSON.stringify(parsed.flags),
        JSON.stringify(parsed),
        rawText,
        messageAt,
        leagueCountryFromText(rawText),
      );

    // A new alert waiting for its result doesn't change any money figure yet; a result, or a change to a stored pick, does.
    if (settled || existing) this.resultWrites++;
    this.onChange();
    return existing ? "updated" : "inserted";
  }

  /**
   * Every strategy with stored picks, with its market, ignoring the Leagues page's hide/reset
   * choices. The Sending page uses this, so a strategy whose alerts all come from hidden leagues
   * still appears there and can be switched off.
   */
  listStrategiesSeen(): Array<{ label: string; market: string | null }> {
    const rows = this.db
      .prepare(`SELECT strategy, market FROM live_picks WHERE excluded = 0 GROUP BY strategy, market`)
      .all() as Array<{ strategy: string; market: string | null }>;
    const out = new Map<string, { label: string; market: string | null }>();
    for (const r of rows) {
      const label = strategyLabel(r.strategy);
      const cur = out.get(label.toLowerCase());
      if (!cur || (cur.market === null && r.market !== null)) out.set(label.toLowerCase(), { label, market: r.market });
    }
    return [...out.values()].sort((a, b) => a.label.localeCompare(b.label));
  }

  /** UK days that have stored picks, newest first, with how many each and how they went. For the Results page's date picker. */
  listPickDays(limit = 400): Array<{ date: string; picks: number; hits: number; misses: number }> {
    const rows = this.db
      .prepare(`SELECT first_seen_at, excluded, COALESCE(result_override, result) AS result FROM live_picks`)
      .all() as Array<{ first_seen_at: string; excluded: number; result: string | null }>;
    const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" });
    const days = new Map<string, { date: string; picks: number; hits: number; misses: number }>();
    for (const r of rows) {
      const date = fmt.format(new Date(r.first_seen_at));
      const d = days.get(date) ?? { date, picks: 0, hits: 0, misses: 0 };
      d.picks++;
      if (r.excluded !== 1) {
        if (r.result === "hit") d.hits++;
        else if (r.result === "miss") d.misses++;
      }
      days.set(date, d);
    }
    return [...days.values()].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, limit);
  }

  /** True if this Telegram message was deleted along with its strategy, so it must never be stored again. */
  isPickDeleted(chatId: string, messageId: number): boolean {
    return this.db.prepare(`SELECT 1 FROM deleted_picks WHERE chat_id = ? AND message_id = ?`).get(chatId, messageId) !== undefined;
  }

  /** The stored text of one alert, or null if it isn't stored yet. */
  getLivePickText(chatId: string, messageId: number): string | null {
    const row = this.db
      .prepare(`SELECT raw_text FROM live_picks WHERE chat_id = ? AND message_id = ?`)
      .get(chatId, messageId) as { raw_text: string } | undefined;
    return row ? row.raw_text : null;
  }

  /**
   * Telegram message ids of this chat's alerts first seen between two times that still have no result (no full-time
   * score, not removed, not cleared from Live): the ones whose full-time edit may have been missed. Oldest first.
   */
  listOpenAlertMessageIds(chatId: string, fromIso: string, toIso: string, limit = 100): number[] {
    const rows = this.db
      .prepare(
        `SELECT message_id FROM live_picks
         WHERE chat_id = ? AND first_seen_at >= ? AND first_seen_at < ?
           AND COALESCE(result_override, result) IS NULL AND ft_score IS NULL AND excluded = 0 AND waiting_cleared_at IS NULL
         ORDER BY first_seen_at LIMIT ?`,
      )
      .all(chatId, fromIso, toIso, limit) as Array<{ message_id: number }>;
    return rows.map((r) => r.message_id);
  }

  countLivePicks(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM live_picks`).get() as { n: number };
    return row.n;
  }

  /** Most recent alerts, newest first. For the Live tab. */
  /**
   * Newest first. With `range`, only picks first seen in [from, to) (ISO strings), and a higher cap so a
   * whole busy day fits; without it, the latest `limit` picks (at most 200).
   */
  listLivePicks(limit = 50, range?: { from: string; to: string }): LivePick[] {
    const capped = Math.min(Math.max(limit, 1), range ? 1000 : 200);
    const rows = (
      range
        ? this.db
            .prepare(`SELECT * FROM live_picks WHERE first_seen_at >= ? AND first_seen_at < ? ORDER BY id DESC LIMIT ?`)
            .all(range.from, range.to, capped)
        : this.db.prepare(`SELECT * FROM live_picks ORDER BY id DESC LIMIT ?`).all(capped)
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => this.toLivePick(r));
  }

  /** Every pick ever stored, oldest first, with no cap (the Settings page's Excel download). */
  listAllLivePicks(): LivePick[] {
    const rows = this.db.prepare(`SELECT * FROM live_picks ORDER BY first_seen_at, id`).all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.toLivePick(r));
  }

  /** One pick by id, or null. */
  // ---- Push notifications and unplaced-bet alerts -----------------------------------------------------

  /** Adds or refreshes a device that gets push notifications. */
  savePushSubscription(sub: { endpoint: string; keys: { p256dh: string; auth: string } }, label: string | null): void {
    this.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, keys_json, label, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET keys_json = excluded.keys_json, label = excluded.label`,
      )
      .run(sub.endpoint, JSON.stringify(sub.keys), label, new Date().toISOString());
    this.onChange();
  }

  deletePushSubscription(endpoint: string): boolean {
    const n = this.db.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?`).run(endpoint).changes;
    if (n > 0) this.onChange();
    return n > 0;
  }

  /** Notes a notification sent to the admin, and drops those over 60 days old. */
  logPush(at: string, title: string, body: string, url: string | null, reached: number): void {
    this.db.prepare(`INSERT INTO push_log (at, title, body, url, reached) VALUES (?, ?, ?, ?, ?)`).run(at, title, body, url, reached);
    this.db.prepare(`DELETE FROM push_log WHERE at < ?`).run(new Date(Date.parse(at) - 60 * 86_400_000).toISOString());
  }

  /** The admin's notifications, newest first. */
  listPushLog(limit = 300): Array<{ id: number; at: string; title: string; body: string; url: string | null; reached: number }> {
    return this.db.prepare(`SELECT id, at, title, body, url, reached FROM push_log ORDER BY at DESC, id DESC LIMIT ?`).all(limit) as Array<{
      id: number;
      at: string;
      title: string;
      body: string;
      url: string | null;
      reached: number;
    }>;
  }

  listPushSubscriptions(): Array<{ endpoint: string; keys: { p256dh: string; auth: string }; label: string | null; createdAt: string }> {
    const rows = this.db.prepare(`SELECT endpoint, keys_json, label, created_at FROM push_subscriptions ORDER BY created_at`).all() as Array<{
      endpoint: string;
      keys_json: string;
      label: string | null;
      created_at: string;
    }>;
    return rows.map((r) => ({ endpoint: r.endpoint, keys: JSON.parse(r.keys_json) as { p256dh: string; auth: string }, label: r.label, createdAt: r.created_at }));
  }

  /** Sent picks with any Betfair bet linked, by id (a bet placed at all, matched or not). */
  pickIdsWithBets(): Set<number> {
    const rows = this.db.prepare(`SELECT DISTINCT pick_id FROM betfair_bets WHERE pick_id IS NOT NULL`).all() as Array<{ pick_id: number }>;
    return new Set(rows.map((r) => r.pick_id));
  }

  /** When each pick's "not placed" notification went, for the picks given. */
  unplacedAlertTimes(): Map<number, string> {
    const rows = this.db.prepare(`SELECT id, unplaced_alert_at FROM live_picks WHERE unplaced_alert_at IS NOT NULL`).all() as Array<{ id: number; unplaced_alert_at: string }>;
    return new Map(rows.map((r) => [r.id, r.unplaced_alert_at]));
  }

  markUnplacedAlerted(ids: number[], at: string): void {
    const stmt = this.db.prepare(`UPDATE live_picks SET unplaced_alert_at = ? WHERE id = ?`);
    this.db.transaction(() => {
      for (const id of ids) stmt.run(at, id);
    })();
    if (ids.length > 0) this.onChange();
  }

  /**
   * Hands a sent pick over again under a corrected feed row (Betfair's event name), as if sent now: the 3-minute
   * not-placed check starts again, and it is back on the Not placed list if it still isn't placed.
   */
  resendPick(id: number, rowJson: string, at: string): void {
    this.db
      .prepare(`UPDATE live_picks SET sent_at = ?, sent_row = ?, exchange = 'on', unplaced_alert_at = NULL, unplaced_cleared_at = NULL WHERE id = ?`)
      .run(at, rowJson, id);
    this.onChange();
  }

  /** The picks the admin has cleared from the Not placed list. */
  unplacedClearedIds(): Set<number> {
    const rows = this.db.prepare(`SELECT id FROM live_picks WHERE unplaced_cleared_at IS NOT NULL`).all() as Array<{ id: number }>;
    return new Set(rows.map((r) => r.id));
  }

  /** Clears picks from the Not placed list (they stay sent and are settled as usual). Returns how many changed. */
  clearUnplaced(ids: number[], at: string): number {
    const stmt = this.db.prepare(`UPDATE live_picks SET unplaced_cleared_at = ? WHERE id = ? AND unplaced_cleared_at IS NULL`);
    let changed = 0;
    this.db.transaction(() => {
      for (const id of ids) changed += stmt.run(at, id).changes;
    })();
    if (changed > 0) this.onChange();
    return changed;
  }

  /** The pick stored for a Telegram message, or null. */
  getLivePickByMessage(chatId: string, messageId: number): LivePick | null {
    const row = this.db.prepare(`SELECT id FROM live_picks WHERE chat_id = ? AND message_id = ?`).get(chatId, messageId) as { id: number } | undefined;
    return row ? this.getLivePick(row.id) : null;
  }

  getLivePick(id: number): LivePick | null {
    const r = this.db.prepare(`SELECT * FROM live_picks WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return r ? this.toLivePick(r) : null;
  }

  private toLivePick(r: Record<string, unknown>): LivePick {
    let detail: ParsedAlert | null = null;
    let flags: string[] = [];
    try {
      detail = JSON.parse(String(r.parsed_json)) as ParsedAlert;
    } catch {
      detail = null;
    }
    try {
      flags = JSON.parse(String(r.flags_json)) as string[];
    } catch {
      flags = [];
    }
    return {
      id: Number(r.id),
      chatId: String(r.chat_id),
      messageId: Number(r.message_id),
      firstSeenAt: String(r.first_seen_at),
      messageAt: (r.message_at as string | null) ?? null,
      updatedAt: String(r.updated_at),
      strategy: String(r.strategy),
      market: (r.market as string | null) ?? null,
      selection: (r.selection as string | null) ?? null,
      competition: (r.competition as string | null) ?? null,
      home: (r.home as string | null) ?? null,
      away: (r.away as string | null) ?? null,
      minute: r.minute === null ? null : Number(r.minute),
      timerRaw: (r.timer_raw as string | null) ?? null,
      goalsHome: r.goals_home === null ? null : Number(r.goals_home),
      goalsAway: r.goals_away === null ? null : Number(r.goals_away),
      htScore: (r.ht_score as string | null) ?? null,
      ftScore: (r.ft_score as string | null) ?? null,
      result: ((r.result_override as "hit" | "miss" | null) ?? (r.result as "hit" | "miss" | null)) ?? null,
      resultOverridden: r.result_override !== null && r.result_override !== undefined,
      excluded: Number(r.excluded) === 1,
      originalResult: (r.result as "hit" | "miss" | null) ?? null,
      // A hand-set result settles the pick, so it can never be sent afterwards.
      status: (r.result_override ? "settled" : r.status) as LivePick["status"],
      sendable: Number(r.sendable) === 1,
      sentAt: (r.sent_at as string | null) ?? null,
      sentRowJson: (r.sent_row as string | null) ?? null,
      exchange: r.exchange === "on" || r.exchange === "nameDiffers" || r.exchange === "off" ? r.exchange : null,
      exchangeEvent: (r.exchange_event as string | null) ?? null,
      exchangeOdds: typeof r.exchange_odds === "number" && r.exchange_odds > 1 ? r.exchange_odds : null,
      exchangeEventId: (r.exchange_event_id as string | null) ?? null,
      manualBet: parseManualBet(r.manual_bet),
      marketCheck: r.market_check === "ok" || r.market_check === "noMarket" || r.market_check === "noSelection" ? r.market_check : null,
      marketCheckDetail: (r.market_check_detail as string | null) ?? null,
      waitingClearedAt: (r.waiting_cleared_at as string | null) ?? null,
      exchangeCandidates: parseCandidates(r.exchange_candidates),
      leagueKey: leagueIdentity((r.competition as string | null) ?? null, (r.country as string | null) ?? null).key,
      flags,
      detail,
      rawText: String(r.raw_text),
    };
  }

  /**
   * The picks the Dashboard's figures count over the last `days` days: not excluded, in the mode, with hidden or reset
   * leagues left out and, optionally, only one strategy (as reported, after merges).
   */
  private statsRows(days: number | null, strategy: string | null, mode: PickMode, sinceIso: string | null = null) {
    const since = this.floorSince(sinceIso ?? (days === null ? null : new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()));
    const allRows = (
      since === null
        ? this.db.prepare(`SELECT id, first_seen_at, strategy, market, competition, minute, country, waiting_cleared_at,
                  COALESCE(result_override, result) AS result,
                  CASE WHEN result_override IS NOT NULL THEN 'settled' ELSE status END AS status
           FROM live_picks WHERE excluded = 0${modeSql(mode)} ORDER BY id`).all()
        : this.db
            .prepare(
              `SELECT id, first_seen_at, strategy, market, competition, minute, country, waiting_cleared_at,
                      COALESCE(result_override, result) AS result,
                      CASE WHEN result_override IS NOT NULL THEN 'settled' ELSE status END AS status
               FROM live_picks WHERE first_seen_at >= ? AND excluded = 0${modeSql(mode)} ORDER BY id`,
            )
            .all(since)
    ) as Array<{
      id: number;
      first_seen_at: string;
      strategy: string;
      market: string | null;
      competition: string | null;
      minute: number | null;
      country: string | null;
      waiting_cleared_at: string | null;
      result: string | null;
      status: string;
    }>;
    // Leagues hidden or reset on the admin Leagues page leave the headline figures too.
    const visibleRows = this.applyLeaguePrefs(allRows);
    // Optional: only one strategy (matched on its name without any bracketed note).
    const merges = this.readStrategyMerges();
    const wanted = strategy?.trim().toLowerCase() || null;
    const rows = wanted ? visibleRows.filter((r) => reportLabel(merges, r.strategy).toLowerCase() === wanted) : visibleRows;
    return rows;
  }

  /** Ids of the settled picks hitRateStats counts as hits and misses, so other figures can use exactly the same picks. */
  statsSettledIds(days: number | null, strategy: string | null = null, mode: PickMode = "all", sinceIso: string | null = null): Set<number> {
    return new Set(this.statsRows(days, strategy, mode, sinceIso).filter((r) => r.result === "hit" || r.result === "miss").map((r) => r.id));
  }

  /**
   * Hit-rate figures over the last `days` days (null = all time), by strategy,
   * league and UK calendar day. A pick counts as a hit or miss only when the
   * alert itself carries a Hit/Miss marker, so nothing here is guessed.
   */
  hitRateStats(days: number | null, strategy: string | null = null, mode: PickMode = "all", sinceIso: string | null = null): HitRateStats {
    const rows = this.statsRows(days, strategy, mode, sinceIso);
    const merges = this.readStrategyMerges();

    let hits = 0;
    let misses = 0;
    let pending = 0;
    let needsReview = 0;
    const strategies = new Map<string, StrategyStats>();
    const leagues = new Map<string, HitRateRow>();
    const daily = new Map<string, { hits: number; misses: number }>();
    const minutes: HitRateRow[] = MINUTE_BUCKETS.map((b) => ({ label: b.label, alerts: 0, hits: 0, misses: 0, hitRate: null }));

    for (const r of rows) {
      const isHit = r.result === "hit";
      const isMiss = r.result === "miss";
      // A pick cleared from Live's "Waiting for a result" is no longer awaited.
      if (r.status === "captured" && r.waiting_cleared_at === null) pending++;
      if (r.status === "flagged" || r.status === "unmapped") needsReview++;

      const sLabel = reportLabel(merges, r.strategy);
      const s =
        strategies.get(sLabel.toLowerCase()) ??
        { label: sLabel, alerts: 0, hits: 0, misses: 0, hitRate: null, market: r.market, lastAlertAt: r.first_seen_at };
      s.alerts++;
      s.market = r.market ?? s.market;
      s.lastAlertAt = r.first_seen_at;
      strategies.set(sLabel.toLowerCase(), s);

      const lLabel = r.competition ?? "Unknown league";
      const l = leagues.get(lLabel) ?? { label: lLabel, alerts: 0, hits: 0, misses: 0, hitRate: null };
      l.alerts++;
      leagues.set(lLabel, l);

      const bucketIdx = r.minute === null ? -1 : MINUTE_BUCKETS.findIndex((b) => r.minute! <= b.max);
      const m = bucketIdx >= 0 ? minutes[bucketIdx] : undefined;
      if (m) m.alerts++;

      if (isHit || isMiss) {
        if (isHit) {
          hits++;
          s.hits++;
          l.hits++;
          if (m) m.hits++;
        } else {
          misses++;
          s.misses++;
          l.misses++;
          if (m) m.misses++;
        }
        const day = ukDate.format(new Date(r.first_seen_at));
        const d = daily.get(day) ?? { hits: 0, misses: 0 };
        if (isHit) d.hits++;
        else d.misses++;
        daily.set(day, d);
      }
    }

    const finish = <T extends HitRateRow>(m: Map<string, T>): T[] =>
      [...m.values()].map((x) => ({ ...x, hitRate: rate(x.hits, x.misses) }));

    return {
      days,
      totals: { alerts: rows.length, hits, misses, pending, needsReview, hitRate: rate(hits, misses) },
      byStrategy: finish(strategies).sort((a, b) => b.hits + b.misses - (a.hits + a.misses) || b.alerts - a.alerts),
      byLeague: finish(leagues).sort((a, b) => b.hits + b.misses - (a.hits + a.misses) || b.alerts - a.alerts),
      byMinute: minutes.map((x) => ({ ...x, hitRate: rate(x.hits, x.misses) })),
      daily: [...daily.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([date, d]) => ({ date, hits: d.hits, misses: d.misses, hitRate: rate(d.hits, d.misses) })),
    };
  }

  /**
   * Totals over the last `days` days (null = all time), grouped by league, strategy and
   * alert-minute bucket, for the Dashboard's breakdown. Uses the same rules as hitRateStats:
   * picks marked "didn't actually bet" are left out, and an amended result wins over the
   * parsed one. The country is read from the flag in the stored alert text, so alerts saved
   * before the parser knew about countries are covered too.
   */
  performanceCells(days: number | null, mode: PickMode = "all", sinceIso: string | null = null): PerformanceCell[] {
    const since = this.floorSince(sinceIso ?? (days === null ? null : new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()));
    const cols = `first_seen_at, strategy, competition, minute, COALESCE(result_override, result) AS result, country`;
    const rows = (
      since === null
        ? this.db.prepare(`SELECT ${cols} FROM live_picks WHERE excluded = 0${modeSql(mode)}`).all()
        : this.db.prepare(`SELECT ${cols} FROM live_picks WHERE first_seen_at >= ? AND excluded = 0${modeSql(mode)}`).all(since)
    ) as Array<{
      first_seen_at: string;
      strategy: string;
      competition: string | null;
      minute: number | null;
      result: string | null;
      country: string | null;
    }>;

    const prefs = this.readLeaguePrefs().leagues;
    const merges = this.readStrategyMerges();
    const cells = new Map<string, PerformanceCell>();
    for (const r of rows) {
      const id = leagueIdentity(r.competition, r.country);
      const pref = prefs[id.key];
      if (pref?.hidden) continue;
      if (pref?.resetAt && r.first_seen_at < pref.resetAt) continue;

      const strategy = reportLabel(merges, r.strategy);
      const bucket = r.minute === null ? null : MINUTE_BUCKETS.findIndex((b) => r.minute! <= b.max);
      const bucketIdx = bucket !== null && bucket >= 0 ? bucket : null;

      const key = `${id.key}|${strategy}|${bucketIdx ?? ""}`;
      const cell =
        cells.get(key) ??
        {
          leagueKey: id.key,
          league: id.league,
          country: id.country,
          countryOverride: pref?.countryOverride ?? null,
          tierOverride: pref?.tierOverride ?? null,
          strategy,
          bucket: bucketIdx,
          alerts: 0,
          hits: 0,
          misses: 0,
        };
      cell.alerts++;
      if (r.result === "hit") cell.hits++;
      else if (r.result === "miss") cell.misses++;
      cells.set(key, cell);
    }
    return [...cells.values()];
  }

  private readLeaguePrefs(): LeaguePrefs {
    try {
      const raw = this.getSetting(LEAGUE_PREFS_KEY);
      const parsed = raw ? (JSON.parse(raw) as Partial<LeaguePrefs>) : null;
      if (parsed && typeof parsed === "object" && parsed.leagues && typeof parsed.leagues === "object") {
        return { leagues: parsed.leagues };
      }
    } catch {
      // Unreadable setting: behave as if nothing was ever hidden or reset.
    }
    return { leagues: {} };
  }

  /** Drops picks from leagues that are hidden, or from before that league's last reset. */
  private applyLeaguePrefs<T extends { first_seen_at: string; competition: string | null; country: string | null }>(rows: T[]): T[] {
    const prefs = this.readLeaguePrefs().leagues;
    if (!Object.values(prefs).some((p) => p.hidden || p.resetAt)) return rows;
    return rows.filter((r) => {
      const pref = prefs[leagueIdentity(r.competition, r.country).key];
      if (!pref) return true;
      if (pref.hidden) return false;
      if (pref.resetAt && r.first_seen_at < pref.resetAt) return false;
      return true;
    });
  }

  /** Every league with stored picks, for the admin Leagues page. Hidden leagues are included. */
  listLeaguesForAdmin(): AdminLeagueRow[] {
    const prefs = this.readLeaguePrefs().leagues;
    const rows = this.db
      .prepare(
        `SELECT first_seen_at, competition, COALESCE(result_override, result) AS result, country, exchange
         FROM live_picks WHERE excluded = 0`,
      )
      .all() as Array<{ first_seen_at: string; competition: string | null; result: string | null; country: string | null; exchange: string | null }>;

    const out = new Map<string, AdminLeagueRow>();
    for (const r of rows) {
      const id = leagueIdentity(r.competition, r.country);
      const pref = prefs[id.key];
      const row =
        out.get(id.key) ??
        {
          key: id.key,
          league: id.league,
          country: id.country,
          alerts: 0,
          hits: 0,
          misses: 0,
          earlierAlerts: 0,
          lastAlertAt: r.first_seen_at,
          hidden: pref?.hidden === true,
          resetAt: pref?.resetAt ?? null,
          countryOverride: pref?.countryOverride ?? null,
          tierOverride: pref?.tierOverride ?? null,
          exchange: { checked: 0, on: 0, nameDiffers: 0, off: 0, lastOffAt: null },
          noSend: pref?.noSend === true,
          keep: pref?.keep === true,
          ipgDone: pref?.ipgDone === true,
        };
      if (r.exchange === "on" || r.exchange === "nameDiffers" || r.exchange === "off") {
        row.exchange.checked++;
        row.exchange[r.exchange]++;
        if (r.exchange === "off" && (row.exchange.lastOffAt === null || r.first_seen_at > row.exchange.lastOffAt)) row.exchange.lastOffAt = r.first_seen_at;
      }
      if (pref?.resetAt && r.first_seen_at < pref.resetAt) {
        row.earlierAlerts++;
      } else {
        row.alerts++;
        if (r.result === "hit") row.hits++;
        else if (r.result === "miss") row.misses++;
      }
      if (r.first_seen_at > row.lastAlertAt) row.lastAlertAt = r.first_seen_at;
      out.set(id.key, row);
    }
    return [...out.values()].sort(
      (a, b) => b.hits + b.misses - (a.hits + a.misses) || b.alerts - a.alerts || a.league.localeCompare(b.league),
    );
  }

  /** Keys of leagues marked "don't send" on the Leagues page (their matches aren't on Betfair). */
  noSendLeagues(): Set<string> {
    return new Set(Object.entries(this.readLeaguePrefs().leagues).filter(([, p]) => p.noSend === true).map(([k]) => k));
  }

  /** Recent picks whose match hasn't been looked up on Betfair yet, newest first. */
  picksToCheckOnExchange(sinceIso: string, limit: number): Array<{ id: number; home: string | null; away: string | null; firstSeenAt: string }> {
    const rows = this.db
      // INDEXED BY: left to itself SQLite walks every row in id order for the ORDER BY, a few hundred ms on each alert.
      .prepare(`SELECT id, home, away, first_seen_at FROM live_picks INDEXED BY idx_live_picks_first_seen WHERE exchange IS NULL AND first_seen_at >= ? ORDER BY id DESC LIMIT ?`)
      .all(sinceIso, limit) as Array<{ id: number; home: string | null; away: string | null; first_seen_at: string }>;
    return rows.map((r) => ({ id: r.id, home: r.home, away: r.away, firstSeenAt: r.first_seen_at }));
  }

  /** Records what Betfair said about a pick's match. "unknown" = couldn't be looked up (no team names); not shown. */
  /**
   * Picks a Betfair bet is linked to are on Betfair, whatever the event search said: Betfair's search misses some
   * matches (e.g. lower leagues and reserves), and a placed bet is proof. Keeps the market check. Returns how many changed.
   */
  markBetPicksOnExchange(): number {
    const r = this.db
      .prepare(
        `UPDATE live_picks INDEXED BY idx_live_picks_not_on SET exchange = 'on',
           exchange_event = (SELECT b.event FROM betfair_bets b WHERE b.pick_id = live_picks.id ORDER BY b.placed_at LIMIT 1)
         WHERE id IN (SELECT pick_id FROM betfair_bets WHERE pick_id IS NOT NULL) AND (exchange IS NULL OR exchange <> 'on')`,
      )
      .run();
    if (r.changes > 0) this.resultsChanged();
    return r.changes;
  }

  setPickExchange(
    id: number,
    result: "on" | "nameDiffers" | "off" | "unknown",
    event: string | null,
    odds: number | null = null,
    check: { status: string; detail: string } | null = null,
    eventId: string | null = null,
  ): void {
    this.db
      .prepare(`UPDATE live_picks SET exchange = ?, exchange_event = ?, exchange_odds = ?, market_check = ?, market_check_detail = ?, exchange_event_id = ? WHERE id = ?`)
      .run(result, event, odds, check?.status ?? null, check?.detail ?? null, eventId, id);
    this.onChange();
    this.resultsChangedIfSettled(id);
  }

  /** A fresh Betfair price for a pick waiting for its price to reach the strategy's minimum odds. */
  setPickExchangeOdds(id: number, odds: number): void {
    this.db.prepare(`UPDATE live_picks SET exchange_odds = ? WHERE id = ?`).run(odds, id);
    this.onChange();
  }

  /** Betfair details are part of a settled pick's money figures (its price, whether it could have been bet): a change to one counts as a result written. */
  private resultsChangedIfSettled(id: number): void {
    const r = this.db.prepare(`SELECT 1 AS x FROM live_picks WHERE id = ? AND COALESCE(result_override, result) IN ('hit', 'miss')`).get(id);
    if (r) this.resultsChanged();
  }

  /**
   * Once only: leagues already not being sent when the "removed from the provider's filter" flag was introduced were
   * switched off there by hand at the time, so they aren't listed as still to do.
   */
  markExistingNoSendLeaguesDone(): void {
    if (this.getSetting("league_ipg_baseline")) return;
    const prefs = this.readLeaguePrefs();
    for (const p of Object.values(prefs.leagues)) if (p.noSend) p.ipgDone = true;
    this.setSetting(LEAGUE_PREFS_KEY, JSON.stringify(prefs));
    this.setSetting("league_ipg_baseline", new Date().toISOString());
  }

  /** Saves a change made on the admin Leagues page. Never deletes any picks. */
  updateLeague(key: string, patch: LeaguePatch): void {
    const prefs = this.readLeaguePrefs();
    const cur: LeaguePref = { ...(prefs.leagues[key] ?? {}) };
    if (patch.hidden !== undefined) {
      if (patch.hidden) cur.hidden = true;
      else delete cur.hidden;
    }
    if (patch.reset === true) cur.resetAt = new Date().toISOString();
    else if (patch.reset === false) delete cur.resetAt;
    if (patch.country !== undefined) {
      const country = patch.country?.trim();
      if (country) cur.countryOverride = country.slice(0, 60);
      else delete cur.countryOverride;
    }
    if (patch.tier !== undefined) {
      if (patch.tier !== null && Number.isInteger(patch.tier) && patch.tier >= 1 && patch.tier <= 9) cur.tierOverride = patch.tier;
      else delete cur.tierOverride;
    }
    if (patch.noSend !== undefined) {
      if (patch.noSend) cur.noSend = true;
      else delete cur.noSend;
    }
    if (patch.keep !== undefined) {
      if (patch.keep) cur.keep = true;
      else delete cur.keep;
    }
    if (patch.ipgDone !== undefined) {
      if (patch.ipgDone) cur.ipgDone = true;
      else delete cur.ipgDone;
    }
    if (Object.keys(cur).length === 0) delete prefs.leagues[key];
    else prefs.leagues[key] = cur;
    this.setSetting(LEAGUE_PREFS_KEY, JSON.stringify(prefs));
  }

  private readStrategyMerges(): Record<string, string> {
    try {
      const raw = this.getSetting(STRATEGY_MERGES_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      if (parsed && typeof parsed === "object") {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) if (typeof v === "string" && v) out[k] = v;
        return out;
      }
    } catch {
      // Unreadable setting: behave as if nothing was merged.
    }
    return {};
  }

  /** The strategy merges chosen on the Strategies page: lower-case strategy name -> the name it is reported under. */
  getStrategyMerges(): Record<string, string> {
    return this.readStrategyMerges();
  }

  /**
   * Reports strategy `from` under the name of strategy `into` (null undoes it). This only changes how
   * the Dashboard and stats group alerts. The bet feed, stakes and switches are untouched, so each
   * strategy keeps its own switch and stake.
   */
  setStrategyMerge(from: string, into: string | null): { ok: true } | { ok: false; error: string } {
    const seen = new Map(this.listStrategiesSeen().map((x) => [x.label.toLowerCase(), x.label]));
    const fromLabel = seen.get(strategyLabel(from).toLowerCase());
    if (!fromLabel) return { ok: false, error: "That strategy isn't known." };
    const merges = this.readStrategyMerges();
    const fromKey = fromLabel.toLowerCase();

    if (into === null) {
      delete merges[fromKey];
    } else {
      const intoLabel = seen.get(strategyLabel(into).toLowerCase());
      if (!intoLabel) return { ok: false, error: "The strategy to merge into isn't known." };
      if (intoLabel.toLowerCase() === fromKey) return { ok: false, error: "A strategy can't be merged into itself." };
      // Follow any existing merge so everything ends up under one final name.
      let target = intoLabel;
      for (let hops = 0; merges[target.toLowerCase()] && hops < 10; hops++) target = merges[target.toLowerCase()]!;
      if (target.toLowerCase() === fromKey) return { ok: false, error: "That would merge the two into each other." };
      merges[fromKey] = target;
      // Anything that was merged into `from` now follows it to the new name.
      for (const [k, v] of Object.entries(merges)) if (v.toLowerCase() === fromKey) merges[k] = target;
    }
    this.setSetting(STRATEGY_MERGES_KEY, JSON.stringify(merges));
    return { ok: true };
  }

  /** Strategies whose new alerts are dropped on arrival (lower-case name -> display name). */
  getIgnoredStrategies(): Record<string, string> {
    try {
      const raw = this.getSetting(IGNORED_STRATEGIES_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      if (parsed && typeof parsed === "object") {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) if (typeof v === "string" && v) out[k] = v;
        return out;
      }
    } catch {
      // Unreadable setting: nothing is ignored.
    }
    return {};
  }

  isStrategyIgnored(rawStrategy: string): boolean {
    return strategyLabel(rawStrategy).toLowerCase() in this.getIgnoredStrategies();
  }

  /** Starts or stops ignoring new alerts of a strategy. Stored alerts are not touched. */
  setStrategyIgnored(label: string, ignored: boolean): void {
    const clean = strategyLabel(label);
    const map = this.getIgnoredStrategies();
    if (ignored) map[clean.toLowerCase()] = clean;
    else delete map[clean.toLowerCase()];
    this.setSetting(IGNORED_STRATEGIES_KEY, JSON.stringify(map));
  }

  /**
   * Takes a strategy's picks that were already sent to bet out of every result and figure (Dashboard,
   * Trade Log, Win/Loss) once they're older than `olderThanIso`. The pick is kept as a record, only marked
   * "removed from results", so it can be put back from the Results page. Recent ones are left alone so a
   * row the betting software may still be reading never changes. Returns how many were taken out.
   */
  excludeSentPicks(label: string, olderThanIso: string): number {
    const target = strategyLabel(label).toLowerCase();
    const rows = this.db
      .prepare(`SELECT id, strategy FROM live_picks WHERE sent_at IS NOT NULL AND sent_at < ? AND excluded = 0`)
      .all(olderThanIso) as Array<{ id: number; strategy: string }>;
    const ids = rows.filter((r) => strategyLabel(r.strategy).toLowerCase() === target).map((r) => r.id);
    const upd = this.db.prepare(`UPDATE live_picks SET excluded = 1 WHERE id = ?`);
    this.db.transaction(() => {
      for (const id of ids) upd.run(id);
    })();
    if (ids.length > 0) this.resultsChanged();
    return ids.length;
  }

  /**
   * Permanently deletes a strategy's picks that were sent to bet before `beforeIso`, so the strategy disappears
   * completely. Picks sent since then are left alone: they still count towards today's daily limit and the bet
   * feed may still be repeating them. Each one is noted so the catch-up sync can't bring it back.
   * Returns how many were deleted.
   */
  removeSentRecords(label: string, beforeIso: string): number {
    const target = strategyLabel(label).toLowerCase();
    const rows = this.db
      .prepare(`SELECT id, strategy, chat_id, message_id FROM live_picks WHERE sent_at IS NOT NULL AND sent_at < ?`)
      .all(beforeIso) as Array<{ id: number; strategy: string; chat_id: string; message_id: number }>;
    const mine = rows.filter((r) => strategyLabel(r.strategy).toLowerCase() === target);
    const del = this.db.prepare(`DELETE FROM live_picks WHERE id = ?`);
    const note = this.db.prepare(`INSERT OR REPLACE INTO deleted_picks (chat_id, message_id, deleted_at) VALUES (?, ?, ?)`);
    const now = new Date().toISOString();
    this.db.transaction(() => {
      for (const r of mine) {
        note.run(r.chat_id, r.message_id, now);
        del.run(r.id);
      }
    })();
    if (mine.length > 0) this.resultsChanged();
    return mine.length;
  }

  /** Forgets every merge that involves a strategy (used when it is deleted). */
  forgetStrategyMerges(label: string): void {
    const key = strategyLabel(label).toLowerCase();
    const merges = this.readStrategyMerges();
    let changed = false;
    for (const [k, v] of Object.entries(merges)) {
      if (k === key || v.toLowerCase() === key) {
        delete merges[k];
        changed = true;
      }
    }
    if (changed) this.setSetting(STRATEGY_MERGES_KEY, JSON.stringify(merges));
  }

  /**
   * Every strategy with stored picks, for the admin Strategies page. Ignores the Leagues page's choices. With `sinceIso`,
   * alerts and results count only from then (the page's 1D / 7D / 30D / YTD); the strategy list itself is unchanged.
   */
  listStrategiesForAdmin(sinceIso: string | null = null): AdminStrategyRow[] {
    const merges = this.readStrategyMerges();
    const fresh = this.getFreshStart();
    const floor = fresh !== null && sinceIso !== null ? (fresh > sinceIso ? fresh : sinceIso) : (fresh ?? sinceIso);
    const rows = this.db
      .prepare(
        `SELECT strategy, market, excluded, sent_at, first_seen_at, COALESCE(result_override, result) AS result,
                ${LIVE_SQL} AS is_live, ${SIM_SQL} AS is_sim
         FROM live_picks ORDER BY id`,
      )
      .all() as Array<{ strategy: string; market: string | null; excluded: number; sent_at: string | null; first_seen_at: string; result: string | null; is_live: number; is_sim: number }>;
    const out = new Map<string, AdminStrategyRow>();
    for (const r of rows) {
      const label = strategyLabel(r.strategy);
      const key = label.toLowerCase();
      const row =
        out.get(key) ??
        {
          label,
          market: r.market,
          alerts: 0,
          alertsSince: 0,
          hits: 0,
          misses: 0,
          liveHits: 0,
          liveMisses: 0,
          simHits: 0,
          simMisses: 0,
          sent: 0,
          lastAlertAt: r.first_seen_at,
          mergedInto: merges[key] ?? null,
          recordFrom: RECORD_FROM[key] ?? null,
        };
      row.alerts++;
      row.market = r.market ?? row.market;
      if (r.sent_at !== null) row.sent++;
      if (floor === null || r.first_seen_at >= floor) {
        row.alertsSince++;
        if (r.excluded !== 1 && (row.recordFrom === null || r.first_seen_at >= row.recordFrom)) {
          // Live = real money staked (see LIVE_SQL); a pick sent but never placed counts in neither.
          if (r.result === "hit") {
            row.hits++;
            if (r.is_live) row.liveHits++;
            else if (r.is_sim) row.simHits++;
          } else if (r.result === "miss") {
            row.misses++;
            if (r.is_live) row.liveMisses++;
            else if (r.is_sim) row.simMisses++;
          }
        }
      }
      row.lastAlertAt = r.first_seen_at;
      out.set(key, row);
    }
    return [...out.values()].sort((a, b) => a.label.localeCompare(b.label));
  }

  /**
   * Deletes the stored picks of one strategy (matched on its name without any
   * bracketed note). Picks that were already handed to the bet feed are kept,
   * as the record of what was sent. The raw capture log is never touched.
   */
  removeStrategyPicks(label: string): { removed: number; keptBecauseSent: number } {
    const target = label.trim().toLowerCase();
    const rows = this.db.prepare(`SELECT id, strategy, sent_at, chat_id, message_id FROM live_picks`).all() as Array<{
      id: number;
      strategy: string;
      sent_at: string | null;
      chat_id: string;
      message_id: number;
    }>;
    const mine = rows.filter((r) => strategyLabel(r.strategy).toLowerCase() === target);
    const deletable = mine.filter((r) => r.sent_at === null);
    const del = this.db.prepare(`DELETE FROM live_picks WHERE id = ?`);
    const note = this.db.prepare(`INSERT OR REPLACE INTO deleted_picks (chat_id, message_id, deleted_at) VALUES (?, ?, ?)`);
    const now = new Date().toISOString();
    this.db.transaction(() => {
      for (const r of deletable) {
        note.run(r.chat_id, r.message_id, now);
        del.run(r.id);
      }
      // Telegram only ever re-delivers recent messages, so old notes can go.
      this.db.prepare(`DELETE FROM deleted_picks WHERE deleted_at < ?`).run(new Date(Date.now() - 60 * 24 * 3_600_000).toISOString());
    })();
    if (deletable.length > 0) this.resultsChanged();
    return { removed: deletable.length, keptBecauseSent: mine.length - deletable.length };
  }

  /**
   * Sets (or, with null, clears) a hand-made result on one pick. The override
   * survives later edits of the alert, so InPlayGuru's own tick can't undo it.
   * Returns false if there is no such pick.
   */
  /** Marks (or unmarks) a pick as "didn't actually bet". Excluded picks are left out of stats and Win/Loss. */
  setPickExcluded(id: number, excluded: boolean): boolean {
    const info = this.db.prepare(`UPDATE live_picks SET excluded = ? WHERE id = ?`).run(excluded ? 1 : 0, id);
    if (info.changes > 0) this.resultsChanged();
    return info.changes > 0;
  }

  /**
   * Clears a pick from Live's "Waiting for a result" without a result (or, with false, puts it back). It stays stored,
   * counts as neither hit nor miss, and leaves the Dashboard's "awaiting result" count. Returns false if there is no such pick.
   */
  setWaitingCleared(id: number, cleared: boolean): boolean {
    const info = this.db
      .prepare(`UPDATE live_picks SET waiting_cleared_at = ? WHERE id = ?`)
      .run(cleared ? new Date().toISOString() : null, id);
    if (info.changes > 0) this.onChange();
    return info.changes > 0;
  }

  /** Saves (or, with null or an empty list, clears) the Betfair events offered for a pick that wasn't found there. */
  setPickExchangeCandidates(id: number, candidates: Array<{ name: string; id: string }> | null): void {
    this.db
      .prepare(`UPDATE live_picks SET exchange_candidates = ? WHERE id = ?`)
      .run(candidates && candidates.length > 0 ? JSON.stringify(candidates.slice(0, 5)) : null, id);
    this.onChange();
  }

  /**
   * Settles a pick from a score found elsewhere (API-Football) when the alert never brought its own: the alert's text
   * stays as InPlayGuru sent it. Only a pick still without a result; returns false otherwise.
   */
  settleFromScore(id: number, parsed: ParsedAlert, source: string): boolean {
    if (!parsed.ftScore || parsed.result === null) return false;
    const r = this.db
      .prepare(
        `UPDATE live_picks SET ft_score = ?, ht_score = ?, result = ?, status = 'settled', sendable = 0, parsed_json = ?, score_source = ?, updated_at = ?
         WHERE id = ? AND ft_score IS NULL AND result IS NULL AND result_override IS NULL`,
      )
      .run(parsed.ftScore, parsed.htScore, parsed.result, JSON.stringify(parsed), source, new Date().toISOString(), id);
    if (r.changes > 0) this.resultsChanged();
    return r.changes > 0;
  }

  setResultOverride(id: number, result: "hit" | "miss" | null): boolean {
    const info = this.db
      .prepare(`UPDATE live_picks SET result_override = ?, result_override_at = ? WHERE id = ?`)
      .run(result, result === null ? null : new Date().toISOString(), id);
    if (info.changes > 0) this.resultsChanged();
    return info.changes > 0;
  }

  /**
   * Re-reads the stored text of every settled pick with the current parser and
   * updates its result. Run at start-up, so an improvement to how results are
   * worked out also corrects picks that were stored earlier. Hand-made
   * amendments are separate and are never touched. Returns how many results changed.
   */
  recomputeSettledResults(parse: (text: string) => ParsedAlert): number {
    // Every settled pick: those with a full-time score, and those settled at half-time from the alert's own tick
    // (First Half Goal, First Half Corner Race), which never get one.
    const rows = this.db
      // Edge picks (Best Value Cuppa) aren't alerts: their text is a note, and Betfair settles them.
      .prepare(
        `SELECT id, raw_text, result, market, selection, ft_score, ht_score, score_source FROM live_picks
         WHERE (ft_score IS NOT NULL OR result IS NOT NULL) AND chat_id <> '${EDGE_CHAT}'`,
      )
      .all() as Array<{ id: number; raw_text: string; result: string | null; market: string | null; selection: string | null; ft_score: string | null; ht_score: string | null; score_source: string | null }>;
    const upd = this.db.prepare(`UPDATE live_picks SET result = ?, parsed_json = ? WHERE id = ?`);
    // When a rule change moves a strategy to a different bet or line, the stored market and wording follow it.
    const updMarket = this.db.prepare(`UPDATE live_picks SET market = ?, selection = ? WHERE id = ?`);
    let changed = 0;
    for (const r of rows) {
      try {
        // A score from API-Football isn't in the alert's text: read with it added, as when it was settled.
        const p = parse(r.score_source && r.ft_score ? withScoreSummary(r.raw_text, r.ft_score, r.ht_score) : r.raw_text);
        // With a full-time score the rules decide; without one, a result the text no longer gives is kept.
        const result = r.ft_score !== null ? p.result : (p.result ?? r.result);
        upd.run(result, JSON.stringify({ ...p, result }), r.id);
        if ((p.market ?? null) !== (r.market ?? null) || (p.selection ?? null) !== (r.selection ?? null)) updMarket.run(p.market, p.selection, r.id);
        if ((result ?? null) !== (r.result ?? null)) changed++;
      } catch {
        // leave this row as it was
      }
    }
    // The kept figures are keyed by the alert itself, so they would notice; cleared anyway, as every alert was rewritten.
    this.winLossRowMemo.clear();
    this.settledKept = null;
    if (rows.length > 0) this.resultsChanged();
    return changed;
  }

  /**
   * Settled picks (hit or miss, with any hand-made amendment applied) since a
   * date, with just what the Win/Loss figures need: the odds printed in the
   * alert, the line it was on, and the stake if it was actually sent.
   */
  /**
   * Settled picks for the money figures (Win/Loss, Strategies, stop loss, Reconcile, the Members platform). Leagues
   * hidden on the Leagues page are left out, as on the Dashboard, except picks with real money on them (a Betfair bet
   * or one placed by hand), which always count. `includeHiddenLeagues` keeps everything (the Excel download).
   */
  listResultsForWinLoss(sinceIso: string, opts: { ignoreFreshStart?: boolean; includeHiddenLeagues?: boolean } = {}): ResultRows {
    // Reading every settled pick means parsing each one's alert JSON: 1.1 s on the live data (7 Nov 2026), done by each report and
    // by the suggestions (4.3 s in all) on the engine's one thread. So the whole history is read once and kept, brought up to
    // date with only the picks written since (keptSettled), and a window, the fresh start and hidden leagues are filters of it.
    const floor = (opts.ignoreFreshStart ? null : this.floorSince(sinceIso)) ?? sinceIso;
    const rows = this.keptSettled();
    // A hidden league's pick leaves the figures unless real money was staked on it (as readResultsForWinLoss). Each
    // league's key is worked out once per call, not once per pick.
    const prefs = opts.includeHiddenLeagues ? {} : this.readLeaguePrefs().leagues;
    if (!Object.values(prefs).some((p) => p?.hidden === true)) return rows.filter((r) => r.firstSeenAt >= floor);
    const hiddenLeague = new Map<string, boolean>();
    const hidden = (r: ResultRows[number]) => {
      if (r.placement !== "sim" && r.placement !== "notPlaced") return false;
      const at = `${r.competition}\u0001${r.country}`;
      let h = hiddenLeague.get(at);
      if (h === undefined) hiddenLeague.set(at, (h = prefs[leagueIdentity(r.competition, r.country).key]?.hidden === true));
      return h;
    };
    return rows.filter((r) => r.firstSeenAt >= floor && !hidden(r));
  }

  /** Every settled pick, kept (settledKept): read in full the first time, then only the picks changed since. */
  private keptSettled(): ResultRows {
    const seq = (this.db.prepare(`SELECT COALESCE(MAX(seq), 0) AS s FROM settled_changes`).get() as { s: number }).s;
    const betfairFrom = (this.db.prepare(`SELECT ${BETFAIR_FROM_SQL} AS t`).get() as { t: string }).t;
    const kept = this.settledKept;
    const all = { ignoreFreshStart: true, includeHiddenLeagues: true };
    // The change log read first: a write landing after it is taken in next time (reading a pick twice does no harm).
    if (!kept || kept.betfairFrom !== betfairFrom || seq < kept.seq) {
      this.settledKept = { seq, betfairFrom, rows: this.readSettled({ since: "1970-01-01T00:00:00.000Z" }, all) };
    } else if (seq > kept.seq) {
      const ids = (this.db.prepare(`SELECT pick_id FROM settled_changes WHERE seq > ?`).all(kept.seq) as Array<{ pick_id: number }>).map((r) => r.pick_id);
      const changed = new Set(ids);
      const fresh: ResultRows = [];
      for (let i = 0; i < ids.length; i += 500) fresh.push(...this.readSettled({ ids: ids.slice(i, i + 500) }, all));
      const rows = kept.rows.filter((r) => !changed.has(r.id));
      // In the same order as the full read (first_seen_at, then id): the few changed picks put back in their places.
      const before = (a: ResultRows[number], b: ResultRows[number]) => a.firstSeenAt < b.firstSeenAt || (a.firstSeenAt === b.firstSeenAt && a.id < b.id);
      if (fresh.length > 200) {
        rows.push(...fresh);
        rows.sort((a, b) => (before(a, b) ? -1 : before(b, a) ? 1 : 0));
      } else {
        for (const r of fresh) {
          let lo = 0;
          let hi = rows.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (before(rows[mid]!, r)) lo = mid + 1;
            else hi = mid;
          }
          rows.splice(lo, 0, r);
        }
      }
      this.settledKept = { seq, betfairFrom, rows };
    }
    return this.settledKept!.rows;
  }

  /** How many settled picks are kept in memory (listResultsForWinLoss): for the health page. */
  keptResultsCount(): number {
    return this.settledKept?.rows.length ?? 0;
  }

  /** listResultsForWinLoss without the kept copy: reads and parses every settled pick from `sinceIso`. */
  readResultsForWinLoss(sinceIso: string, opts: { ignoreFreshStart?: boolean; includeHiddenLeagues?: boolean } = {}) {
    return this.readSettled({ since: (opts.ignoreFreshStart ? null : this.floorSince(sinceIso)) ?? sinceIso }, opts);
  }

  /** The settled picks from `since`, or the settled ones among `ids`, in order of arrival (first_seen_at, then id). */
  private readSettled(which: { since: string } | { ids: number[] }, opts: { includeHiddenLeagues?: boolean }): Array<{
    id: number;
    firstSeenAt: string;
    strategy: string;
    market: string | null;
    result: "hit" | "miss";
    targetLine: number | null;
    overLine: number | null;
    overOdds: number | null;
    /** For favourite-to-win picks: the favourite's live win price printed in the alert. */
    favouriteOdds: number | null;
    /** For away-win-lay picks: the away side's pre-match win price printed in the alert. */
    layOdds: number | null;
    /** For a Best Value Cuppa pick: which bet it was (market and side), so its record can be split by bet type. */
    edgeBet: { market: string; pick: string } | null;
    /** The league as the alert named it, and its country (for the Leagues page's money figures). */
    competition: string | null;
    country: string | null;
    /** The price the pick's bet actually matched at on Betfair (stake-weighted), when it has one. */
    betOdds: number | null;
    /** The price taken on a bet placed by hand (logged on Live). */
    takenOdds: number | null;
    /** The Betfair back price of the bet the feed would send, read when the alert arrived. */
    exchangeOdds: number | null;
    sentStake: number | null;
    /** True when real money was staked on the pick (placement betfair, manual or legacy): a live bet. */
    sent: boolean;
    /** How the pick was bet: see Placement. */
    placement: Placement;
    /** For a Betfair bet: the amount matched (the real stake), and its profit once every bet on it has settled. */
    betStake: number | null;
    betProfit: number | null;
    /** The simulated bet recorded when the pick arrived, or null (sent, or from before recording existed). */
    sim: SimRecord | null;
    /** Bet by hand from Sim (FeedRow.byHand), and the Sim bet it had, so it still counts in its strategy's Sim record. */
    byHand: boolean;
    simShadow: SimRecord | null;
    /** The alert's score, stats and prices when it fired, for the slices watched on a strategy's card (server/segments.ts). */
    facts: { goalsHome: number | null; goalsAway: number | null; stats: Record<string, [number, number]>; preMatch1x2: [number, number, number] | null; live1x2: [number, number, number] | null; minute: number | null; country: string | null; price?: number | null; sinceGoal?: number | null; youth?: boolean | null; ukHour?: number | null; leagueKey?: string | null } | null;
  }> {
    const rows = this.db
      .prepare(
        // Not the alert's text: only its text_version, to see which picks changed; the text of those is read below.
        `SELECT id, first_seen_at, message_at, strategy, market, COALESCE(result_override, result) AS result, text_version, sent_row, sent_at, sim_row, exchange, manual_bet,
                exchange_odds, competition, country,
                (SELECT SUM(b.matched * b.odds) / SUM(b.matched) FROM betfair_bets b
                  WHERE b.pick_id = live_picks.id AND b.matched > 0 AND b.odds > 1) AS bet_odds,
                (SELECT SUM(b.matched) FROM betfair_bets b WHERE b.pick_id = live_picks.id AND b.matched > 0) AS bet_stake,
                (SELECT CASE WHEN COUNT(*) > 0 AND SUM(CASE WHEN b.status IN ('won', 'lost') THEN 0 ELSE 1 END) = 0 THEN SUM(b.profit) END
                   FROM betfair_bets b WHERE b.pick_id = live_picks.id AND b.matched > 0) AS bet_profit
         FROM live_picks
         WHERE ${"ids" in which ? "id IN (SELECT value FROM json_each(?))" : "first_seen_at >= ?"} AND excluded = 0 AND COALESCE(result_override, result) IN ('hit', 'miss')
         ORDER BY first_seen_at, id`,
      )
      .all("ids" in which ? JSON.stringify(which.ids) : which.since) as Array<{
      id: number;
      first_seen_at: string;
      message_at: string | null;
      strategy: string;
      market: string | null;
      result: "hit" | "miss";
      text_version: number;
      sent_row: string | null;
      sent_at: string | null;
      sim_row: string | null;
      exchange: string | null;
      manual_bet: string | null;
      exchange_odds: number | null;
      bet_odds: number | null;
      bet_stake: number | null;
      bet_profit: number | null;
      competition: string | null;
      country: string | null;
    }>;
    const betfairFrom = (this.db.prepare(`SELECT ${BETFAIR_FROM_SQL} AS t`).get() as { t: string }).t;
    const prefs = this.readLeaguePrefs().leagues;
    const hiddenLeague = (r: { competition: string | null; country: string | null }) =>
      !opts.includeHiddenLeagues && prefs[leagueIdentity(r.competition, r.country).key]?.hidden === true;

    // Each pick is worked out again only when something it's built from changed (the key below); only those picks'
    // alert text is read. Reading every alert's text on each new result held the engine's thread for 2.5 s and churned
    // tens of MB (29 Nov 2026).
    const keyOf = (r: (typeof rows)[number]) =>
      [
        betfairFrom, r.first_seen_at, r.message_at, r.strategy, r.market, r.result, r.text_version, r.sent_row, r.sent_at, r.sim_row, r.exchange, r.manual_bet,
        r.exchange_odds, r.competition, r.country, r.bet_odds, r.bet_stake, r.bet_profit,
      ].join("\u0001");
    const keys = rows.map(keyOf);
    const changed: number[] = [];
    rows.forEach((r, i) => {
      if (this.winLossRowMemo.get(r.id)?.key !== keys[i]) changed.push(r.id);
    });
    const texts = new Map<number, string>();
    const textOf = this.db.prepare(`SELECT id, parsed_json FROM live_picks WHERE id IN (SELECT value FROM json_each(?))`);
    for (let i = 0; i < changed.length; i += 500)
      for (const t of textOf.all(JSON.stringify(changed.slice(i, i + 500))) as Array<{ id: number; parsed_json: string }>) texts.set(t.id, t.parsed_json);

    const work = (r: (typeof rows)[number]) => {
      let targetLine: number | null = null;
      let overLine: number | null = null;
      let overOdds: number | null = null;
      let favouriteOdds: number | null = null;
      let layOdds: number | null = null;
      let edgeBet: { market: string; pick: string } | null = null;
      let facts: { goalsHome: number | null; goalsAway: number | null; stats: Record<string, [number, number]>; preMatch1x2: [number, number, number] | null; live1x2: [number, number, number] | null; minute: number | null; country: string | null; price?: number | null; sinceGoal?: number | null; youth?: boolean | null; ukHour?: number | null; leagueKey?: string | null } | null = null;
      try {
        const p = JSON.parse(texts.get(r.id) ?? "{}") as Partial<ParsedAlert> & { edge?: { bet?: { market?: unknown; pick?: unknown } } };
        facts = {
          goalsHome: typeof p.goalsHome === "number" ? p.goalsHome : null,
          goalsAway: typeof p.goalsAway === "number" ? p.goalsAway : null,
          // Only the stats the slice features read (segments.ts FACT_STATS): this copy is kept in memory, twice.
          stats: factStats(p.stats),
          preMatch1x2: p.odds?.preMatch1x2 ?? null,
          live1x2: p.odds?.live1x2 ?? null,
          minute: typeof p.minute === "number" ? p.minute : null,
          country: r.country ?? null,
          // For slices of one league (segments.ts PLACES).
          leagueKey: r.competition ? shared(leagueIdentity(r.competition, r.country ?? null).key) : null,
          // The alert's own posting time when known: a catch-up sync can store an alert well after it was sent.
          ...extraFacts({ ...p, competition: r.competition, alertAt: r.message_at ?? r.first_seen_at }),
        };
        const eb = p.edge?.bet;
        if (eb && typeof eb.market === "string" && typeof eb.pick === "string") edgeBet = { market: eb.market, pick: eb.pick };
        const pre = p.odds?.preMatch1x2;
        if (p.market === "AWAY_WIN_LAY" && Array.isArray(pre) && typeof pre[2] === "number" && pre[2] > 1) layOdds = pre[2];
        // LAY the next goal: the alert's Over price for its line, as a stand-in until Betfair's own lay price is read.
        if (p.market === "NEXT_GOAL_LAY" && typeof p.odds?.over === "number" && p.odds.overUnderLine === p.targetLine) layOdds = p.odds.over;
        // LAY home win: the alert's live home price, as a stand-in until Betfair's own lay price is read.
        if (p.market === "HOME_WIN_LAY" && typeof p.odds?.live1x2?.[0] === "number" && p.odds.live1x2[0] > 1) layOdds = p.odds.live1x2[0];
        targetLine = typeof p.targetLine === "number" ? p.targetLine : null;
        overLine = typeof p.odds?.overUnderLine === "number" ? p.odds.overUnderLine : null;
        overOdds = typeof p.odds?.over === "number" ? p.odds.over : null;
        const live = p.odds?.live1x2;
        if (p.favourite && Array.isArray(live)) {
          const price = p.favourite === "home" ? live[0] : live[2];
          favouriteOdds = typeof price === "number" && price > 1 ? price : null;
        }
      } catch {
        // leave as null
      }
      const manual = parseManualBet(r.manual_bet);
      let sentStake: number | null = null;
      let byHand = false;
      if (r.sent_row) {
        try {
          const s = JSON.parse(r.sent_row) as { stake?: unknown; byHand?: unknown };
          sentStake = typeof s.stake === "number" && s.stake > 0 ? s.stake : null;
          byHand = s.byHand === true;
        } catch {
          // leave as null
        }
      }
      // A bet placed by hand is what was actually staked, even on a pick the feed also sent.
      if (manual) sentStake = manual.stake;
      const betStake = typeof r.bet_stake === "number" && r.bet_stake > 0 ? Math.round(r.bet_stake * 100) / 100 : null;
      const placement: Placement = manual
        ? "manual"
        : betStake !== null
          ? "betfair"
          : r.sent_at !== null
            ? r.sent_at < betfairFrom
              ? "legacy"
              : "notPlaced"
            : "sim";
      return {
        id: r.id,
        firstSeenAt: r.first_seen_at,
        // Names repeated across thousands of picks are kept once (shared), not once per pick.
        strategy: shared(r.strategy),
        market: shared(r.market),
        result: r.result,
        targetLine,
        overLine,
        overOdds,
        favouriteOdds,
        layOdds,
        edgeBet,
        competition: shared(r.competition),
        country: shared(r.country),
        sentStake,
        sent: isLivePlacement(placement),
        placement,
        betStake,
        betProfit: placement === "betfair" && typeof r.bet_profit === "number" ? Math.round(r.bet_profit * 100) / 100 : null,
        // A simulated bet on a match that wasn't on Betfair could never have been placed.
        // The price actually matched on Betfair, else the price taken on a bet placed by hand.
        betOdds: typeof r.bet_odds === "number" && r.bet_odds > 1 ? Math.round(r.bet_odds * 100) / 100 : null,
        takenOdds: manual?.odds ?? null,
        exchangeOdds: typeof r.exchange_odds === "number" && r.exchange_odds > 1 ? r.exchange_odds : null,
        sim: r.sent_at === null && manual === null ? (r.exchange === "off" ? { stake: null, minPrice: null, skipped: "The match wasn't on Betfair." } : parseSimRow(r.sim_row)) : null,
        byHand,
        simShadow: byHand ? parseSimRow(r.sim_row) : null,
        facts,
      };
    };
    type Row = ReturnType<typeof work>;
    const out: Row[] = [];
    for (const [i, r] of rows.entries()) {
      const key = keys[i]!;
      const kept = this.winLossRowMemo.get(r.id);
      let row: Row;
      if (kept && kept.key === key) row = kept.row as Row;
      else {
        row = work(r);
        this.winLossRowMemo.set(r.id, { key, row });
      }
      // A hidden league's pick leaves the figures unless real money was staked on it. Hidden leagues are a setting, not a
      // column, so this is looked at every time.
      if (hiddenLeague(r) && (row.placement === "sim" || row.placement === "notPlaced")) continue;
      out.push(row);
    }
    return out;
  }

  // ---- Bets placed by hand, and results to review -------------------------------------------------

  /** Logs (or with null, removes) a bet the admin placed by hand on a pick. Returns false for an unknown pick. */
  setManualBet(id: number, bet: { stake: number; odds: number } | null): boolean {
    const value = bet ? JSON.stringify({ stake: bet.stake, odds: bet.odds, at: new Date().toISOString() }) : null;
    const changed = this.db.prepare(`UPDATE live_picks SET manual_bet = ? WHERE id = ?`).run(value, id).changes;
    if (changed > 0) this.resultsChanged();
    return changed > 0;
  }

  /**
   * Picks whose final score gave a different result from the alert's own Hit/Miss tick, not yet looked at: not
   * amended by hand, not removed, and not accepted with "Keep the score's result". Newest first.
   */
  listResultDiscrepancies(limit = 100): LivePick[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM live_picks
         WHERE result_override IS NULL AND review_ok_at IS NULL AND excluded = 0
           AND json_extract(parsed_json, '$.resultSource') = 'score'
           AND json_extract(parsed_json, '$.alertResult') IS NOT NULL
           AND json_extract(parsed_json, '$.alertResult') != json_extract(parsed_json, '$.result')
         ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.toLivePick(r));
  }

  /** Accepts (or with false, un-accepts) a pick's result after reviewing a discrepancy. */
  setResultReviewed(id: number, ok: boolean): boolean {
    const changed = this.db.prepare(`UPDATE live_picks SET review_ok_at = ? WHERE id = ?`).run(ok ? new Date().toISOString() : null, id).changes;
    if (changed > 0) this.onChange();
    return changed > 0;
  }

  // ---- Betfair competitions -------------------------------------------------------------------

  /** Records the competitions Betfair lists now: new ones are added, known ones get today's name and last-seen time. */
  saveBetfairCompetitions(list: Array<{ id: string; name: string; region: string | null; marketCount: number }>, seenAt: string): number {
    const upsert = this.db.prepare(
      `INSERT INTO betfair_competitions (id, name, region, market_count, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, region = excluded.region, market_count = excluded.market_count, last_seen = excluded.last_seen`,
    );
    this.db.transaction(() => {
      for (const c of list) upsert.run(c.id, c.name, c.region, c.marketCount, seenAt, seenAt);
    })();
    if (list.length > 0) this.onChange();
    return list.length;
  }

  listBetfairCompetitions(): BetfairCompetition[] {
    const rows = this.db.prepare(`SELECT * FROM betfair_competitions ORDER BY name`).all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      region: (r.region as string | null) ?? null,
      marketCount: Number(r.market_count),
      firstSeen: String(r.first_seen),
      lastSeen: String(r.last_seen),
    }));
  }

  // ---- Horses -------------------------------------------------------------------------------

  listHorseBets(): HorseBet[] {
    const rows = this.db.prepare(`SELECT * FROM horse_bets ORDER BY day, rank`).all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      day: String(r.day),
      rank: Number(r.rank) as HorseBet["rank"],
      horse: (r.horse as string | null) ?? null,
      course: (r.course as string | null) ?? null,
      stake: Number(r.stake),
      betType: r.bet_type === "ew" ? "ew" : "win",
      ewFraction: r.ew_fraction === null || r.ew_fraction === undefined ? null : Number(r.ew_fraction),
      ewPlaces: r.ew_places === null || r.ew_places === undefined ? null : Number(r.ew_places),
      odds: Number(r.odds),
      oddsText: String(r.odds_text),
      result: String(r.result) as HorseBet["result"],
    }));
  }

  listHorseDays(): HorseDay[] {
    const rows = this.db.prepare(`SELECT day, yankee_stake FROM horse_days ORDER BY day`).all() as Array<{ day: string; yankee_stake: number | null }>;
    return rows.map((r) => ({ day: r.day, yankeeStake: r.yankee_stake }));
  }

  /** Writes one day's choices: adds or changes each, or removes it. A changed stake or price resets the result. */
  saveHorseDay(
    day: string,
    rows: Array<
      | { rank: number; horse: string | null; course?: string | null; stake: number; odds: number; oddsText: string; betType: string; ewFraction: number | null; ewPlaces: number | null }
      | { rank: number; remove: true }
    >,
    yankeeStake: number | null = null,
  ): void {
    const now = new Date().toISOString();
    const upsert = this.db.prepare(
      `INSERT INTO horse_bets (day, rank, horse, course, stake, odds, odds_text, bet_type, ew_fraction, ew_places, result, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
       ON CONFLICT(day, rank) DO UPDATE SET horse = excluded.horse, course = excluded.course, stake = excluded.stake, odds = excluded.odds,
         odds_text = excluded.odds_text, bet_type = excluded.bet_type, ew_fraction = excluded.ew_fraction, ew_places = excluded.ew_places,
         updated_at = excluded.updated_at,
         result = CASE WHEN horse_bets.stake = excluded.stake AND horse_bets.odds = excluded.odds AND horse_bets.bet_type = excluded.bet_type
                        AND COALESCE(horse_bets.ew_fraction, 0) = COALESCE(excluded.ew_fraction, 0)
                       THEN horse_bets.result ELSE 'pending' END`,
    );
    const del = this.db.prepare(`DELETE FROM horse_bets WHERE day = ? AND rank = ?`);
    this.db.transaction(() => {
      for (const r of rows) {
        if ("remove" in r) del.run(day, r.rank);
        else upsert.run(day, r.rank, r.horse, r.course ?? null, r.stake, r.odds, r.oddsText, r.betType, r.ewFraction, r.ewPlaces, now);
      }
      if (yankeeStake === null) this.db.prepare(`DELETE FROM horse_days WHERE day = ?`).run(day);
      else this.db.prepare(`INSERT INTO horse_days (day, yankee_stake) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET yankee_stake = excluded.yankee_stake`).run(day, yankeeStake);
    })();
    this.onChange();
  }

  /** Every racecourse used so far, most used first: the quick picks when entering a day. */
  listHorseCourses(): Array<{ course: string; bets: number }> {
    return this.db
      .prepare(`SELECT course, COUNT(*) AS bets FROM horse_bets WHERE course IS NOT NULL AND course <> '' GROUP BY lower(course) ORDER BY bets DESC, MAX(day) DESC`)
      .all() as Array<{ course: string; bets: number }>;
  }

  /** Replaces a day's suggested picks (an import is always the whole day, so a re-run corrects an earlier one). */
  replaceHorseSuggestions(day: string, picks: HorseSuggestion[], at: string): void {
    const ins = this.db.prepare(
      `INSERT INTO horse_suggestions (day, rank, horse, course, race_time, odds_text, bet_type, ew_places, points, source, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM horse_suggestions WHERE day = ?`).run(day);
      this.db.prepare(`DELETE FROM horse_tip_log WHERE day = ?`).run(day);
      const log = this.db.prepare(
        `INSERT INTO horse_tip_log (day, rank, horse, course, race_time, odds_text, bet_type, ew_places, source, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const p of picks) {
        ins.run(day, p.rank, p.horse, p.course, p.raceTime, p.oddsText, p.betType, p.ewPlaces, p.points, p.source, at);
        log.run(day, p.rank, p.horse, p.course, p.raceTime, p.oddsText, p.betType, p.ewPlaces, p.source, at);
      }
      // Old suggestions are of no use after a few days.
      this.db.prepare(`DELETE FROM horse_suggestions WHERE day < date(?, '-7 days')`).run(day);
    })();
    this.onChange();
  }

  /**
   * For each pick handed over to bet since `sinceIso` that has a Betfair bet: when the alert was posted (Telegram's
   * time), received, handed over, and when the first Betfair bet for it was placed. The Today page's speed figures.
   */
  listBetTimings(sinceIso: string): Array<{ id: number; strategy: string; postedAt: string | null; receivedAt: string; sentAt: string | null; placedAt: string | null }> {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.strategy, p.message_at, p.first_seen_at, p.sent_at, MIN(b.placed_at) AS placed_at
           FROM live_picks p JOIN betfair_bets b ON b.pick_id = p.id
          WHERE p.first_seen_at >= ? AND p.sent_at IS NOT NULL
          GROUP BY p.id`,
      )
      .all(sinceIso) as Array<{ id: number; strategy: string; message_at: string | null; first_seen_at: string; sent_at: string | null; placed_at: string | null }>;
    return rows.map((r) => ({ id: r.id, strategy: r.strategy, postedAt: r.message_at, receivedAt: r.first_seen_at, sentAt: r.sent_at, placedAt: r.placed_at }));
  }

  /** Replaces the Edge cards: the given ones are written, and cards for fixtures that kicked off before `dropBefore` go. */
  replaceEdgeCards(cards: Array<{ key: string; kickoff: string; json: string }>, dropBefore: string): void {
    const put = this.db.prepare(`INSERT INTO edge_cards (fixture_key, kickoff, card_json) VALUES (?, ?, ?) ON CONFLICT(fixture_key) DO UPDATE SET kickoff = excluded.kickoff, card_json = excluded.card_json`);
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM edge_cards WHERE kickoff < ?`).run(dropBefore);
      for (const c of cards) put.run(c.key, c.kickoff, c.json);
    })();
    this.onChange();
  }

  listEdgeCards(fromIso: string): Array<{ key: string; kickoff: string; json: string }> {
    return (this.db.prepare(`SELECT fixture_key AS key, kickoff, card_json AS json FROM edge_cards WHERE kickoff >= ? ORDER BY kickoff`).all(fromIso) as Array<{
      key: string;
      kickoff: string;
      json: string;
    }>);
  }

  /** Which price checks are already stored for these picks, as "pickId:kind". */
  priceChecksDone(ids: number[]): Set<string> {
    if (ids.length === 0) return new Set();
    const rows = this.db
      .prepare(`SELECT pick_id, kind FROM pick_price_checks WHERE pick_id IN (${ids.map(() => "?").join(",")})`)
      .all(...ids) as Array<{ pick_id: number; kind: string }>;
    return new Set(rows.map((r) => `${r.pick_id}:${r.kind}`));
  }

  savePriceCheck(c: { pickId: number; kind: string; strategy: string; entry: number; later: number | null; at: string; priceSide?: "back" | "lay" }): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO pick_price_checks (pick_id, kind, strategy, entry, later, at, price_side) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(c.pickId, c.kind, c.strategy, c.entry, c.later, c.at, c.priceSide ?? null);
    this.onChange();
  }

  /** The stored price checks from `sinceIso`, with the pick's market (null when the pick has since been deleted). */
  listPriceChecks(sinceIso: string): Array<{ pickId: number; kind: "t2" | "t5" | "ko"; strategy: string; entry: number; later: number | null; at: string; priceSide: "back" | "lay" | null; market: string | null }> {
    const rows = this.db
      .prepare(`SELECT c.*, p.market AS pick_market FROM pick_price_checks c LEFT JOIN live_picks p ON p.id = c.pick_id WHERE c.at >= ? ORDER BY c.at`)
      .all(sinceIso) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      pickId: Number(r.pick_id),
      kind: String(r.kind) as "t2" | "t5" | "ko",
      strategy: String(r.strategy),
      entry: Number(r.entry),
      later: typeof r.later === "number" ? r.later : null,
      at: String(r.at),
      priceSide: r.price_side === "back" || r.price_side === "lay" ? r.price_side : null,
      market: typeof r.pick_market === "string" ? r.pick_market : null,
    }));
  }

  /** Every pick ever fetched, newest day first. */
  listHorseTipLog(): Array<{ day: string; rank: number; horse: string; course: string | null; raceTime: string | null; oddsText: string | null; betType: "win" | "ew"; ewPlaces: number | null; importedAt: string }> {
    const rows = this.db.prepare(`SELECT * FROM horse_tip_log ORDER BY day DESC, rank`).all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      day: String(r.day),
      rank: Number(r.rank),
      horse: String(r.horse),
      course: (r.course as string | null) ?? null,
      raceTime: (r.race_time as string | null) ?? null,
      oddsText: (r.odds_text as string | null) ?? null,
      betType: r.bet_type === "ew" ? "ew" : "win",
      ewPlaces: r.ew_places === null || r.ew_places === undefined ? null : Number(r.ew_places),
      importedAt: String(r.imported_at),
    }));
  }

  /** Records what became of a tipped horse (horse-bsp.ts); a later run for the same tip replaces it. */
  setHorseTipResult(r: { day: string; rank: number; result: "won" | "lost" | "not found"; bsp: number | null; placed: boolean | null; placeBsp: number | null; source: string }, at = new Date()): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO horse_tip_results (day, rank, result, bsp, placed, place_bsp, source, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(r.day, r.rank, r.result, r.bsp, r.placed === null ? null : r.placed ? 1 : 0, r.placeBsp, r.source, at.toISOString());
  }

  /** What became of each tipped horse so far, newest day first. */
  listHorseTipResults(): Array<{ day: string; rank: number; result: "won" | "lost" | "not found"; bsp: number | null; placed: boolean | null; placeBsp: number | null; source: string; checkedAt: string }> {
    const rows = this.db.prepare(`SELECT * FROM horse_tip_results ORDER BY day DESC, rank`).all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      day: String(r.day),
      rank: Number(r.rank),
      result: r.result === "won" ? "won" : r.result === "lost" ? "lost" : "not found",
      bsp: typeof r.bsp === "number" ? r.bsp : null,
      placed: r.placed === null || r.placed === undefined ? null : Number(r.placed) === 1,
      placeBsp: typeof r.place_bsp === "number" ? r.place_bsp : null,
      source: String(r.source),
      checkedAt: String(r.checked_at),
    }));
  }

  /** Suggested picks from the last few days, oldest first. */
  listHorseSuggestions(): Array<HorseSuggestion & { day: string; importedAt: string }> {
    const rows = this.db.prepare(`SELECT * FROM horse_suggestions ORDER BY day, rank`).all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      day: String(r.day),
      rank: Number(r.rank) as HorseSuggestion["rank"],
      horse: String(r.horse),
      course: (r.course as string | null) ?? null,
      raceTime: (r.race_time as string | null) ?? null,
      oddsText: (r.odds_text as string | null) ?? null,
      betType: r.bet_type === "ew" ? "ew" : "win",
      ewPlaces: r.ew_places === null || r.ew_places === undefined ? null : Number(r.ew_places),
      points: (r.points as string | null) ?? null,
      source: (r.source as string | null) ?? null,
      importedAt: String(r.imported_at),
    }));
  }

  setHorseResult(id: number, result: HorseBet["result"]): boolean {
    const changed = this.db.prepare(`UPDATE horse_bets SET result = ?, updated_at = ? WHERE id = ?`).run(result, new Date().toISOString(), id).changes;
    if (changed > 0) this.onChange();
    return changed > 0;
  }

  // ---- Betfair reconciliation ---------------------------------------------------------------

  /**
   * Adds bets, or merges new details into ones already stored (a bet moves from open to settled; the CSV and Betfair's own
   * API describe the same bet by the same id). A detail the new copy lacks keeps its stored value, so the API (which has
   * no tipster) never wipes what the CSV said. Only rows that actually change are written, so a poll that finds nothing
   * new doesn't mark the database as changed (which would start a backup upload every time).
   * Returns new bets, bets already known, and how many rows were written.
   */
  saveBetfairBets(bets: BetfairBet[], importedAt: string): { added: number; updated: number; changed: number } {
    const read = this.db.prepare(`SELECT * FROM betfair_bets WHERE bet_id = ?`);
    const upsert = this.db.prepare(
      `INSERT INTO betfair_bets (bet_id, placed_at, settled_at, event, market, selection, side, provider, status, stake, matched, odds, profit, imported_at)
       VALUES (@betId, @placedAt, @settledAt, @event, @market, @selection, @side, @provider, @status, @stake, @matched, @odds, @profit, @importedAt)
       ON CONFLICT(bet_id) DO UPDATE SET placed_at = excluded.placed_at, settled_at = excluded.settled_at, event = excluded.event,
         market = excluded.market, selection = excluded.selection, side = excluded.side, provider = excluded.provider,
         status = excluded.status, stake = excluded.stake, matched = excluded.matched, odds = excluded.odds, profit = excluded.profit,
         imported_at = excluded.imported_at`,
    );
    const FIELDS = ["placedAt", "settledAt", "event", "market", "selection", "side", "provider", "status", "stake", "matched", "odds", "profit"] as const;
    const COLUMN: Record<(typeof FIELDS)[number], string> = {
      placedAt: "placed_at", settledAt: "settled_at", event: "event", market: "market", selection: "selection", side: "side",
      provider: "provider", status: "status", stake: "stake", matched: "matched", odds: "odds", profit: "profit",
    };
    let added = 0;
    let updated = 0;
    let changed = 0;
    this.db.transaction(() => {
      for (const b of bets) {
        const row = read.get(b.betId) as Record<string, unknown> | undefined;
        if (!row) {
          added++;
          changed++;
          upsert.run({ ...b, importedAt });
          continue;
        }
        updated++;
        const merged: Record<string, unknown> = { betId: b.betId, importedAt };
        let differs = false;
        for (const f of FIELDS) {
          const old = row[COLUMN[f]] ?? null;
          let next: unknown = b[f] ?? old;
          // A stand-in name ("Market 1.234") never replaces a real one.
          if (f === "event" && typeof next === "string" && next.startsWith("Market ") && old) next = old;
          merged[f] = next;
          if (next !== old) differs = true;
        }
        if (differs) {
          changed++;
          upsert.run(merged);
        }
      }
    })();
    if (changed > 0) this.resultsChanged();
    return { added, updated, changed };
  }

  listBetfairBets(): Array<BetfairBet & { pickId: number | null; importedAt: string; acknowledgedAt: string | null }> {
    const rows = this.db.prepare(`SELECT * FROM betfair_bets ORDER BY COALESCE(placed_at, settled_at), bet_id`).all() as Array<Record<string, unknown>>;
    const num = (v: unknown) => (typeof v === "number" ? v : null);
    const str = (v: unknown) => (typeof v === "string" ? v : null);
    return rows.map((r) => ({
      betId: String(r.bet_id),
      placedAt: str(r.placed_at),
      settledAt: str(r.settled_at),
      event: String(r.event),
      market: str(r.market),
      selection: str(r.selection),
      side: str(r.side),
      provider: str(r.provider),
      status: String(r.status) as BetfairBet["status"],
      stake: num(r.stake),
      matched: num(r.matched),
      odds: num(r.odds),
      profit: num(r.profit),
      pickId: num(r.pick_id),
      importedAt: String(r.imported_at),
      acknowledgedAt: str(r.acknowledged_at),
    }));
  }

  /** Marks unlinked bets as acknowledged (at = now) or puts them back (at = null). Re-importing never changes this. */
  acknowledgeBetfairBets(betIds: string[], at: string | null): number {
    const upd = this.db.prepare(`UPDATE betfair_bets SET acknowledged_at = ? WHERE bet_id = ? AND pick_id IS NULL`);
    let changed = 0;
    this.db.transaction(() => {
      for (const id of betIds) changed += upd.run(at, id).changes;
    })();
    if (changed > 0) this.onChange();
    return changed;
  }

  linkBetfairBets(links: Array<{ betId: string; pickId: number | null }>): void {
    const upd = this.db.prepare(`UPDATE betfair_bets SET pick_id = ? WHERE bet_id = ?`);
    this.db.transaction(() => {
      for (const l of links) upd.run(l.pickId, l.betId);
    })();
    if (links.length > 0) this.resultsChanged();
  }

  /**
   * Every pick ever handed to the bet feed, with the row it was sent as; with `since`, only those sent (or first seen, for one
   * placed by hand) from then on. The Today page asked for all of them (several thousand, each with its row read as JSON) to
   * look at one day's, which held the engine up for half a second every time (7 Nov 2026).
   */
  listSentPicks(since?: string): Array<{
    id: number;
    strategy: string;
    sentAt: string;
    firstSeenAt: string;
    home: string | null;
    away: string | null;
    sentRow: { eventName?: string; selectionName?: string; provider?: string; stake?: number } | null;
    /** Placed by hand (logged on Live), or null. */
    manualBet?: ManualBet | null;
    /** False for a pick only placed by hand (never handed to the bet feed). */
    viaFeed?: boolean;
  }> {
    const rows = (
      since
        ? this.db
            .prepare(
              // Two halves, each by its own index (sent picks by sent_at; picks only placed by hand by first_seen_at): the
              // same rows as COALESCE(sent_at, first_seen_at) >= since, which no index can serve, so every pick was read.
              `SELECT id, strategy, sent_at, manual_bet, first_seen_at, home, away, sent_row, sent_at AS sort_at FROM live_picks INDEXED BY idx_live_picks_sent_at
               WHERE sent_at >= @since
               UNION ALL
               SELECT id, strategy, sent_at, manual_bet, first_seen_at, home, away, sent_row, first_seen_at AS sort_at FROM live_picks INDEXED BY idx_live_picks_first_seen
               WHERE first_seen_at >= @since AND sent_at IS NULL AND manual_bet IS NOT NULL
               ORDER BY sort_at, id`,
            )
            .all({ since })
        : // Every one: a single pass over the table is quicker than the two indexes.
          this.db
            .prepare(
              `SELECT id, strategy, sent_at, manual_bet, first_seen_at, home, away, sent_row FROM live_picks
               WHERE sent_at IS NOT NULL OR manual_bet IS NOT NULL ORDER BY COALESCE(sent_at, first_seen_at), id`,
            )
            .all()
    ) as Array<{ id: number; strategy: string; sent_at: string | null; manual_bet: string | null; first_seen_at: string; home: string | null; away: string | null; sent_row: string | null }>;
    return rows.map((r) => {
      let sentRow = null;
      try {
        sentRow = r.sent_row ? (JSON.parse(r.sent_row) as { eventName?: string; selectionName?: string; provider?: string; stake?: number }) : null;
      } catch {
        // leave as null
      }
      const manual = parseManualBet(r.manual_bet);
      // A pick never sent but placed by hand is "sent" from when its alert arrived, so a bet on it can still be linked.
      return {
        id: r.id,
        strategy: r.strategy,
        sentAt: r.sent_at ?? r.first_seen_at,
        firstSeenAt: r.first_seen_at,
        home: r.home,
        away: r.away,
        sentRow,
        manualBet: manual,
        viaFeed: r.sent_at !== null,
      };
    });
  }

  // ---- website users -------------------------------------------------------------------------

  private toAppUser(r: Record<string, unknown>): AppUserRow {
    return {
      id: Number(r.id),
      email: String(r.email),
      name: String(r.name ?? ""),
      username: r.username === null || r.username === undefined ? null : String(r.username),
      passwordHash: String(r.password_hash),
      pages: String(r.pages ?? "[]"),
      active: Number(r.active) === 1,
      sessionVersion: Number(r.session_version),
      createdAt: String(r.created_at),
      lastLoginAt: r.last_login_at === null || r.last_login_at === undefined ? null : String(r.last_login_at),
    };
  }

  /** Adds a user with no page access yet. Returns null when that email or username is already taken. */
  createAppUser(email: string, name: string, passwordHash: string, username: string | null = null): AppUserRow | null {
    try {
      const info = this.db
        .prepare(`INSERT INTO app_users (email, name, username, password_hash, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run(email, name, username, passwordHash, new Date().toISOString());
      this.onChange();
      return this.getAppUserById(Number(info.lastInsertRowid));
    } catch (err) {
      if (err instanceof Error && /UNIQUE/i.test(err.message)) return null;
      throw err;
    }
  }

  getAppUserByEmail(email: string): AppUserRow | null {
    const r = this.db.prepare(`SELECT * FROM app_users WHERE email = ?`).get(email) as Record<string, unknown> | undefined;
    return r ? this.toAppUser(r) : null;
  }

  getAppUserByUsername(username: string): AppUserRow | null {
    const r = this.db.prepare(`SELECT * FROM app_users WHERE username = ? COLLATE NOCASE`).get(username) as Record<string, unknown> | undefined;
    return r ? this.toAppUser(r) : null;
  }

  getAppUserById(id: number): AppUserRow | null {
    const r = this.db.prepare(`SELECT * FROM app_users WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return r ? this.toAppUser(r) : null;
  }

  listAppUsers(): AppUserRow[] {
    return (this.db.prepare(`SELECT * FROM app_users ORDER BY created_at DESC, id DESC`).all() as Array<Record<string, unknown>>).map((r) => this.toAppUser(r));
  }

  /** Changes only the fields given. signOutEverywhere makes every existing sign-in for this user invalid. */
  updateAppUser(
    id: number,
    patch: { name?: string; pages?: string; active?: boolean; passwordHash?: string; signOutEverywhere?: boolean },
  ): boolean {
    const sets: string[] = [];
    const values: Array<string | number> = [];
    if (patch.name !== undefined) { sets.push("name = ?"); values.push(patch.name); }
    if (patch.pages !== undefined) { sets.push("pages = ?"); values.push(patch.pages); }
    if (patch.active !== undefined) { sets.push("active = ?"); values.push(patch.active ? 1 : 0); }
    if (patch.passwordHash !== undefined) { sets.push("password_hash = ?"); values.push(patch.passwordHash); }
    if (patch.signOutEverywhere || patch.passwordHash !== undefined || patch.active === false) sets.push("session_version = session_version + 1");
    if (sets.length === 0) return this.getAppUserById(id) !== null;
    const info = this.db.prepare(`UPDATE app_users SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
    if (info.changes > 0) this.onChange();
    return info.changes > 0;
  }

  /** Deliberately does not trigger a backup: a sign-in shouldn't upload the database. */
  touchAppUserLogin(id: number): void {
    this.db.prepare(`UPDATE app_users SET last_login_at = ? WHERE id = ?`).run(new Date().toISOString(), id);
  }

  deleteAppUser(id: number): boolean {
    const info = this.db.prepare(`DELETE FROM app_users WHERE id = ?`).run(id);
    if (info.changes > 0) this.onChange();
    return info.changes > 0;
  }

  // ---- fresh start ---------------------------------------------------------------------------

  /**
   * "Fresh start": when set, the Dashboard, hit rates, Win/Loss and profit figures count only alerts that arrived
   * at or after this time. Nothing is deleted, so clearing it brings the older figures straight back.
   */
  getFreshStart(): string | null {
    const raw = this.getSetting("fresh_start");
    if (!raw) return null;
    try {
      const at = (JSON.parse(raw) as { at?: unknown }).at;
      return typeof at === "string" && Number.isFinite(Date.parse(at)) ? at : null;
    } catch {
      return null;
    }
  }

  setFreshStart(at: string | null): void {
    this.setSetting("fresh_start", JSON.stringify(at === null ? {} : { at }));
  }

  /** The later of a "since" time and the fresh start time. Null means "no limit". */
  private floorSince(since: string | null): string | null {
    const floor = this.getFreshStart();
    if (floor === null) return since;
    return since === null || floor > since ? floor : since;
  }

  /**
   * Rows written on this connection so far (SQLite's total_changes()). It goes up with every write, whatever made it,
   * so a figure worked out from the data can be reused for as long as this number stays the same.
   */
  changeCount(): number {
    return (this.db.prepare(`SELECT total_changes() AS n`).get() as { n: number }).n;
  }

  /**
   * Goes up whenever something the money figures are worked out from changes: a pick settles, its result is amended,
   * it is excluded, removed or bet by hand, or a Betfair bet is saved or linked to it. Unlike changeCount it stays the
   * same while alerts only wait for results and background checks write, so the admin's reports can be reused between
   * results (server/report-cache.ts). Settings are checked there separately. Not saved: it starts again with the engine.
   */
  resultsVersion(): number {
    return this.resultWrites;
  }

  /** A pick held back by the clash guard (once per pick; later sightings change nothing). */
  noteClash(pickId: number, againstId: number, pickSide: "back" | "lay", at = new Date()): void {
    const r = this.db
      .prepare(`INSERT OR IGNORE INTO clash_choices (pick_id, against_id, pick_side, seen_at) VALUES (?, ?, ?, ?)`)
      .run(pickId, againstId, pickSide, at.toISOString());
    if (r.changes > 0) this.onChange();
  }

  setClashChoice(pickId: number, side: "back" | "lay" | "first", reason: string, at = new Date()): void {
    this.db.prepare(`UPDATE clash_choices SET side = ?, reason = ?, chosen_at = ? WHERE pick_id = ?`).run(side, reason, at.toISOString(), pickId);
    this.onChange();
  }

  listClashChoices(opts: { unchosen?: boolean } = {}): Array<{ pickId: number; againstId: number; pickSide: "back" | "lay"; seenAt: string; side: "back" | "lay" | "first" | null; reason: string | null }> {
    const rows = this.db
      .prepare(`SELECT * FROM clash_choices ${opts.unchosen ? "WHERE side IS NULL" : ""} ORDER BY seen_at`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      pickId: r.pick_id as number,
      againstId: r.against_id as number,
      pickSide: r.pick_side as "back" | "lay",
      seenAt: r.seen_at as string,
      side: (r.side as "back" | "lay" | "first" | null) ?? null,
      reason: (r.reason as string | null) ?? null,
    }));
  }

  /** resultsVersion plus the newest alert: changes when a result is written or a new alert is stored, not on other writes. */
  picksVersion(): string {
    const row = this.db.prepare(`SELECT MAX(id) AS id FROM live_picks`).get() as { id: number | null };
    return `${this.resultWrites}:${row.id ?? 0}`;
  }

  /**
   * Results were written through ANOTHER connection to this file (the report worker's copy of the engine's database,
   * server/report-worker.ts): counted for resultsVersion. The settled picks kept here follow such writes by themselves
   * (settled_changes). Nothing is written.
   */
  resultsChangedElsewhere(): void {
    this.resultWrites++;
  }

  /** A money figure's input changed: counted for resultsVersion, and saved in the next backup like any change. */
  private resultsChanged(): void {
    this.resultWrites++;
    this.onChange();
  }

  /**
   * The SQLite connection, for modules that keep their own tables in the same file (the Members platform, see
   * src/members/store.ts), so they are backed up with everything else. Call `changed()` after writing.
   */
  get sqlite(): Database.Database {
    return this.db;
  }

  /** Tells the backup scheduler something was written (for modules writing through `sqlite`). */
  changed(): void {
    this.onChange();
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run(key, value);
    this.onChange();
  }

  /** Claude's per-alert second opinion (server/claude-check.ts): advisory only, never read by the bet feed. */
  saveClaudeVerdict(pickId: number, v: { verdict: ClaudeVerdict["verdict"]; confidence: ClaudeVerdict["confidence"]; note: string; model: string }, at: string): void {
    this.db
      .prepare(
        `INSERT INTO claude_verdicts (pick_id, verdict, confidence, note, model, checked_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(pick_id) DO UPDATE SET verdict = excluded.verdict, confidence = excluded.confidence, note = excluded.note, model = excluded.model, checked_at = excluded.checked_at`,
      )
      .run(pickId, v.verdict, v.confidence, v.note, v.model, at);
    this.onChange();
  }

  getClaudeVerdict(pickId: number): ClaudeVerdict | null {
    const row = this.db.prepare(`SELECT * FROM claude_verdicts WHERE pick_id = ?`).get(pickId) as RawClaudeVerdict | undefined;
    return row ? mapClaudeVerdict(row) : null;
  }

  /** Every stored verdict for these picks, keyed by pick id (for the Live tab's badge, in one query). */
  getClaudeVerdicts(pickIds: number[]): Map<number, ClaudeVerdict> {
    const out = new Map<number, ClaudeVerdict>();
    if (pickIds.length === 0) return out;
    const placeholders = pickIds.map(() => "?").join(",");
    const rows = this.db.prepare(`SELECT * FROM claude_verdicts WHERE pick_id IN (${placeholders})`).all(...pickIds) as RawClaudeVerdict[];
    for (const row of rows) out.set(row.pick_id, mapClaudeVerdict(row));
    return out;
  }

  /**
   * Stamps sent_at, and stores the exact row that was handed over, on picks that
   * haven't been sent before. Already-stamped picks keep their first time and row.
   */
  /** Picks that still need a simulated bet recorded: not sent, not excluded, none recorded yet. */
  listSimCandidates(sinceIso: string): LivePick[] {
    // The same picks as before (the newest 1,000 in the window, then the candidates among them), reading only the
    // candidates' rows: decoding every pick in the window to keep a few took a few hundred ms on each alert.
    const rows = this.db
      .prepare(
        `SELECT * FROM live_picks
         WHERE id IN (SELECT id FROM live_picks WHERE first_seen_at >= ? AND first_seen_at < ? ORDER BY id DESC LIMIT 1000)
           AND sent_at IS NULL AND sim_row IS NULL AND excluded = 0
         ORDER BY id DESC`,
      )
      .all(sinceIso, new Date(Date.now() + 60_000).toISOString()) as Array<Record<string, unknown>>;
    return rows.map((r) => this.toLivePick(r));
  }

  /** Stores simulated bets. Never overwrites one already recorded, and never touches a pick that was sent. */
  setSimRows(items: Array<{ id: number; rowJson: string }>, at: string): void {
    if (items.length === 0) return;
    const stmt = this.db.prepare(`UPDATE live_picks SET sim_row = ?, sim_at = ? WHERE id = ? AND sim_row IS NULL AND sent_at IS NULL`);
    this.db.transaction(() => {
      for (const it of items) stmt.run(it.rowJson, at, it.id);
    })();
    this.onChange();
  }

  /**
   * Adds one Edge value pick (Best Value Cuppa, edge/value-strategy.ts) as a pick of its own, sendable like any alert
   * (it goes out only when the strategy is Live), with its simulated bet recorded when it is in Sim. The same fixture
   * and bet is only ever added once. Returns true when added.
   */
  addEdgePick(p: {
    messageId: number;
    strategy: string;
    selection: string;
    competition: string;
    country: string;
    home: string;
    away: string;
    text: string;
    detail: ParsedAlert;
    event: string;
    eventId: string;
    odds: number;
    /** Null when the strategy is Live: the bet feed handles it, and the Sim recording covers it if it isn't sent. */
    simRowJson: string | null;
    at: string;
    /** False for a pick that must never be sent as a real bet (a tip priced from the channel, not from Betfair). Default true. */
    sendable?: boolean;
  }): boolean {
    const r = this.db
      .prepare(
        `INSERT OR IGNORE INTO live_picks (
           chat_id, message_id, first_seen_at, updated_at, strategy, market, selection, competition, home, away,
           status, sendable, flags_json, parsed_json, raw_text, message_at, country,
           exchange, exchange_event, exchange_odds, exchange_event_id, market_check, sim_row, sim_at
         ) VALUES (?, ?, ?, ?, ?, 'EDGE_VALUE', ?, ?, ?, ?, 'captured', ?, '[]', ?, ?, ?, ?, 'on', ?, ?, ?, 'ok', ?, ?)`,
      )
      .run(EDGE_CHAT, p.messageId, p.at, p.at, p.strategy, p.selection, p.competition, p.home, p.away, p.sendable === false ? 0 : 1, JSON.stringify(p.detail), p.text, p.at, p.country, p.event, p.odds, p.eventId, p.simRowJson, p.simRowJson === null ? null : p.at);
    if (r.changes > 0) this.onChange();
    return r.changes > 0;
  }

  /** Edge value picks not settled yet (with their stored detail, which holds the Betfair market and selection ids). */
  listOpenEdgePicks(): Array<{ id: number; firstSeenAt: string; detail: ParsedAlert }> {
    const rows = this.db
      .prepare(`SELECT id, first_seen_at, parsed_json FROM live_picks WHERE chat_id = ? AND result IS NULL AND result_override IS NULL AND excluded = 0`)
      .all(EDGE_CHAT) as Array<{ id: number; first_seen_at: string; parsed_json: string }>;
    return rows.map((r) => ({ id: r.id, firstSeenAt: r.first_seen_at, detail: JSON.parse(r.parsed_json) as ParsedAlert }));
  }

  /** Settles an Edge value pick from Betfair's result. */
  settleEdgePick(id: number, result: "hit" | "miss", at: string): void {
    this.db.prepare(`UPDATE live_picks SET result = ?, status = 'settled', updated_at = ? WHERE id = ? AND chat_id = ?`).run(result, at, id, EDGE_CHAT);
    this.resultsChanged();
  }

  /** When simulated bets that would have been placed were recorded, from roughly the last day and a half (for the daily limit). */
  recentSimBetTimes(): string[] {
    const since = new Date(Date.now() - 36 * 3_600_000).toISOString();
    const rows = this.db
      // Edge value picks are recorded apart from the alerts' daily limit, so they never crowd out the other Sim strategies.
      .prepare(`SELECT sim_at, sim_row FROM live_picks INDEXED BY idx_live_picks_sim_at WHERE sim_at IS NOT NULL AND sim_at >= ? AND sent_at IS NULL AND chat_id <> ?`)
      .all(since, EDGE_CHAT) as Array<{ sim_at: string; sim_row: string | null }>;
    return rows.filter((r) => parseSimRow(r.sim_row)?.skipped === null).map((r) => r.sim_at);
  }

  markSent(items: Array<{ id: number; rowJson: string }>): void {
    if (items.length === 0) return;
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`UPDATE live_picks SET sent_at = ?, sent_row = ? WHERE id = ? AND sent_at IS NULL`);
    for (const it of items) stmt.run(now, it.rowJson, it.id);
    this.onChange();
  }

  /** sent_at stamps from roughly the last day and a half, for the daily-limit count. */
  recentSentTimes(): string[] {
    const since = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString();
    const rows = this.db
      .prepare(`SELECT sent_at FROM live_picks WHERE sent_at IS NOT NULL AND sent_at >= ?`)
      .all(since) as Array<{ sent_at: string }>;
    return rows.map((r) => r.sent_at);
  }

  /** Replaces one UK day's schedule with a fresh pull from API-Football. */
  replaceScheduleDay(ukDate: string, fixtures: ScheduleFixture[], pulledAt: string): void {
    const del = this.db.prepare(`DELETE FROM schedule_fixtures WHERE uk_date = ?`);
    const ins = this.db.prepare(
      `INSERT OR REPLACE INTO schedule_fixtures
         (uk_date, fixture_id, kickoff, kickoff_ts, status, status_long, league_id, league, country, round, home, away, venue, pulled_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.db.transaction(() => {
      del.run(ukDate);
      for (const f of fixtures) {
        ins.run(ukDate, f.id, f.kickoff, f.timestamp, f.status, f.statusLong, f.leagueId, f.league, f.country, f.round, f.home, f.away, f.venue, pulledAt);
      }
    })();
    this.onChange();
  }

  /** Drops schedule days before `ukDate`, so only a couple of days are ever kept. */
  pruneScheduleBefore(ukDate: string): void {
    const info = this.db.prepare(`DELETE FROM schedule_fixtures WHERE uk_date < ?`).run(ukDate);
    if (info.changes > 0) this.onChange();
  }

  /** One UK day's matches in kick-off order, and when they were pulled (null if that day was never pulled). */
  getScheduleDay(ukDate: string): { fixtures: ScheduleFixture[]; pulledAt: string | null } {
    const rows = this.db
      .prepare(
        `SELECT fixture_id, kickoff, kickoff_ts, status, status_long, league_id, league, country, round, home, away, venue, pulled_at
         FROM schedule_fixtures WHERE uk_date = ? ORDER BY kickoff_ts, country, league, home`,
      )
      .all(ukDate) as Array<{
      fixture_id: number;
      kickoff: string;
      kickoff_ts: number;
      status: string;
      status_long: string;
      league_id: number;
      league: string;
      country: string;
      round: string | null;
      home: string;
      away: string;
      venue: string | null;
      pulled_at: string;
    }>;
    return {
      pulledAt: rows[0]?.pulled_at ?? null,
      fixtures: rows.map((r) => ({
        id: r.fixture_id,
        kickoff: r.kickoff,
        timestamp: r.kickoff_ts,
        status: r.status,
        statusLong: r.status_long,
        leagueId: r.league_id,
        league: r.league,
        country: r.country,
        round: r.round,
        home: r.home,
        away: r.away,
        venue: r.venue,
      })),
    };
  }

  /** Writes a consistent copy of the whole database to `destPath`, safe while the service is running. */
  async snapshotTo(destPath: string): Promise<void> {
    await this.db.backup(destPath);
  }

  private readOnlyNow = false;

  /** True while this container hands over to a newer one (spaces-sync.ts): every change is refused. */
  get readOnly(): boolean {
    return this.readOnlyNow;
  }

  /**
   * A deploy's hand-over (spaces-sync.ts): from here on SQLite itself refuses every change (SQLITE_READONLY), whoever
   * makes it (the website, Telegram, Betfair, a timer), so the last backup holds every change this container took and
   * nothing is written after it. Off again only if the newer container goes away and this one carries on.
   */
  setReadOnly(on: boolean): void {
    this.db.pragma(`query_only = ${on ? "ON" : "OFF"}`);
    this.readOnlyNow = on;
  }

  close(): void {
    this.db.close();
  }
}