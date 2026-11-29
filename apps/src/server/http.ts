/**
 * The engine's HTTP interface. Routes:
 *
 *   GET  /health                               DigitalOcean's health check
 *   POST /webhooks/inplayguru/<path token>     InPlayGuru picks
 *   GET  /internal/picks                        recent captured picks (admin site only)
 *   GET  /internal/live[?hours=N|?date=D]       parsed alerts for the Live tab and Results page, optionally for a window (admin site only)
 *   GET  /internal/live/days                    UK days that have picks, with counts, for the Results page (admin site only)
 *   GET  /internal/stats?days=N|since=ISO[&strategy=X]  hit-rate figures for Dashboard / Strategies, optionally for one strategy (admin site only)
 *   GET  /internal/schedule?date=YYYY-MM-DD     the day's matches from API-Football, for the Schedule tab (admin site only)
 *   GET/POST /internal/fresh-start              count all figures from now (or undo it); nothing is deleted (admin site only)
 *   GET  /internal/notifications               every notification sent to the admin, last 60 days (admin site only)
 *   GET  /internal/lay-groups                  the LAY groups (what each lays and why) and the lay ideas (admin site only)
 *   POST /internal/lay-groups/watch {strategyKey, source, rule, why} · /unwatch {header}   lay an idea in Sim, or stop (admin only)
 *   GET  /internal/clash-check?strategy=X     how X's picks met what is Live now, last 30 days (admin site only)
 *   GET  /internal/strategy-advice             the strategy suggestions on their own, for the menus' count badge (admin site only)
 *   POST /internal/strategy-advice/apply       carry out one strategy suggestion {key, kind} (admin site only)
 *   GET  /internal/leagues                      every league seen, with its hide / reset / country / tier settings (admin site only)
 *   GET  /internal/golden · POST /internal/golden/watch {strategyKey, rule} · /unwatch {strategyKey, id}   Golden (admin only)
 *   GET  /internal/strategies/weeks             each strategy's £ by week, last 7 days and the 28 before (admin only)
 *   GET  /internal/leagues/returns?since=       money by league and strategy within it, and stopped strategies (admin only)
 *   POST /internal/picks/bet-now {pickId, stake?}     bet a Sim pick for real now, with the usual safety checks (admin only)
 *   GET  /internal/leagues/form                 each strategy's verdict in each league and the league-filter backtest (admin only)
 *   POST /internal/leagues/block                stop or restart a strategy in a league {strategy, leagueKey, league, blocked}
 *   POST /internal/leagues/update               hide, reset or re-label one league; never deletes picks (admin site only)
 *   GET  /internal/performance?days=N|since=ISO  totals by league, strategy and alert minute, for the Dashboard's breakdown (admin site only)
 *   GET  /internal/sending                      sending options, preview and status (admin site only)
 *   GET  /internal/agent-dates                  Live/Sim, rule-change, stake-ladder and lock dates, read-only (admin site only)
 *   PUT  /internal/sending                      change the sending options (admin site only)
 *   GET/PUT /internal/winloss                   estimated profit and loss, and its options (admin site only)
 *   GET  /internal/by-method                    bets placed by hand against bets GoalBrew placed, by period (admin site only)
 *   GET/PUT /internal/access                    whether the public pages may be seen signed-out (admin site only)
 *   /internal/users/*                           website user sign-up, sign-in and page access (admin site only; see users-routes.ts)
 *   GET  /internal/strategies[?since=ISO]       every strategy with its counts, switch, stake and merge, counted from `since` (admin site only)
 *   GET  /internal/strategies/equity?label=X    one strategy's running profit pick by pick, with drawdown and losing runs (admin site only)
 *   POST /internal/strategies/ignore            stop or start ignoring a strategy's new alerts (admin site only)
 *   POST /internal/strategies/merge             report one strategy under another's name, or undo that (admin site only)
 *   POST /internal/strategies/remove            delete a strategy's stored picks (admin site only)
 *   POST /internal/picks/result                 amend (or reset) one pick's result (admin site only)
 *   POST /internal/picks/exclude                 mark (or unmark) a pick as "didn't actually bet" (admin site only)
 *   POST /internal/picks/clear-waiting           clear (or put back) a pick on Live's "Waiting for a result": { id, cleared } (admin site only)
 *   GET  /internal/horses                       the admin's daily horse racing bets (admin site only)
 *   PUT  /internal/horses/day                   save one day's NAP / Next best / 3rd / 4th choice and EW Yankee (admin site only)
 *   POST /internal/horses/result                mark one horse bet won, lost, void or pending (admin site only)
 *   POST /imports/betfair/<import token>        the betting software's bet history export (CSV body), posted by tools/bf-import.ps1
 *   POST /internal/betfair/import               the same, uploaded on the admin Reconcile page (admin site only)
 *   GET  /internal/betfair/reconcile            real bets against the app's estimates, per strategy (admin site only)
 *   GET  /internal/betfair/placements           whether each recently sent pick was placed and matched on Betfair (admin site only)
 *   POST /internal/picks/manual-bet             log (or clear) a bet the admin placed by hand on a pick (admin site only)
 *   GET  /internal/betfair/unplaced             sent picks with no Betfair bet 3 minutes on, last 24 hours (admin site only)
 *   POST /internal/betfair/unplaced/clear       clear reviewed picks from that list: { ids } (admin site only)
 *   POST /internal/betfair/unplaced/fix         add Betfair's team spelling to Match names and re-send the pick: { id } (admin site only)
 *   GET  /internal/strategy-names               the names and descriptions the app shows for strategies (admin site only)
 *   POST /internal/strategy-names               change one: { key, name, description }; empty goes back to the default (admin site only)
 *   GET  /internal/push                         the push key and how many devices get notifications (admin site only)
 *   POST /internal/push/subscribe|unsubscribe|test  add or remove a device, or send it a test (admin site only)
 *   GET  /internal/picks/discrepancies          results the alert's own tick disagrees with, still to review (admin site only)
 *   POST /internal/picks/review                 accept a reviewed result (admin site only)
 *   GET/POST /internal/betfair/coverage         which leagues are on Betfair: those your alerts came from, or a pasted list (admin site only)
 *   POST /internal/betfair/match-name           add an "alert name = Betfair name" Match names line and re-link bets (admin site only)
 *   POST /internal/betfair/use-match            a pick not found on Betfair: use one of the events offered: { id, event } (admin site only)
 *   POST /internal/betfair/coverage/override    which Betfair competition a league is: { league, competition | "none" | null } (admin site only)
 *   GET/PUT /internal/direct                    direct betting: mode, limits, readiness, recent bets and webhooks (admin site only)
 *   GET  /internal/direct/export                every direct betting record as CSV, for Excel (admin site only)
 *   GET  /internal/picks/export                 every pick ever received, with stats, prices, results and money, as CSV for Excel (admin site only)
 *   POST /internal/betfair/acknowledge          mark unlinked bets as known (not from the feed), or put them back (admin site only)
 *   POST /internal/telegram/login/start         begin Telegram user-session login
 *   POST /internal/telegram/login/qr            begin a sign-in by QR code instead (no login code needed)
 *   POST /internal/telegram/login/code          submit the SMS/app login code
 *   POST /internal/telegram/login/password      submit the 2FA password, if any
 *   GET  /internal/telegram/login/status        poll login progress
 *   GET  /internal/telegram/login/chats         list chats once logged in
 *   POST /internal/telegram/login/watch         pick which chat to watch and start listening
 *
 * The webhook and feed URLs contain a secret path token, so those URLs are never logged.
 * /internal/* routes are protected separately by ADMIN_INTERNAL_KEY, checked
 * as a Bearer token — they're meant to be called server-to-server by the
 * admin site, not opened directly in a browser.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { TelegramClient } from "telegram";
import { isReadOnlyError, parsePickMode, type EngineDb } from "../storage/engine-db";
import { fixAndResend, listUnplaced, UNPLACED_AFTER_MS, chooseBetfairMatch } from "../betfair/unplaced";
import { listStrategyNames, saveStrategyName } from "../inplayguru/strategy-names";
import { parseSubscription, pushFocused, pushPublicKey, sendPush, setPushFocused, subscribePush } from "./push";
import { buildDailySummary } from "./daily-summary";
import { picksExportCsv } from "./picks-export";
import type { BackupScheduler } from "../storage/spaces-sync";
import type { ServerEnv } from "./server-env";
import { sha256Hex, verifyHmacSignature, verifyPathToken } from "../inplayguru/verify";
import { parseAlert } from "../inplayguru/parse-alert";
import { alertTextFrom, handleVerifiedPick, useWebhookAlert } from "../inplayguru/receiver";
import { directExportCsv, directIsLive, directReadiness, effectiveMode, getDirectSettings, retryDirectBet, saveDirectSettings, stakedToday, wake as wakeDirect } from "../betfair/direct";
import { createTelegramClient } from "../telegram/client";
import { listChats } from "../telegram/chat-list";
import { loginFlow, qrLoginUrl } from "../telegram/session-flow";
import { describeNextCode, describeSentCode } from "../telegram/sent-code";
import { getListenerStatus, startTelegramListener } from "../telegram/listener";
import { telegramHealth } from "./telegram-watchdog";
import { forgetStopLoss, saveStopLossRule } from "../inplayguru/stop-loss";
import { currentStake, getBank } from "../inplayguru/stake";
import { addMatchName, betPickNow, pickSegments, strategyLabel, getSendingSettings, recordSimBets, saveSendingSettings } from "../inplayguru/bet-feed";
import { getPublicView, setPublicView } from "./access-settings";
import { handleUsersRoute } from "./users-routes";
import { ALL_TIME, computeHitRateContext, computePickProfits, computeSinceModeReturns, computeSparks, computeStrategyEquity, computeStrategyForm, computeStrategyReturns, computeWinLoss, getWinLossSettings, saveWinLossSettings } from "./winloss";
import { log } from "./log";
import { cachedReport, cachedReportVia, freshReportVia, clearReportCache, TODAY_TTL_MS } from "./report-cache";
import { reportTimings } from "./report-timings";
import { priceCheckReport } from "../betfair/price-check";
import { liveBetCounter, moneyProblems, unconfirmed } from "./money-guard";
import { loopDelay, timed } from "./loop-delay";
import { recentStalls } from "./stall-profiler";
import { IDLE_MS, reportWorkerReady, reportWorkerStatus } from "./report-client";
import { runReport } from "./reports";
import { adviceFromComputed, AdviceChanged, agentDates, applyAdvice, applyAllAdvice, snoozeAdvice, snoozedAdvice, visibleAdvice, type Advice } from "./strategy-advice";
import { clashCheck } from "./clash-check";
import { autoAdjustLog, autoAdjustOn, protectedKeys } from "./auto-adjust";
import { listChanges, withChangeSource } from "../inplayguru/change-log";
import { horseTipResultsWithPoints } from "./horse-bsp";
import { layIdeas } from "./lay-finder";
import { CANDIDATE_FROM as LAY_CANDIDATE_FROM, FULL_FROM as LAY_FULL_FROM, layGroupRecords, TRIAL_FROM as LAY_TRIAL_FROM } from "./lay-badges";
import { layGroups, unwatchLayGroup, watchLayGroup } from "../inplayguru/lay-groups";
import { computeStrategyWeeks } from "./strategy-weeks";
import { goldenReport, unwatchSegment, watchSegment } from "./golden";
import { setGoldenNotify } from "./golden-notify";
import { similarAlertsFor } from "./similar-alerts";
import { computeByMethod } from "./by-method";
import { computeDripReport } from "./drip-shadow-report";
import { archiveRows, getArchived, setArchived } from "./archive";
import { FEATURES, type Feature, type RuleItem } from "./segments";
import { displayName } from "../inplayguru/strategy-names";
import { leagueFormReport } from "./league-form";
import { getStoredLeagueForm, leagueLevel } from "../inplayguru/league-form";
import { expandLeagueReturns, getLeagueBlocks, setLeagueBlock, type CompactLeagueReturn } from "./league-returns";
import { notPlacedReport, todayAdvice, todayLiveParts, withLiveParts } from "./today";
import { pickDetail } from "./pick-detail";
import { historyStatus, leagueProfiles, loadHistory, SEASONS, testAwayLay } from "../history/football-data";
import { getHorseImportStatus, listHorseBets, listHorseCourses, listHorseDays, parseOdds, RACECOURSES, saveHorseDay, saveHorseSuggestions, setHorseImportStatus, setHorseResult } from "./horses";
import { computeReconcile, decodeCsv, importBetHistory, matchBets, zoneFromName } from "../betfair/reconcile";
import { undoLearnedName } from "../betfair/name-learning";
import { cornerMarketsSeen, getBetfairLinkStatus, getExchangeReader, pickPlacements, requestExchangeCheck, teamMarketsSeen } from "../betfair/exchange";
import { checkLeague, coverageOfAlertLeagues, fixtureLeagueChecker, saveLeagueList, savedListCoverage, setLeagueOverride } from "../betfair/competitions";
import { isUkDate, ukDayBounds } from "./uk-time";
import { addDays, readPullStatus, ukDateOf } from "../fixtures/daily-pull";

const MAX_BODY_BYTES = 64 * 1024;
const WEBHOOK_PREFIX = "/webhooks/inplayguru/";
const BETFAIR_IMPORT_PREFIX = "/imports/betfair/";
/** A bet history export can run to thousands of rows. */
const MAX_IMPORT_BYTES = 8 * 1024 * 1024;

class BodyTooLarge extends Error {}

/** The LAY section: each LAY group (what it lays and why) and the lay ideas not already laid. */
function layReport(db: EngineDb): Record<string, unknown> {
  const groups = layGroups(db);
  const ideas = layIdeas(db);
  const records = new Map(layGroupRecords(db).map((r) => [r.key, r]));
  const laid = new Set(groups.filter((g) => g.lays).map((g) => `${g.lays}#${[...(g.rule ?? [])].sort().join("+")}`));
  const whole = new Set(groups.filter((g) => g.whole && g.lays).map((g) => g.lays!));
  return {
    groups: groups.map((g) => {
      const rec = records.get(g.header.toLowerCase());
      return {
        key: g.header.toLowerCase(),
        header: g.header,
        lays: g.lays,
        laysName: g.lays ? displayName(db, g.lays) : null,
        whole: !!g.whole,
        why: g.why,
        custom: !!g.rule,
        badge: rec ? { status: rec.status, n: rec.n, roi: rec.roi, halves: rec.halves, why: rec.why } : null,
      };
    }),
    ideas: { at: ideas.at, list: ideas.list.filter((i) => !whole.has(i.strategyKey) && !laid.has(`${i.strategyKey}#${[...i.rule].sort().join("+")}`)) },
    candidateFrom: LAY_CANDIDATE_FROM,
    trialFrom: LAY_TRIAL_FROM,
    fullFrom: LAY_FULL_FROM,
  };
}

/**
 * The Strategies page's figures (also the background warmer's, main.ts): every settled pick, read once for the money
 * figures, recent form and sparklines. Exported so the engine can work it out ahead of time, between requests, rather
 * than only when the admin happens to load the page (phase 3 of the 27 Oct 2026 site tidy-up).
 */
/** Each merged strategy's alert and result counts added into the strategy it is merged into (rows are copied, not changed). */
export function foldMergedCounts<T extends { label: string; mergedInto: string | null; alerts: number; alertsSince: number; hits: number; misses: number; liveHits: number; liveMisses: number; simHits: number; simMisses: number; sent: number; lastAlertAt: string }>(list: T[]): T[] {
  const out = list.map((x) => ({ ...x }));
  const byKey = new Map(out.map((x) => [x.label.toLowerCase(), x]));
  for (const child of list) {
    const parent = child.mergedInto ? byKey.get(child.mergedInto.toLowerCase()) : undefined;
    if (!parent || parent.label.toLowerCase() === child.label.toLowerCase()) continue;
    for (const k of ["alerts", "alertsSince", "hits", "misses", "liveHits", "liveMisses", "simHits", "simMisses", "sent"] as const) parent[k] += child[k];
    if (child.lastAlertAt > parent.lastAlertAt) parent.lastAlertAt = child.lastAlertAt;
  }
  return out;
}

export function buildStrategiesReport(db: EngineDb, since: string | null): Record<string, unknown> {
  const { timed, done } = reportTimings("Strategies page data");
  const settings = getSendingSettings(db);
  // A strategy merged into another counts under that one here too, as its "Counted under" badge says (16 Nov 2026: the
  // old per-channel Telegram tips under "Telegram tips"). Its own row stays, with its counts, so the merge can be undone.
  const merges = db.getStrategyMerges();
  const target = (raw: string) => merges[raw.replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim().toLowerCase()];
  const rows = timed("read", () => {
    const all = db.listResultsForWinLoss(ALL_TIME);
    return Object.keys(merges).length === 0 ? all : (all.map((r) => (target(r.strategy) ? { ...r, strategy: target(r.strategy)! } : r)) as typeof all);
  });
  const returns = timed("returns", () => computeStrategyReturns(db, since, { fromRuleChange: true, rows }));
  const form = timed("form", () => computeStrategyForm(db, new Date(), rows));
  const sparks = timed("sparks", () => computeSparks(db, new Date(), rows));
  const today = timed("today", () => computeStrategyReturns(db, ukDayBounds(ukDateOf(new Date())).from, { rows }));
  const modeOf = (key: string): "live" | "sim" => (settings.enabled && settings.strategies[key] === true ? "live" : "sim");
  const currentMode: Record<string, "live" | "sim"> = {};
  for (const key of Object.keys(settings.modeSince)) currentMode[key] = modeOf(key);
  const sinceMode = timed("sinceMode", () => computeSinceModeReturns(db, settings.modeSince, currentMode, rows));
  const strategies = timed("list", () =>
    foldMergedCounts(db.listStrategiesForAdmin(since)).map((x) => ({
      ...x,
      returns: returns[x.label.toLowerCase()] ?? null,
      form: form[x.label.toLowerCase()] ?? null,
      spark: sparks[x.label.toLowerCase()] ?? [],
      today: today[x.label.toLowerCase()] ? { live: today[x.label.toLowerCase()]!.live, sim: today[x.label.toLowerCase()]!.sim } : null,
      sendingOn: settings.strategies[x.label.toLowerCase()] === true,
      mode: modeOf(x.label.toLowerCase()),
      stake: currentStake(db, settings, x.label.toLowerCase()),
      sinceMode: sinceMode[x.label.toLowerCase()] ?? null,
      modeSince: settings.modeSince[x.label.toLowerCase()] ?? null,
    })),
  );
  return { ignored: Object.values(db.getIgnoredStrategies()).sort(), since, strategies, timings: done(), at: new Date().toISOString() };
}

/**
 * Works out the heaviest, most-viewed admin reports ahead of time, so a view is (almost) always a cache hit instead of
 * holding up the engine's one thread (which also places bets) while the admin waits. Call every 30-60s; never throws.
 */
let lastSiteRequest = 0;
/** The site (or the agents) asked the engine for something now. */
export function noteSiteRequest(now = Date.now()): void {
  lastSiteRequest = now;
}
/** Whether the admin site (or the agents) asked the engine for anything in the last `ms`. */
export function siteActiveWithin(ms: number, now = Date.now()): boolean {
  return now - lastSiteRequest < ms;
}

/**
 * Keeps the busiest pages' figures ready, but only while someone is using the site (29 Nov 2026): every 45 s around
 * the clock it kept the report worker from ever sleeping, and the engine's memory with it.
 */
export function warmReportCache(db: EngineDb): void {
  if (!siteActiveWithin(IDLE_MS)) return;
  const failed = (err: unknown) => log.warn(`Warming the report cache failed: ${err instanceof Error ? err.message : String(err)}`);
  // Without the report worker: here and now, as it always was.
  if (!reportWorkerReady()) {
    try {
      cachedReport(db, "today", () => runReport(db, "today", []), Date.now(), TODAY_TTL_MS);
      cachedReport(db, `strategies:null`, () => runReport(db, "strategies", [null]));
      // Today's Suggestions (the route adds them from this one): warmed here, not worked out while the page waits.
      cachedReport(db, "advice", () => runReport(db, "advice", []));
    } catch (err) {
      failed(err);
    }
    return;
  }
  // With it: asked of the worker, one after the other, while this thread carries on.
  (async () => {
    await cachedReportVia(db, "today", "today", [], Date.now(), TODAY_TTL_MS);
    await cachedReportVia(db, `strategies:null`, "strategies", [null]);
    await cachedReportVia(db, "advice", "advice", []);
  })().catch(failed);
}

function send(res: ServerResponse, status: number, body: Record<string, unknown>, closeConnection = false): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(json),
    ...(closeConnection ? { Connection: "close" } : {}),
  });
  res.end(json);
}

function readBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        // Stop buffering and discard the rest, so the 413 reply can still be sent.
        req.removeAllListeners("data");
        req.resume();
        reject(new BodyTooLarge());
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJsonBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const raw = await readBody(req, maxBytes);
  if (raw.length === 0) return {};
  try {
    return JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** Minutes ahead of UTC for an imported file's times (-720 to 840), or null to read them as UK time. */
function parseUtcOffset(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= -720 && n <= 840 ? n : null;
}

/**
 * The check every admin route makes, in one place (it was written out 46 times): answers 500 when the engine has no
 * admin key set, 401 without the right key, and returns false; true when the caller is the admin site.
 */
function requireAdmin(req: IncomingMessage, res: ServerResponse): boolean {
  if (!process.env.ADMIN_INTERNAL_KEY) {
    send(res, 500, { error: "not_configured" });
    return false;
  }
  if (!isAdminAuthorized(req)) {
    send(res, 401, { error: "unauthorized" });
    return false;
  }
  return true;
}

function isAdminAuthorized(req: IncomingMessage): boolean {
  const internalKey = process.env.ADMIN_INTERNAL_KEY;
  if (!internalKey) return false;
  const authHeader = req.headers["authorization"];
  const authValue = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  const provided = authValue?.startsWith("Bearer ") ? authValue.slice(7) : "";
  return verifyPathToken(provided, internalKey);
}

// Holds the client across the multi-step login handshake, and afterwards as
// the live listener connection for the rest of this process's lifetime.
let activeTelegramClient: TelegramClient | null = null;

/**
 * Disconnects a session logged in from the admin's Telegram tab (main.ts: when a newer container takes over, and when
 * stopping). Two containers on one session at once make Telegram cancel it for good (AUTH_KEY_DUPLICATED).
 */
/**
 * Closes a sign-in client for good. GramJS's disconnect() alone leaves its update loop running, which reconnects it
 * within seconds (28 Nov 2026: "Error: TIMEOUT at _updateLoop" from sign-ins already replaced), so destroy() first.
 */
async function closeTelegramClient(client: TelegramClient | null): Promise<void> {
  if (!client) return;
  await client.destroy().catch(() => client.disconnect().catch(() => {}));
}

export async function disconnectLoginClient(): Promise<void> {
  const client = activeTelegramClient;
  activeTelegramClient = null;
  if (client) await client.destroy().catch(() => client.disconnect());
}

/**
 * The last answer to the same request, reused while nothing in the database has changed (and for at most a minute,
 * so figures that move with the clock still roll on). The Dashboard, Strategies and Win/Loss poll every 15-30 seconds,
 * and each answer re-reads every settled pick: between alerts and results the data is the same, so is the answer.
 */
const responseMemo = new WeakMap<EngineDb, Map<string, { version: number | string; at: number; body: Record<string, unknown> }>>();
const MEMO_MAX_AGE_MS = 60_000;

/**
 * `byPicks`: reused while no result is written and no new alert arrives, instead of while nothing at all is written. The
 * engine writes all the time (Telegram sync, backups, checks), so the hit-rate stats and the breakdown (2-3 s together on
 * 16 Nov 2026) were worked out afresh on almost every 30-second poll, holding up alerts and bets each minute.
 */
function memoized(db: EngineDb, key: string, compute: () => Record<string, unknown>, byPicks = false): Record<string, unknown> {
  let byKey = responseMemo.get(db);
  if (!byKey) responseMemo.set(db, (byKey = new Map()));
  const version = byPicks ? db.picksVersion() : db.changeCount();
  const hit = byKey.get(key);
  if (hit && hit.version === version && Date.now() - hit.at < MEMO_MAX_AGE_MS) return hit.body;
  const body = timed(`page ${key}`, compute);
  byKey.set(key, { version, at: Date.now(), body });
  // Oldest first out, so a run of different requests can't grow it without limit.
  if (byKey.size > 100) byKey.delete(byKey.keys().next().value as string);
  return body;
}

/** A "since" query value as an ISO time, or null when missing or not a date. */
function sinceParam(url: URL): string | null {
  const raw = url.searchParams.get("since");
  const ms = raw ? Date.parse(raw) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Now minus `days`, to the whole minute, so the same window asked twice within a minute is the same question. */
function daysBack(days: number): string {
  return new Date(Math.floor((Date.now() - days * 24 * 60 * 60 * 1000) / 60_000) * 60_000).toISOString();
}

/**
 * The reply to a change asked of a container that is handing over to a newer one during a deploy (spaces-sync.ts): its
 * database takes no more changes, so nothing was changed and it is safe to ask again once the new one is up.
 */
export const HANDING_OVER = {
  error: "handing_over",
  message: "GoalBrew is switching to its new version. Nothing was changed: try again in a minute or two.",
} as const;

export function createEngineHttpServer(env: ServerEnv, db: EngineDb, backups: Pick<BackupScheduler, "getStatus">): Server {
  return createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (isReadOnlyError(err)) {
        log.warn(`${req.method} ${(req.url ?? "/").split("?")[0]} refused: handing over to the newer container.`);
        if (!res.headersSent) send(res, 503, { ...HANDING_OVER });
        return;
      }
      log.error(`Unhandled error in request handler: ${err instanceof Error ? err.message : String(err)}`);
      if (!res.headersSent) send(res, 500, { error: "internal_error" });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const rawUrl = req.url ?? "/";
    const path = rawUrl.split("?")[0] ?? "/";
    // The site in use (not DigitalOcean's health check, nor an outside monitor's): the warm-up runs while it is.
    if (path.startsWith("/internal/")) noteSiteRequest();

    // A deploy's hand-over: every change is refused up front, before a route does anything (a bet, a setting), so the
    // website shows why and nothing is half done. Pages still load from this container until the new one is up.
    if (db.readOnly && req.method !== "GET" && req.method !== "HEAD") {
      log.warn(`${req.method} ${path} refused: handing over to the newer container.`);
      send(res, 503, { ...HANDING_OVER });
      return;
    }

    // Anything that may change data (an admin action, an alert, an import) starts the reused reports afresh: before it,
    // and again once it has finished, so a report worked out while it was under way isn't kept (report-cache.ts).
    if (req.method !== "GET" && req.method !== "HEAD") {
      clearReportCache(db);
      res.once("close", () => clearReportCache(db));
    }

    // For an outside uptime monitor: 503 while Telegram alerts aren't arriving (see telegram-watchdog.ts). Not used as
    // DigitalOcean's health check, which must stay on /health.
    if (req.method === "GET" && path === "/health/telegram") {
      const h = telegramHealth(db);
      send(res, h.ok ? 200 : 503, h);
      return;
    }

    if (req.method === "GET" && path === "/health") {
      // Stays 200 even if backups are failing: a failed health check makes
      // DigitalOcean restart the container, which would lose un-backed-up data.
      // Always 200: a failing health check makes DigitalOcean restart the container. Problems are reported, not enforced.
      send(res, 200, {
        ok: true,
        webhooksStored: db.countWebhooks(),
        livePicks: db.countLivePicks(),
        backup: backups.getStatus(),
        // True on the outgoing container during a deploy: it takes no more changes (spaces-sync.ts).
        handingOver: db.readOnly,
        // How long the engine's one thread kept alerts and bets waiting in the last minute (loop-delay.ts), and whether
        // reports are being worked out off it (report-client.ts).
        loop: loopDelay(),
        // The last busy stretches of a second or more, newest first, with the engine functions that held the thread
        // (stall-profiler.ts): only names and times, nothing from the data.
        stalls: recentStalls().slice(0, 10),
        reportWorker: reportWorkerStatus(),
        // The whole engine's memory (the report worker's included), against the container's 1 GB (29 Nov 2026: it ran out).
        memory: (({ rss, heapUsed, external, arrayBuffers }) => ({
          rssMb: Math.round(rss / 1048576),
          heapUsedMb: Math.round(heapUsed / 1048576),
          externalMb: Math.round(external / 1048576),
          arrayBuffersMb: Math.round(arrayBuffers / 1048576),
          // The engine's kept copy of every settled pick (also kept, separately, by the report worker).
          resultsKept: db.keptResultsCount(),
        }))(process.memoryUsage()),
        // Public: whether alerts are being listened for, not which chat (the admin's Telegram status has the detail).
        telegram: (({ watching, lastAlertAt, lastSyncAt, connectError, sessionDead }) => ({ connected: watching !== null, lastAlertAt, lastSyncAt, connectError, sessionDead }))(
          getListenerStatus(),
        ),
      });
      return;
    }

    if (req.method === "GET" && path === "/internal/picks") {
      const internalKey = process.env.ADMIN_INTERNAL_KEY;
      if (!internalKey) {
        log.warn("GET /internal/picks called but ADMIN_INTERNAL_KEY is not set on the engine.");
        send(res, 500, { error: "not_configured" });
        return;
      }
      if (!isAdminAuthorized(req)) {
        send(res, 401, { error: "unauthorized" });
        return;
      }
      const url = new URL(rawUrl, "http://internal");
      const limitParam = Number(url.searchParams.get("limit"));
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 50;
      send(res, 200, { picks: db.listRecentWebhooks(limit) });
      return;
    }

    if (req.method === "GET" && path === "/internal/live") {
      if (!process.env.ADMIN_INTERNAL_KEY) {
        log.warn("GET /internal/live called but ADMIN_INTERNAL_KEY is not set on the engine.");
        send(res, 500, { error: "not_configured" });
        return;
      }
      if (!isAdminAuthorized(req)) {
        send(res, 401, { error: "unauthorized" });
        return;
      }
      const url = new URL(rawUrl, "http://internal");
      const limitParam = Number(url.searchParams.get("limit"));
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 50;
      // Optional window: ?hours=24 (the last 24 hours) or ?date=YYYY-MM-DD (one UK day). Without either, the latest picks.
      const hoursParam = Number(url.searchParams.get("hours"));
      const dateParam = url.searchParams.get("date") ?? "";
      let range: { from: string; to: string } | undefined;
      if (isUkDate(dateParam)) {
        range = ukDayBounds(dateParam);
      } else if (Number.isFinite(hoursParam) && hoursParam > 0) {
        const now = Date.now();
        range = { from: new Date(now - Math.min(hoursParam, 24 * 31) * 3_600_000).toISOString(), to: new Date(now + 60_000).toISOString() };
      }
      const window = range ? `${range.from.slice(0, 16)}:${range.to.slice(0, 16)}` : "latest";
      send(
        res,
        200,
        memoized(db, `live:${limit}:${window}`, () => {
          const t0 = Date.now();
          const picks = db.listLivePicks(limit, range);
          const t1 = Date.now();
          // Profit per settled pick, for the admin's Trade Log. Worked out exactly as Win/Loss does.
          const oldest = picks.reduce<string | null>((min, p) => (min === null || p.firstSeenAt < min ? p.firstSeenAt : min), null);
          const profits = oldest ? computePickProfits(db, oldest) : {};
          const t2 = Date.now();
          // Watched slices each pick is in (e.g. Second Pour's Golden), for the Live tab's badge.
          // How alerts like each one did over the last 30 days (similar-alerts.ts): information only, admin only on the site.
          // The strategy's colour in the pick's league (league-form.ts), for the Live tab's dot: admin only on the site.
          const leagueForm = getStoredLeagueForm(db);
          const leagueOf = (p: (typeof picks)[number]) => {
            const f = leagueForm ? leagueLevel(leagueForm, strategyLabel(p.strategy), p.leagueKey) : null;
            return leagueForm ? { level: f?.level ?? "grey", n: f?.n ?? 0, roi: f?.roi ?? null } : null;
          };
          const body = { picks: picks.map((p) => ({ ...p, pnl: profits[p.id] ?? null, segments: pickSegments(p), similar: similarAlertsFor(db, p), leagueForm: leagueOf(p) })) };
          // The Trade Log was slow to load (3 Nov 2026): say where the time goes when it is, so it can be fixed from the log.
          if (Date.now() - t0 > 500) log.info(`/internal/live ${picks.length} picks took ${Date.now() - t0} ms: read ${t1 - t0}, profits ${t2 - t1}, rest ${Date.now() - t2}.`);
          return body;
        }),
      );
      return;
    }

    if (req.method === "GET" && path === "/internal/live/days") {
      if (!requireAdmin(req, res)) return;
      send(res, 200, { days: db.listPickDays() });
      return;
    }

    if (req.method === "GET" && path === "/internal/stats") {
      if (!process.env.ADMIN_INTERNAL_KEY) {
        log.warn("GET /internal/stats called but ADMIN_INTERNAL_KEY is not set on the engine.");
        send(res, 500, { error: "not_configured" });
        return;
      }
      if (!isAdminAuthorized(req)) {
        send(res, 401, { error: "unauthorized" });
        return;
      }
      const url = new URL(rawUrl, "http://internal");
      const daysParam = Number(url.searchParams.get("days"));
      const days = Number.isFinite(daysParam) && daysParam > 0 ? Math.min(Math.floor(daysParam), 3650) : null;
      const strategy = url.searchParams.get("strategy")?.trim().slice(0, 120) || null;
      const mode = parsePickMode(url.searchParams.get("mode"));
      const since = sinceParam(url) ?? (days === null ? null : daysBack(days));
      send(
        res,
        200,
        memoized(db, `stats:${since}:${strategy ?? ""}:${mode}`, () => ({
          ...db.hitRateStats(days, strategy, mode, since),
          // The odds, break-even hit rate, range, return and profit that the headline figures need beside them.
          context: computeHitRateContext(db, db.statsSettledIds(days, strategy, mode, since), since),
        }), true),
      );
      return;
    }

    if (req.method === "GET" && path === "/internal/performance") {
      if (!process.env.ADMIN_INTERNAL_KEY) {
        log.warn("GET /internal/performance called but ADMIN_INTERNAL_KEY is not set on the engine.");
        send(res, 500, { error: "not_configured" });
        return;
      }
      if (!isAdminAuthorized(req)) {
        send(res, 401, { error: "unauthorized" });
        return;
      }
      const url = new URL(rawUrl, "http://internal");
      const daysParam = Number(url.searchParams.get("days"));
      const days = Number.isFinite(daysParam) && daysParam > 0 ? Math.min(Math.floor(daysParam), 3650) : null;
      const mode = parsePickMode(url.searchParams.get("mode"));
      const since = sinceParam(url) ?? (days === null ? null : daysBack(days));
      send(res, 200, memoized(db, `performance:${since}:${mode}`, () => ({ cells: db.performanceCells(days, mode, since) }), true));
      return;
    }

    if (req.method === "GET" && path === "/internal/schedule") {
      if (!requireAdmin(req, res)) return;
      const url = new URL(rawUrl, "http://internal");
      const today = ukDateOf(new Date());
      const asked = url.searchParams.get("date") ?? "";
      const date = /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : today;
      const day = db.getScheduleDay(date);
      const status = readPullStatus(db);
      // Only games that can be bet: fixtures in leagues not on Betfair (as the Leagues page judges them) are left out.
      const onBetfair = fixtureLeagueChecker(db);
      const fixtures = onBetfair ? day.fixtures.filter((f) => onBetfair(f.league, f.country) !== "not") : day.fixtures;
      send(res, 200, {
        date,
        today,
        tomorrow: addDays(today, 1),
        pulledAt: day.pulledAt,
        fixtures,
        notOnBetfair: day.fixtures.length - fixtures.length,
        betfairChecked: onBetfair !== null,
        pull: {
          configured: Boolean(process.env.API_FOOTBALL_KEY),
          lastSuccessAt: status.lastSuccessAt,
          lastError: status.lastError,
        },
      });
      return;
    }

    if (path === "/internal/fresh-start" && (req.method === "GET" || req.method === "POST")) {
      if (!requireAdmin(req, res)) return;
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.start !== "boolean") {
          send(res, 400, { error: "start_must_be_true_or_false" });
          return;
        }
        db.setFreshStart(body.start ? new Date().toISOString() : null);
        log.info(body.start ? "Fresh start: figures now count from this moment." : "Fresh start undone: all figures count again.");
      }
      send(res, 200, { at: db.getFreshStart() });
      return;
    }

    // Bet a Sim pick for real now (Live: Bet this for real).
    if (req.method === "POST" && path === "/internal/picks/bet-now") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      try {
        const chosen = typeof body.stake === "number" ? body.stake : undefined;
        const row = betPickNow(db, Number(body.pickId), { directLive: effectiveMode(getDirectSettings(db)) === "live" }, new Date(), chosen);
        log.info(`Sim pick ${row.pickId} bet for real by hand: £${row.stake.toFixed(2)} on ${row.eventName} (${row.selectionName}).`);
        wakeDirect();
        send(res, 200, { stake: row.stake, selection: row.selectionName, event: row.eventName });
      } catch (err) {
        send(res, 400, { error: err instanceof Error ? err.message : "Couldn't bet that." });
      }
      return;
    }

    // Retry a bet that wasn't placed (Live: Retry bet).
    if (req.method === "POST" && path === "/internal/direct/retry") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      try {
        const d = retryDirectBet(db, Number(body.pickId));
        send(res, 200, { state: d.state, reason: d.reason });
      } catch (err) {
        send(res, 400, { error: err instanceof Error ? err.message : "Couldn't retry that." });
      }
      return;
    }

    // Focused notifications (push.ts): only the scheduled summaries and safety warnings are sent. GET reads, POST { on } sets.
    if (path === "/internal/push-focus" && (req.method === "GET" || req.method === "POST")) {
      if (!requireAdmin(req, res)) return;
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.on === "boolean") setPushFocused(db, body.on);
      }
      send(res, 200, { focused: pushFocused(db) });
      return;
    }

    // The Notifications page: what was sent, newest first (push.ts logs each one).
    if (req.method === "GET" && path === "/internal/notifications") {
      if (!requireAdmin(req, res)) return;
      send(res, 200, { notifications: db.listPushLog(500) });
      return;
    }

    // The LAY section: each LAY group and the lay ideas (lay-groups.ts, lay-finder.ts).
    if (req.method === "GET" && path === "/internal/lay-groups") {
      if (!requireAdmin(req, res)) return;
      send(res, 200, layReport(db));
      return;
    }
    if (req.method === "POST" && (path === "/internal/lay-groups/watch" || path === "/internal/lay-groups/unwatch")) {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      try {
        if (path.endsWith("/unwatch")) {
          if (typeof body.header !== "string") throw new Error("Which LAY group?");
          unwatchLayGroup(db, body.header);
        } else {
          const rule = Array.isArray(body.rule) ? body.rule : [];
          if (typeof body.strategyKey !== "string" || (body.source !== "NEXT_GOAL" && body.source !== "HOME_TO_WIN") || !rule.every((f) => typeof f === "string" && f in FEATURES))
            throw new Error("Which idea?");
          watchLayGroup(db, body.strategyKey, body.source, rule as Feature[], typeof body.why === "string" ? body.why.slice(0, 300) : "");
        }
        send(res, 200, layReport(db));
      } catch (err) {
        send(res, 400, { error: err instanceof Error ? err.message : "Couldn't do that." });
      }
      return;
    }

    // Before a strategy goes Live: how its picks met what is Live now (clash-check.ts).
    if (req.method === "GET" && path === "/internal/clash-check") {
      if (!requireAdmin(req, res)) return;
      const strategy = new URL(rawUrl, "http://internal").searchParams.get("strategy");
      if (!strategy) {
        send(res, 400, { error: "Which strategy?" });
        return;
      }
      send(res, 200, { ...clashCheck(db, strategy) });
      return;
    }

    // The suggestions on their own: a light call the menus poll for their count badge (Today's summary is much heavier).
    if (req.method === "GET" && path === "/internal/strategy-advice") {
      if (!requireAdmin(req, res)) return;
      // Worked out on the report worker when it is running (reports.ts "advice"); only the cheap last steps run here.
      const computed = (await cachedReportVia(db, "advice", "advice", [])).advice as Advice[];
      send(res, 200, adviceFromComputed(db, computed));
      return;
    }

    // "Ignore for 24 hours" on a suggestion, or { hours: 0 } to bring it back (strategy-advice.ts). Changes no setting.
    if (req.method === "POST" && path === "/internal/strategy-advice/snooze") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      const kinds = ["try-live", "back-to-sim", "stake-up", "stake-down", "league-block", "slice-live", "slice-sim", "slice-stake-up", "slice-stake-down"] as const;
      const kind = kinds.find((k) => k === body.kind);
      if (typeof body.key !== "string" || !kind) {
        send(res, 400, { error: "Which suggestion?" });
        return;
      }
      const hours = typeof body.hours === "number" && body.hours >= 0 && body.hours <= 168 ? body.hours : 24;
      const until = snoozeAdvice(db, { key: body.key, kind, leagueKey: typeof body.league === "string" ? body.league : undefined }, hours);
      log.info(until ? `Suggestion ${kind} for ${body.key} ignored until ${until}.` : `Suggestion ${kind} for ${body.key} brought back.`);
      send(res, 200, { until, advice: visibleAdvice(db), snoozed: snoozedAdvice(db) });
      return;
    }

    // Every suggestion showing, carried out in one go (the admin pressed Apply all and confirmed): strategy-advice.ts.
    if (req.method === "POST" && path === "/internal/strategy-advice/apply-all") {
      if (!requireAdmin(req, res)) return;
      const done = withChangeSource("You (Apply all)", () => applyAllAdvice(db));
      clearReportCache(db);
      log.info(`Apply all: ${done.applied.length} suggestion(s) applied, ${done.failed.length} no longer applied.`);
      send(res, 200, { ...done, advice: visibleAdvice(db) });
      return;
    }

    // A strategy suggestion carried out (the admin pressed Apply on Today): stake ladder, Live or Sim (strategy-advice.ts).
    if (req.method === "POST" && path === "/internal/strategy-advice/apply") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      const kinds = ["try-live", "back-to-sim", "stake-up", "stake-down", "league-block", "slice-live", "slice-sim", "slice-stake-up", "slice-stake-down"] as const;
      const kind = kinds.find((k) => k === body.kind);
      if (typeof body.key !== "string" || !kind) {
        send(res, 400, { error: "Which suggestion?" });
        return;
      }
      try {
        // `expect` is required: what the page was showing ({ to }), so a repeated or stale request changes nothing.
        const exp = body.expect && typeof body.expect === "object" ? (body.expect as { to?: unknown }) : null;
        if (!exp || !("to" in exp)) {
          send(res, 400, { error: "Say what you expect to change: { expect: { to } }." });
          return;
        }
        const done = withChangeSource("You (suggestion)", () => applyAdvice(db, String(body.key), kind, new Date(), typeof body.league === "string" ? body.league : undefined, { to: exp.to }));
        clearReportCache(db);
        send(res, 200, { applied: done, advice: visibleAdvice(db) });
      } catch (err) {
        if (err instanceof AdviceChanged) {
          send(res, 409, { error: err.message });
          return;
        }
        send(res, 400, { error: err instanceof Error ? err.message : "Couldn't apply that." });
      }
      return;
    }

    if (req.method === "GET" && path === "/internal/leagues/form") {
      if (!requireAdmin(req, res)) return;
      send(res, 200, leagueFormReport(db));
      return;
    }

    if (req.method === "GET" && path === "/internal/leagues") {
      if (!requireAdmin(req, res)) return;
      send(res, 200, { leagues: db.listLeaguesForAdmin() });
      return;
    }

    // Golden: watched slices, their status and the finder's suggestions (golden.ts); watch or stop one.
    if (path === "/internal/golden" || path === "/internal/golden/watch" || path === "/internal/golden/unwatch" || path === "/internal/golden/notify") {
      if (!requireAdmin(req, res)) return;
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        try {
          if (path === "/internal/golden/notify") {
            // { strategyKey, id, on } for one slice's notifications, and/or { quiet } for quiet hours (golden-notify.ts).
            const slice = typeof body.strategyKey === "string" && typeof body.id === "string" && typeof body.on === "boolean" ? { strategyKey: body.strategyKey, id: body.id, on: body.on } : undefined;
            const quiet = typeof body.quiet === "boolean" ? body.quiet : undefined;
            // { allSlices } every watched slice counts; { hotToday } alerts from a strategy doing well today.
            const allSlices = typeof body.allSlices === "boolean" ? body.allSlices : undefined;
            const hotToday = typeof body.hotToday === "boolean" ? body.hotToday : undefined;
            // { leagues: "off" | "notRed" | "greenOnly" } and { holdingOnly } (golden-notify.ts).
            const leagues = body.leagues === "off" || body.leagues === "notRed" || body.leagues === "greenOnly" ? body.leagues : undefined;
            const holdingOnly = typeof body.holdingOnly === "boolean" ? body.holdingOnly : undefined;
            if (!slice && quiet === undefined && allSlices === undefined && hotToday === undefined && leagues === undefined && holdingOnly === undefined) throw new Error("What should change?");
            setGoldenNotify(db, { slice, quiet, allSlices, hotToday, leagues, holdingOnly });
          } else if (typeof body.strategyKey !== "string") throw new Error("Which strategy?");
          else if (path === "/internal/golden/watch") watchSegment(db, body.strategyKey, body.rule as RuleItem[]);
          else if (path === "/internal/golden/unwatch") unwatchSegment(db, body.strategyKey, String(body.id ?? ""));
          else throw new Error("Not found");
        } catch (err) {
          send(res, 400, { error: err instanceof Error ? err.message : "Couldn't change that." });
          return;
        }
      }
      // After a change, worked out anew; otherwise reused for up to a minute (report-cache.ts).
      send(res, 200, req.method === "GET" ? await cachedReportVia(db, "golden", "golden", []) : runReport(db, "golden", []));
      return;
    }

    // Strategies → Weekly: each strategy's £ week by week, the last 7 days and the 4 weeks before (strategy-weeks.ts).
    if (req.method === "GET" && path === "/internal/strategies/weeks") {
      if (!requireAdmin(req, res)) return;
      send(
        res,
        200,
        // The UK day is in the key, so a new week starts at midnight on Monday even with no new results.
        await cachedReportVia(db, `strategy-weeks:${ukDateOf(new Date())}`, "strategy-weeks", []),
      );
      return;
    }

    // Leagues → Profit: money by league and by strategy within each, plus which strategies are stopped where.
    if (req.method === "GET" && path === "/internal/leagues/returns") {
      if (!requireAdmin(req, res)) return;
      const params = new URL(rawUrl, "http://internal").searchParams;
      const sinceParam = params.get("since");
      const sinceMs = sinceParam ? Date.parse(sinceParam) : NaN;
      const since = Number.isFinite(sinceMs) ? new Date(sinceMs).toISOString() : null;
      // Worked out on the report worker and reused like the other reports: on this thread it held up alerts and bets for
      // 3.8 s on every view (stall tracking, 29 Nov 2026). Which strategies are stopped where is read fresh.
      const body = await cachedReportVia(db, `league-returns:${since}`, "league-returns", [since]);
      // The site asks for the compact form (compact=1) and writes it back out itself. A site from before 29 Nov 2026
      // doesn't (for a minute or two during a deploy): it gets the figures in full, as before.
      if (params.get("compact") === "1") send(res, 200, { ...body, blocks: getLeagueBlocks(db) });
      else {
        const { format: _format, leagues, ...rest } = body;
        send(res, 200, { ...rest, leagues: expandLeagueReturns(leagues as CompactLeagueReturn[]), blocks: getLeagueBlocks(db) });
      }
      return;
    }

    // Stop or restart one strategy in one league (Leagues → Profit).
    if (req.method === "POST" && path === "/internal/leagues/block") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      if (typeof body.strategy !== "string" || typeof body.leagueKey !== "string" || typeof body.league !== "string" || typeof body.blocked !== "boolean") {
        send(res, 400, { error: "strategy, leagueKey, league and blocked are needed" });
        return;
      }
      setLeagueBlock(db, body.strategy, body.leagueKey, body.league.slice(0, 200), body.blocked);
      send(res, 200, { blocks: getLeagueBlocks(db) });
      return;
    }

    if (req.method === "POST" && path === "/internal/leagues/update") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      const key = typeof body.key === "string" ? body.key.trim() : "";
      if (!key || key.length > 200) {
        send(res, 400, { error: "key_required" });
        return;
      }
      const patch: { hidden?: boolean; reset?: boolean; country?: string | null; tier?: number | null; noSend?: boolean; keep?: boolean; ipgDone?: boolean } = {};
      if (typeof body.hidden === "boolean") patch.hidden = body.hidden;
      if (typeof body.reset === "boolean") patch.reset = body.reset;
      if (typeof body.country === "string" || body.country === null) patch.country = body.country;
      if (typeof body.tier === "number" || body.tier === null) patch.tier = body.tier;
      if (typeof body.noSend === "boolean") patch.noSend = body.noSend;
      if (typeof body.keep === "boolean") patch.keep = body.keep;
      if (typeof body.ipgDone === "boolean") patch.ipgDone = body.ipgDone;
      db.updateLeague(key, patch);
      log.info(`League "${key}" updated from the admin Leagues page (${Object.keys(patch).join(", ") || "no changes"}).`);
      send(res, 200, { ok: true });
      return;
    }

    // The automatic import: a script beside the betting software posts its bet history export here (see tools/bf-import.ps1).
    if (req.method === "POST" && path.startsWith(BETFAIR_IMPORT_PREFIX)) {
      const importToken = process.env.BETFAIR_IMPORT_TOKEN;
      const provided = path.slice(BETFAIR_IMPORT_PREFIX.length);
      if (!importToken || !verifyPathToken(provided, importToken)) {
        send(res, 404, { error: "not_found" });
        return;
      }
      let csv: string;
      try {
        csv = decodeCsv(await readBody(req, MAX_IMPORT_BYTES));
      } catch (err) {
        if (err instanceof BodyTooLarge) {
          send(res, 413, { error: "too_large", message: "The file is over 8 MB. Export a shorter date range." }, true);
          return;
        }
        throw err;
      }
      try {
        const params = new URL(rawUrl, "http://internal").searchParams;
        const name = params.get("name")?.slice(0, 120) || "automatic import";
        // The PC's zone name handles clock changes; its current offset is the fallback for a zone not recognised.
        const basis = zoneFromName(params.get("tz")) ?? parseUtcOffset(params.get("utcOffset"));
        const summary = importBetHistory(db, csv, name, new Date(), basis);
        log.info(`Betfair import (${name}): ${summary.added} new, ${summary.updated} updated, ${summary.linked} linked to picks.`);
        send(res, 200, { ...summary });
      } catch (err) {
        send(res, 422, { error: "unreadable", message: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (path === "/internal/betfair/import" && req.method === "POST") {
      if (!requireAdmin(req, res)) return;
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req, MAX_IMPORT_BYTES);
      } catch (err) {
        if (err instanceof BodyTooLarge) {
          send(res, 413, { error: "too_large", message: "The file is over 8 MB. Export a shorter date range." }, true);
          return;
        }
        throw err;
      }
      if (typeof body.csv !== "string" || body.csv.trim() === "") {
        send(res, 400, { error: "csv_required", message: "The file is empty." });
        return;
      }
      try {
        const name = typeof body.source === "string" && body.source.trim() ? body.source.trim().slice(0, 120) : "upload";
        const basis = zoneFromName(typeof body.timeZone === "string" ? body.timeZone : null) ?? parseUtcOffset(body.utcOffset);
        const summary = importBetHistory(db, body.csv, name, new Date(), basis);
        log.info(`Betfair import (${name}) from the admin page: ${summary.added} new, ${summary.updated} updated, ${summary.linked} linked to picks.`);
        send(res, 200, { ...summary });
      } catch (err) {
        send(res, 422, { error: "unreadable", message: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (path === "/internal/strategy-names") {
      if (!requireAdmin(req, res)) return;
      if (req.method === "GET") {
        send(res, 200, { names: listStrategyNames(db) });
        return;
      }
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        try {
          saveStrategyName(db, body.key, body.name, body.description);
        } catch (err) {
          send(res, 400, { error: "invalid", message: err instanceof Error ? err.message : "Couldn't save that name." });
          return;
        }
        send(res, 200, { names: listStrategyNames(db) });
        return;
      }
      send(res, 405, { error: "method_not_allowed" });
      return;
    }

    if (path === "/internal/betfair/unplaced" || path === "/internal/betfair/unplaced/clear" || path === "/internal/betfair/unplaced/fix" || path === "/internal/push" || path.startsWith("/internal/push/")) {
      if (!requireAdmin(req, res)) return;
      if (path === "/internal/betfair/unplaced" && req.method === "GET") {
        const link = getBetfairLinkStatus();
        send(res, 200, { afterMinutes: UNPLACED_AFTER_MS / 60_000, configured: link.configured, picks: listUnplaced(db, link.lastOkAt) });
        return;
      }
      if (path === "/internal/push" && req.method === "GET") {
        send(res, 200, { publicKey: pushPublicKey(db), devices: db.listPushSubscriptions().map((s) => ({ label: s.label, createdAt: s.createdAt, tail: s.endpoint.slice(-16) })) });
        return;
      }
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        if (path === "/internal/betfair/unplaced/fix") {
          if (!Number.isInteger(body.id)) {
            send(res, 400, { error: "invalid", message: "No pick given." });
            return;
          }
          try {
            send(res, 200, { ok: true, ...fixAndResend(db, body.id as number) });
          } catch (err) {
            send(res, 400, { error: "invalid", message: err instanceof Error ? err.message : "Couldn't fix that pick." });
          }
          return;
        }
        if (path === "/internal/betfair/unplaced/clear") {
          const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is number => Number.isInteger(x)) : [];
          if (ids.length === 0) {
            send(res, 400, { error: "invalid", message: "No picks given to clear." });
            return;
          }
          const cleared = db.clearUnplaced(ids, new Date().toISOString());
          log.info(`Not placed: ${cleared} pick${cleared === 1 ? "" : "s"} cleared by the admin.`);
          send(res, 200, { ok: true, cleared });
          return;
        }
        if (path === "/internal/push/subscribe") {
          const sub = parseSubscription(body.subscription);
          if (!sub) {
            send(res, 400, { error: "invalid", message: "That browser didn't give a usable subscription." });
            return;
          }
          const label = typeof body.label === "string" ? body.label.slice(0, 80) : null;
          subscribePush(db, sub, label, typeof body.origin === "string" ? body.origin : null);
          log.info(`Push: a device was added${label ? ` (${label})` : ""}.`);
          send(res, 200, { ok: true });
          return;
        }
        if (path === "/internal/push/unsubscribe") {
          send(res, 200, { ok: typeof body.endpoint === "string" && db.deletePushSubscription(body.endpoint) });
          return;
        }
        if (path === "/internal/push/test") {
          const reached = await sendPush(db, { title: "Notifications are on", body: "You'll get one when a sent pick isn't placed within 3 minutes, and today's results at 06:50, 14:00, 17:00 and 21:30.", url: "/more/admin/sending", tag: "test" });
          // And today's summary as it stands, so its look can be checked without waiting for the next one.
          await sendPush(db, { ...buildDailySummary(db), url: "/dashboard", tag: "summary-test" });
          send(res, 200, { reached });
          return;
        }
      }
      send(res, 404, { error: "not_found" });
      return;
    }

    if ((path === "/internal/picks/manual-bet" || path === "/internal/picks/review") && req.method === "POST") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      const id = Number(body.id);
      if (!Number.isInteger(id) || id <= 0) {
        send(res, 400, { error: "invalid", message: "No such pick." });
        return;
      }
      if (path === "/internal/picks/review") {
        if (!db.setResultReviewed(id, body.ok !== false)) send(res, 404, { error: "no_such_pick" });
        else send(res, 200, { ok: true });
        return;
      }
      // Logging a bet placed by hand: { id, stake, odds } (odds as 5/2, evens or 3.5), or { id, clear: true }.
      if (body.clear === true) {
        db.setManualBet(id, null);
        send(res, 200, { ok: true });
        return;
      }
      const stake = Number(String(body.stake ?? "").replace(/^£/, ""));
      const odds = parseOdds(body.odds);
      if (!Number.isFinite(stake) || stake <= 0 || stake > 100000) {
        send(res, 400, { error: "invalid", message: "Enter the amount you staked, for example 5 or 2.50." });
        return;
      }
      if (odds === null) {
        send(res, 400, { error: "invalid", message: "Enter the odds you got: a fraction (5/2), evens, or a decimal (3.5)." });
        return;
      }
      if (!db.setManualBet(id, { stake: Math.round(stake * 100) / 100, odds })) {
        send(res, 404, { error: "no_such_pick" });
        return;
      }
      log.info(`Pick ${id} logged as placed by hand: £${stake.toFixed(2)} at ${odds}.`);
      // A bet placed by hand on Betfair can link to the pick now.
      matchBets(db);
      send(res, 200, { ok: true });
      return;
    }

    if (req.method === "GET" && path === "/internal/picks/discrepancies") {
      if (!requireAdmin(req, res)) return;
      send(res, 200, { picks: db.listResultDiscrepancies() });
      return;
    }

    if (path === "/internal/betfair/coverage" && (req.method === "GET" || req.method === "POST")) {
      if (!requireAdmin(req, res)) return;
      const competitions = db.listBetfairCompetitions();
      const latest = competitions.reduce<string | null>((m, c) => (m === null || c.lastSeen > m ? c.lastSeen : m), null);
      const base = { competitionCount: competitions.length, competitionsUpdatedAt: latest };
      if (req.method === "GET") {
        // The competition names too, to choose from when a league is matched by hand.
        const names = [...new Set(competitions.map((c) => c.name))].sort((a, b) => a.localeCompare(b));
        send(res, 200, { ...base, leagues: coverageOfAlertLeagues(db), saved: savedListCoverage(db), competitions: names });
        return;
      }
      // POST { names: [...] }: a pasted list, e.g. InPlayGuru's leagues.
      const body = await readJsonBody(req, MAX_IMPORT_BYTES);
      const names = Array.isArray(body.names)
        ? [...new Set(body.names.filter((n): n is string => typeof n === "string").map((n) => n.replace(/\s+/g, " ").trim()).filter((n) => n.length > 1 && n.length <= 120))].slice(0, 5000)
        : [];
      // { save: true } keeps the list, so it's re-checked as Betfair's competitions build up.
      if (body.save === true && names.length > 0) saveLeagueList(db, names);
      send(res, 200, { ...base, leagues: names.map((n) => checkLeague(n, competitions)) });
      return;
    }

    if ((path === "/internal/betfair/use-match" || path === "/internal/betfair/coverage/override") && req.method === "POST") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      try {
        if (path === "/internal/betfair/use-match") {
          const id = typeof body.id === "number" && Number.isInteger(body.id) ? body.id : NaN;
          if (!Number.isFinite(id) || typeof body.event !== "string") throw new Error("id and event are needed.");
          send(res, 200, chooseBetfairMatch(db, id, body.event));
        } else {
          setLeagueOverride(db, body.league, body.competition);
          log.info(`League "${String(body.league)}" set to Betfair's "${String(body.competition)}" on the Leagues page.`);
          send(res, 200, { ok: true });
        }
      } catch (err) {
        send(res, 400, { error: "invalid", message: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (path === "/internal/betfair/match-name" && req.method === "POST") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      if (body.undo === true) {
        // A team name learned by itself, taken out again (Undo on its notification or on Match names).
        try {
          send(res, 200, { message: undoLearnedName(db, body.from, body.to) });
        } catch (err) {
          send(res, 400, { error: "invalid", message: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
      try {
        const line = addMatchName(db, body.from, body.to);
        // Bets on picks sent under the old spelling can link now.
        const linked = matchBets(db);
        log.info(`Match name added from Reconcile: "${line}" (${linked} bet(s) linked).`);
        send(res, 200, { line, linked });
      } catch (err) {
        send(res, 400, { error: "invalid", message: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (path === "/internal/betfair/acknowledge" && req.method === "POST") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      const ids = Array.isArray(body.betIds) ? body.betIds.filter((x): x is string => typeof x === "string").slice(0, 5000) : [];
      if (ids.length === 0 || typeof body.acknowledged !== "boolean") {
        send(res, 400, { error: "betIds and acknowledged are required" });
        return;
      }
      const changed = db.acknowledgeBetfairBets(ids, body.acknowledged ? new Date().toISOString() : null);
      // A restored bet gets another chance to link.
      if (!body.acknowledged) matchBets(db);
      log.info(`Reconcile: ${changed} unlinked bet(s) ${body.acknowledged ? "acknowledged" : "restored"} from the admin page.`);
      send(res, 200, { changed });
      return;
    }

    // The Today page (server/today.ts), and the not-placed picks grouped by reason.
    // The changes log (inplayguru/change-log.ts): every switch and stake change, with who made it. Read-only.
    if (req.method === "GET" && path === "/internal/changes") {
      if (!requireAdmin(req, res)) return;
      send(res, 200, { changes: listChanges(db) });
      return;
    }

    // Auto-adjust (auto-adjust.ts): its runs (what it applied, held back and why) for the Claude cross-check, whether it
    // is on, and the strategies it leaves alone. POST { on } switches it on or off.
    if (path === "/internal/auto-adjust" && (req.method === "GET" || req.method === "POST")) {
      if (!requireAdmin(req, res)) return;
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.on === "boolean") db.setSetting("auto_adjust_on", body.on ? "1" : "0");
      }
      send(res, 200, { on: autoAdjustOn(db), protected: protectedKeys(db), runs: autoAdjustLog(db) });
      return;
    }

    // The dates the agents' weekly review reads (strategy-advice.ts agentDates). Read-only.
    if (req.method === "GET" && path === "/internal/agent-dates") {
      if (!requireAdmin(req, res)) return;
      send(res, 200, agentDates(db));
      return;
    }

    if (req.method === "GET" && (path === "/internal/today" || path === "/internal/not-placed")) {
      if (!requireAdmin(req, res)) return;
      if (path === "/internal/today") {
        // Reused for up to a minute, and warmed in the background (see above): the page polls every 15s, so this was
        // the single busiest uncached report on the engine's one thread until 27 Oct 2026.
        // The Suggestions come from the kept "advice" report (as the menus' badge does), not worked out again in Today's.
        const [body, adv] = await Promise.all([cachedReportVia(db, "today", "today", [], Date.now(), TODAY_TTL_MS), cachedReportVia(db, "advice", "advice", [])]);
        send(res, 200, withLiveParts({ ...body, ...todayAdvice(db, adv.advice as Advice[]) }, todayLiveParts(db)));
        return;
      }
      const days = Math.min(365, Math.max(1, Number(new URL(rawUrl, "http://internal").searchParams.get("days")) || 30));
      send(res, 200, { ...notPlacedReport(db, days) });
      return;
    }

    // Price check: whether each strategy's alert price beats Betfair's price a few minutes later (betfair/price-check.ts).
    if (req.method === "GET" && path === "/internal/price-check") {
      if (!requireAdmin(req, res)) return;
      const days = Math.min(365, Math.max(1, Number(new URL(rawUrl, "http://internal").searchParams.get("days")) || 30));
      send(res, 200, { ...priceCheckReport(db, days) });
      return;
    }

    // Past results and prices (football-data.co.uk): league profiles, and testing Away Win Lay on past seasons.
    if (path.startsWith("/internal/history")) {
      if (!requireAdmin(req, res)) return;
      const url = new URL(rawUrl, "http://internal");
      const st = historyStatus();
      // The first visit starts the download; the page shows progress until it's ready.
      if (st.state === "idle") void loadHistory().catch(() => {});
      if (req.method === "GET" && path === "/internal/history") {
        const seasons = Math.min(SEASONS, Math.max(1, Number(url.searchParams.get("seasons")) || SEASONS));
        send(res, 200, { status: historyStatus(), seasons, maxSeasons: SEASONS, profiles: leagueProfiles(undefined, seasons) });
        return;
      }
      if (req.method === "GET" && path === "/internal/history/away-lay") {
        const n = (k: string, lo: number, hi: number, d: number) => {
          const v = Number(url.searchParams.get(k));
          return url.searchParams.has(k) && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
        };
        const result = testAwayLay({
          minOdds: n("min", 1.01, 100, 2.5),
          maxOdds: n("max", 1.01, 1000, 6),
          commission: n("commission", 0, 0.2, 0.02),
          spread: n("spread", 0, 0.2, 0.02),
          seasons: Math.round(n("seasons", 1, SEASONS, SEASONS)),
          divisions: (url.searchParams.get("divs") ?? "").split(",").map((s) => s.trim()).filter(Boolean),
        });
        send(res, 200, { status: historyStatus(), ...result });
        return;
      }
      if (req.method === "POST" && path === "/internal/history/refresh") {
        void loadHistory({ force: true }).catch(() => {});
        send(res, 200, { status: historyStatus() });
        return;
      }
      send(res, 404, { error: "not_found" });
      return;
    }

    if (path.startsWith("/internal/horses")) {
      if (!requireAdmin(req, res)) return;
      try {
        if (req.method === "GET" && path === "/internal/horses") {
          send(res, 200, {
            bets: listHorseBets(db),
            days: listHorseDays(db),
            courses: listHorseCourses(db),
            knownCourses: RACECOURSES,
            suggestions: db.listHorseSuggestions(),
            tipLog: db.listHorseTipLog(),
            tipResults: horseTipResultsWithPoints(db),
            importStatus: getHorseImportStatus(db),
          });
          return;
        }
        // The daily importer (tools/horse-import) reports through the website: the picks it read, or why it couldn't.
        if (req.method === "PUT" && path === "/internal/horses/suggestions") {
          const body = await readJsonBody(req);
          const stored = saveHorseSuggestions(db, body.day, body.picks, body.source ?? null);
          setHorseImportStatus(db, { at: new Date().toISOString(), ok: true, message: `${stored.length} tips in`, day: String(body.day), count: stored.length });
          send(res, 200, { stored: stored.length });
          return;
        }
        if (req.method === "POST" && path === "/internal/horses/import-failed") {
          const body = await readJsonBody(req);
          const message = typeof body.message === "string" ? body.message.slice(0, 300) : "The horse import failed.";
          setHorseImportStatus(db, { at: new Date().toISOString(), ok: false, message, day: null, count: 0 });
          await sendPush(db, { title: "Horse picks not fetched", body: message, url: "/more/admin/horses", tag: "horse-import" });
          send(res, 200, { ok: true });
          return;
        }
        if (req.method === "PUT" && path === "/internal/horses/day") {
          const body = await readJsonBody(req);
          send(res, 200, { bets: saveHorseDay(db, body.day, body.entries, body.yankeeStake ?? null) });
          return;
        }
        if (req.method === "POST" && path === "/internal/horses/result") {
          const body = await readJsonBody(req);
          setHorseResult(db, body.id, body.result);
          send(res, 200, { ok: true });
          return;
        }
      } catch (err) {
        // The reasons are written for the admin ("NAP: enter the odds as..."), so they are passed on.
        send(res, 400, { error: "invalid", message: err instanceof Error ? err.message : String(err) });
        return;
      }
      send(res, 404, { error: "not_found" });
      return;
    }

    if (path === "/internal/betfair/placements" && req.method === "GET") {
      if (!requireAdmin(req, res)) return;
      const link = getBetfairLinkStatus();
      // Without the Betfair check, only bets logged as placed by hand are known (they don't need Betfair).
      const all = pickPlacements(db, link);
      const picks = link.configured ? all : Object.fromEntries(Object.entries(all).filter(([, v]) => v.manual));
      send(res, 200, { link, picks });
      return;
    }

    if (path === "/internal/betfair/reconcile" && req.method === "GET") {
      if (!requireAdmin(req, res)) return;
      send(res, 200, {
        ...computeReconcile(db),
        importTokenConfigured: Boolean(process.env.BETFAIR_IMPORT_TOKEN),
        betfairLink: getBetfairLinkStatus(),
        cornerMarkets: cornerMarketsSeen(db),
        teamMarkets: teamMarketsSeen(db),
      });
      return;
    }

    if (path === "/internal/winloss" && (req.method === "GET" || req.method === "PUT")) {
      if (!requireAdmin(req, res)) return;
      if (req.method === "PUT") {
        const before = getWinLossSettings(db);
        const after = saveWinLossSettings(db, await readJsonBody(req));
        if (before.expenditure.enabled !== after.expenditure.enabled) {
          log.info(`Expenditure was switched ${after.expenditure.enabled ? "ON" : "OFF"} on the Win/Loss page.`);
        }
      }
      const winLossMode = parsePickMode(new URL(rawUrl, "http://internal").searchParams.get("mode"));
      // After a change, worked out anew; otherwise reused for up to a minute (report-cache.ts). The UK day is in the key,
      // so "today" and the month roll over at midnight even with no new data.
      send(res, 200, req.method === "GET" ? await cachedReportVia(db, `winloss:${winLossMode}:${ukDateOf(new Date())}`, "winloss", [winLossMode]) : runReport(db, "winloss", [winLossMode]));
      return;
    }

    // Bets placed by hand against bets GoalBrew placed itself, by period (by-method.ts): information only.
    if (path === "/internal/by-method" && req.method === "GET") {
      if (!requireAdmin(req, res)) return;
      send(res, 200, { ...cachedReport(db, `by-method:${ukDateOf(new Date())}`, () => ({ ...computeByMethod(db), at: new Date().toISOString() })) });
      return;
    }

    // The strategy archive (archive.ts): old strategies hidden from every page, kept on record. Admin only.
    if (path === "/internal/archive" && (req.method === "GET" || req.method === "POST")) {
      if (!requireAdmin(req, res)) return;
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const label = typeof body.label === "string" ? body.label.trim() : "";
        if (!label || typeof body.archived !== "boolean") {
          send(res, 400, { error: "label_and_archived_required" });
          return;
        }
        try {
          const done = setArchived(db, label, body.archived, typeof body.note === "string" ? body.note : null);
          send(res, 200, { ...done, keys: Object.keys(getArchived(db)) });
        } catch (err) {
          send(res, 400, { error: err instanceof Error ? err.message : "Couldn't do that." });
        }
        return;
      }
      // ?keys=1: just which strategies are archived, for the pages that hide them. The rows work out every strategy's
      // returns (about a second on this thread), so only the Archive page itself asks for them.
      const keysOnly = new URL(rawUrl, "http://internal").searchParams.get("keys") === "1";
      send(res, 200, keysOnly ? { keys: Object.keys(getArchived(db)) } : { keys: Object.keys(getArchived(db)), rows: archiveRows(db) });
      return;
    }

    // The drip shadow test's report (drip-shadow-report.ts): what staggered back orders would have done. Admin only, information only.
    if (path === "/internal/drip-shadow" && req.method === "GET") {
      if (!requireAdmin(req, res)) return;
      send(res, 200, { ...computeDripReport(db) });
      return;
    }

    if (path === "/internal/users" || path.startsWith("/internal/users/")) {
      if (!requireAdmin(req, res)) return;
      await handleUsersRoute({
        method: req.method ?? "GET",
        path,
        url: new URL(rawUrl, "http://internal"),
        db,
        res,
        send,
        readJsonBody: () => readJsonBody(req),
      });
      return;
    }

    if (path === "/internal/access" && (req.method === "GET" || req.method === "PUT")) {
      if (!requireAdmin(req, res)) return;
      if (req.method === "PUT") {
        const body = await readJsonBody(req);
        if (typeof body.publicView !== "boolean") {
          send(res, 400, { error: "publicView_must_be_true_or_false" });
          return;
        }
        setPublicView(db, body.publicView);
        log.info(`Public view was switched ${body.publicView ? "ON" : "OFF"} from the admin page.`);
      }
      send(res, 200, { publicView: getPublicView(db) });
      return;
    }

    if (req.method === "POST" && path === "/internal/picks/result") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      const id = typeof body.id === "number" && Number.isInteger(body.id) ? body.id : null;
      const result = body.result === "hit" || body.result === "miss" ? body.result : body.result === null ? null : undefined;
      if (id === null || result === undefined) {
        send(res, 400, { error: "id_and_result_required" });
        return;
      }
      if (!db.setResultOverride(id, result)) {
        send(res, 404, { error: "no_such_pick" });
        return;
      }
      log.info(`Pick ${id} result ${result === null ? "reset to the alert's own result" : `set by hand to ${result}`} from the admin page.`);
      send(res, 200, { ok: true });
      return;
    }

    if (req.method === "POST" && path === "/internal/picks/clear-waiting") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      const id = typeof body.id === "number" && Number.isInteger(body.id) ? body.id : null;
      if (id === null || typeof body.cleared !== "boolean") {
        send(res, 400, { error: "id_and_cleared_required" });
        return;
      }
      if (!db.setWaitingCleared(id, body.cleared)) {
        send(res, 404, { error: "no_such_pick" });
        return;
      }
      log.info(`Pick ${id} ${body.cleared ? "cleared from" : "put back on"} Live's Waiting for a result.`);
      send(res, 200, { ok: true });
      return;
    }

    if (req.method === "POST" && path === "/internal/picks/exclude") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      const id = typeof body.id === "number" && Number.isInteger(body.id) ? body.id : null;
      if (id === null || typeof body.excluded !== "boolean") {
        send(res, 400, { error: "id_and_excluded_required" });
        return;
      }
      if (!db.setPickExcluded(id, body.excluded)) {
        send(res, 404, { error: "no_such_pick" });
        return;
      }
      log.info(`Pick ${id} ${body.excluded ? "excluded (didn't actually bet)" : "restored"} from the admin page.`);
      send(res, 200, { ok: true });
      return;
    }

    if (req.method === "GET" && path === "/internal/strategies") {
      if (!requireAdmin(req, res)) return;
      const sinceParam = new URL(rawUrl, "http://internal").searchParams.get("since");
      const sinceMs = sinceParam ? Date.parse(sinceParam) : NaN;
      const since = Number.isFinite(sinceMs) ? new Date(sinceMs).toISOString() : null;
      // Reused for up to a minute, and warmed in the background every 45s so a view is (almost) always instant
      // (report-cache.ts, the warmer in main.ts: warmReportCache).
      send(res, 200, await cachedReportVia(db, `strategies:${since}`, "strategies", [since]));
      return;
    }

    // One pick in detail for the admin's Trade Log: times, goals after the alert, stats at the alert (pick-detail.ts).
    if (req.method === "GET" && path === "/internal/picks/detail") {
      if (!requireAdmin(req, res)) return;
      const id = Number(new URL(rawUrl, "http://internal").searchParams.get("id"));
      const d = Number.isInteger(id) && id > 0 ? pickDetail(db, id) : null;
      if (!d) {
        send(res, 404, { error: "not_found" });
        return;
      }
      send(res, 200, { detail: d });
      return;
    }

    if (req.method === "GET" && path === "/internal/strategies/equity") {
      if (!requireAdmin(req, res)) return;
      const url = new URL(rawUrl, "http://internal");
      const label = url.searchParams.get("label")?.trim().slice(0, 120) ?? "";
      if (!label) {
        send(res, 400, { error: "label_required" });
        return;
      }
      send(res, 200, { label, ...computeStrategyEquity(db, label, parsePickMode(url.searchParams.get("mode"))) });
      return;
    }

    if (req.method === "POST" && path === "/internal/strategies/ignore") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      const label = typeof body.label === "string" ? body.label.trim() : "";
      if (!label || typeof body.ignored !== "boolean") {
        send(res, 400, { error: "label_and_ignored_required" });
        return;
      }
      db.setStrategyIgnored(label, body.ignored);
      log.info(`Strategy "${label}": new alerts are now ${body.ignored ? "ignored" : "accepted again"}.`);
      send(res, 200, { ok: true });
      return;
    }

    if (req.method === "POST" && path === "/internal/strategies/merge") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      const from = typeof body.from === "string" ? body.from.trim() : "";
      const into = typeof body.into === "string" ? body.into.trim() : null;
      if (!from || (body.into !== null && body.into !== undefined && !into)) {
        send(res, 400, { error: "from_and_into_required" });
        return;
      }
      const result = db.setStrategyMerge(from, into || null);
      if (!result.ok) {
        send(res, 409, { error: result.error });
        return;
      }
      log.info(into ? `Strategy "${from}" is now reported under "${into}".` : `Strategy "${from}" is no longer merged.`);
      send(res, 200, { ok: true });
      return;
    }

    if (req.method === "POST" && path === "/internal/strategies/remove") {
      if (!requireAdmin(req, res)) return;
      const body = await readJsonBody(req);
      const label = typeof body.label === "string" ? body.label.trim() : "";
      if (!label) {
        send(res, 400, { error: "label_required" });
        return;
      }
      // A strategy that is still switched on for sending can't be deleted: switch it off first.
      if (getSendingSettings(db).strategies[label.toLowerCase()] === true) {
        send(res, 409, { error: "Put this strategy back to Sim on Strategies before deleting it." });
        return;
      }
      const result = db.removeStrategyPicks(label);
      // With includeSent, picks sent to bet before today (and over 2 hours ago) are deleted for good too, so the
      // strategy disappears completely. Ones sent today still count towards the daily limit, so they stay until tomorrow.
      let sentRecordsDeleted = 0;
      if (body.includeSent === true) {
        const twoHoursAgo = Date.now() - 2 * 3_600_000;
        const startOfToday = Date.parse(ukDayBounds(ukDateOf(new Date())).from);
        sentRecordsDeleted = db.removeSentRecords(label, new Date(Math.min(twoHoursAgo, startOfToday)).toISOString());
      }
      // Sent picks still kept are taken out of every result and figure once they are over 2 hours old, so a
      // deleted strategy can't keep skewing the Dashboard and Win/Loss.
      const hiddenFromResults = db.excludeSentPicks(label, new Date(Date.now() - 2 * 3_600_000).toISOString());
      const ignoreFuture = body.ignoreFuture === true;
      if (ignoreFuture) db.setStrategyIgnored(label, true);
      db.forgetStrategyMerges(label);
      forgetStopLoss(db, label);
      const key = label.toLowerCase();
      saveSendingSettings(db, { strategies: { [key]: false }, stakes: { [key]: null }, stakePct: { [key]: null }, minOdds: { [key]: null } });
      log.info(
        `Strategy "${label}" removed from the admin page: ${result.removed} pick(s) deleted, ` +
          `${result.keptBecauseSent - sentRecordsDeleted} sent pick(s) kept (${hiddenFromResults} taken out of results), ` +
          `${sentRecordsDeleted} sent record(s) deleted${ignoreFuture ? ", new alerts ignored" : ""}.`,
      );
      send(res, 200, {
        ...result,
        keptBecauseSent: result.keptBecauseSent - sentRecordsDeleted,
        sentRecordsDeleted,
        hiddenFromResults,
        ignoring: ignoreFuture,
      });
      return;
    }

    if (path === "/internal/picks/export" && req.method === "GET") {
      if (!isAdminAuthorized(req)) {
        send(res, 401, { error: "unauthorized" });
        return;
      }
      const csv = picksExportCsv(db);
      res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Length": Buffer.byteLength(csv), "Cache-Control": "no-store" });
      res.end(csv);
      return;
    }

    if (path === "/internal/direct/export" && req.method === "GET") {
      if (!isAdminAuthorized(req)) {
        send(res, 401, { error: "unauthorized" });
        return;
      }
      const csv = directExportCsv(db);
      res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Length": Buffer.byteLength(csv), "Cache-Control": "no-store" });
      res.end(csv);
      return;
    }

    if (path === "/internal/direct" && (req.method === "GET" || req.method === "PUT")) {
      if (!isAdminAuthorized(req)) {
        send(res, 401, { error: "unauthorized" });
        return;
      }
      if (req.method === "PUT") {
        try {
          saveDirectSettings(db, await readJsonBody(req));
        } catch (err) {
          send(res, 400, { error: err instanceof Error ? err.message : "invalid" });
          return;
        }
      }
      const settings = getDirectSettings(db);
      const webhooks = db.listExternalWebhooks(10).map((w) => {
        const text = alertTextFrom(w.body);
        let summary: string | null = null;
        if (text) {
          const p = parseAlert(text);
          summary = `${p.strategyRaw}: ${p.home ?? "?"} v ${p.away ?? "?"}`;
        }
        return { receivedAt: w.receivedAt, signatureVerified: w.signatureVerified, understood: text !== null, summary, sample: w.body.slice(0, 800) };
      });
      send(res, 200, {
        settings,
        effectiveMode: effectiveMode(settings),
        readiness: await directReadiness(),
        stakedToday: stakedToday(db),
        sendingOn: getSendingSettings(db).enabled,
        strategies: db.listStrategiesForAdmin().map((s) => s.label),
        bets: db.listDirectBets(50),
        webhooks,
        webhooksTotal: db.countWebhooks(),
      });
      return;
    }

    if (path === "/internal/sending" && (req.method === "GET" || req.method === "PUT")) {
      if (!requireAdmin(req, res)) return;
      if (req.method === "PUT") {
        try {
          const before = getSendingSettings(db);
          const body = await readJsonBody(req);
          const needed = unconfirmed(moneyProblems(body, { current: before, balance: getBank(db).total, liveBets: liveBetCounter(db, before) }), body.confirm);
          if (needed.length > 0) {
            // 422: nothing is saved. The page asks the owner to type the figure again and sends it as `confirm`.
            send(res, 422, { error: "confirm_needed", reason: needed.map((p) => p.reason).join(" "), confirm: needed.map((p) => ({ what: p.what, figure: p.figure })) });
            return;
          }
          const after = saveSendingSettings(db, body);
          // Stop loss limits ride along: { stopLoss: { "strategy name": { dailyLoss, lossRun, resume } } }
          if (body.stopLoss && typeof body.stopLoss === "object") {
            for (const [k, v] of Object.entries(body.stopLoss as Record<string, unknown>)) {
              if (v && typeof v === "object") {
                saveStopLossRule(db, k, v as Record<string, unknown>);
                log.info(`Stop loss for "${k}" changed from the admin page (${Object.keys(v as object).join(", ")}).`);
              }
            }
          }
          if (before.enabled !== after.enabled) {
            log.info(`Sending was switched ${after.enabled ? "ON" : "OFF"} from the admin page.`);
          }
        } catch (err) {
          if (err instanceof BodyTooLarge) {
            send(res, 413, { error: "body_too_large" });
            return;
          }
          throw err;
        }
      }
      // The page's figures (sending-report.ts), worked out on the report worker: on this thread they held up alerts, bets
      // and the health check for 174 s (28 Nov 2026). Reused for up to 10 s between views. A change (PUT) is worked out
      // afresh, and is the one that may fall back to this thread, since the page shows the saved state from its reply.
      const sendingArgs = [getBetfairLinkStatus().configured, directIsLive(db)];
      send(
        res,
        200,
        req.method === "GET"
          ? await cachedReportVia(db, `sending:${sendingArgs.join(":")}`, "sending", sendingArgs, Date.now(), TODAY_TTL_MS)
          : await freshReportVia(db, "sending", sendingArgs),
      );
      return;
    }

    if (path.startsWith("/internal/telegram/")) {
      if (!isAdminAuthorized(req)) {
        send(res, 401, { error: "unauthorized" });
        return;
      }
      await handleTelegramAdmin(req, res, path, db);
      return;
    }

    if (path.startsWith(WEBHOOK_PREFIX)) {
      const token = path.slice(WEBHOOK_PREFIX.length);
      if (!verifyPathToken(token, env.webhookPathToken)) {
        send(res, 404, { error: "not_found" });
        return;
      }
      if (req.method !== "POST") {
        send(res, 405, { error: "method_not_allowed" });
        return;
      }

      let body: Buffer;
      try {
        body = await readBody(req);
      } catch (err) {
        if (err instanceof BodyTooLarge) {
          send(res, 413, { error: "payload_too_large" }, true);
          return;
        }
        throw err;
      }

      let signatureVerified = false;
      if (env.signingSecret && env.signatureHeader) {
        const header = req.headers[env.signatureHeader];
        const value = Array.isArray(header) ? header[0] : header;
        if (!verifyHmacSignature(body, value, env.signingSecret)) {
          log.warn("Rejected an InPlayGuru webhook with a missing or invalid signature.");
          send(res, 401, { error: "invalid_signature" });
          return;
        }
        signatureVerified = true;
      }

      const outcome = handleVerifiedPick(db, body, req.headers["content-type"] ?? null, signatureVerified);
      // "Webhook alerts: use" (Direct betting page): the alert becomes a pick, as a Telegram message does.
      if (outcome === "captured" && getDirectSettings(db).webhook === "use") {
        try {
          const used = useWebhookAlert(db, body.toString("utf8"), sha256Hex(body));
          log.info(`InPlayGuru webhook used as a pick: ${used}.`);
          if (used === "added" || used === "updated") {
            requestExchangeCheck();
            recordSimBets(db);
            wakeDirect();
          }
        } catch (err) {
          log.error(`Could not use an InPlayGuru webhook as a pick: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      send(res, 200, { status: outcome });
      return;
    }

    send(res, 404, { error: "not_found" });
  }

  async function handleTelegramAdmin(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    dbRef: EngineDb,
  ): Promise<void> {
    if (req.method === "POST" && path === "/internal/telegram/login/start") {
      log.info("Received POST /internal/telegram/login/start.");
      const apiIdRaw = process.env.TELEGRAM_API_ID;
      const apiHash = process.env.TELEGRAM_API_HASH;
      if (!apiIdRaw || !apiHash) {
        send(res, 500, { error: "TELEGRAM_API_ID and TELEGRAM_API_HASH must be set on the engine first." });
        return;
      }
      const apiId = Number(apiIdRaw);
      const body = await readJsonBody(req);
      log.info("Parsed request body for Telegram login start.");
      // restart: the page's "send it by text message instead", which replaces the attempt waiting for its code (and may
      // leave the number out after a reload: the waiting attempt's is used). bySms: ask Telegram for a text message.
      const restart = body.restart === true;
      const bySms = body.bySms === true;
      const phoneNumber = (typeof body.phoneNumber === "string" ? body.phoneNumber.trim() : "") || (restart ? (loginFlow.phoneNumber ?? "") : "");
      if (!phoneNumber) {
        send(res, 400, { error: "phoneNumber is required." });
        return;
      }
      // One attempt at a time, but one that has hung for 3 minutes (no code typed, or Telegram never answered) is replaced.
      const inProgress =
        loginFlow.status === "connecting" || loginFlow.status === "awaiting_code" || loginFlow.status === "awaiting_password" || loginFlow.status === "awaiting_qr";
      if (inProgress && (restart || Date.now() - loginFlow.startedAt > 3 * 60_000)) {
        void closeTelegramClient(activeTelegramClient);
        activeTelegramClient = null;
      } else if (inProgress) {
        send(res, 409, { error: "A login is already in progress.", status: loginFlow.status });
        return;
      }

      loginFlow.reset();
      loginFlow.phoneNumber = phoneNumber;
      loginFlow.status = "connecting";
      const mine = loginFlow.attempt;
      log.info(`About to send 'started' response for Telegram login${bySms ? " (code by text message)" : ""}.`);
      // Reply immediately, before touching GramJS: client.start() does real
      // synchronous crypto/key-exchange work the instant it's called, which
      // was delaying this response long enough for DigitalOcean's own proxy
      // to time it out with a 504 before Node ever got to send anything.
      // Deferring to the next tick guarantees this response goes out first.
      send(res, 200, { status: "started" });

      setImmediate(() => {
        const client = createTelegramClient(apiId, apiHash);
        activeTelegramClient = client;
        // Notes where Telegram sent the code, for the page: GramJS's start() keeps it to itself, and "sent to your
        // Telegram app" was assumed, so a code sent elsewhere (or nowhere) looked like one that never came (28 Nov 2026).
        const invoke = client.invoke.bind(client);
        client.invoke = (async (request: Parameters<typeof invoke>[0], dcId?: number) => {
          const result = await invoke(request, dcId);
          const name = (request as { className?: string }).className;
          if (loginFlow.attempt === mine && (name === "auth.SendCode" || name === "auth.ResendCode")) {
            loginFlow.codeSentTo = describeSentCode(result);
            loginFlow.codeNext = describeNextCode(result);
            const type = (result as { type?: { className?: string } }).type?.className ?? "none";
            log.info(`Telegram sent the login code by ${type}.`);
          }
          return result;
        }) as typeof client.invoke;

        client
          .start({
            phoneNumber: async () => phoneNumber,
            forceSMS: bySms,
            phoneCode: async () => loginFlow.waitForCode(),
            password: async () => loginFlow.waitForPassword(),
            // GramJS calls this on every refusal and, unless told to stop, quietly tries again, which left the admin page
            // on "Connecting..." for ever. A wrong code or password may be typed again; anything else ends the attempt
            // and its reason is shown on the page.
            onError: async (err) => {
              // A replaced attempt: stop it quietly, leaving the new one's state alone.
              if (loginFlow.attempt !== mine) return true;
              log.error(`Telegram login error: ${err.message}`);
              const retry = /PHONE_CODE_INVALID|PASSWORD_HASH_INVALID/.test(err.message);
              loginFlow.error = telegramLoginError(err.message);
              if (retry) return false;
              loginFlow.fail(telegramLoginError(err.message));
              return true;
            },
          })
          .then(() => {
            if (loginFlow.attempt !== mine) {
              void closeTelegramClient(client);
              return;
            }
            const sessionString = client.session.save() as unknown as string;
            loginFlow.succeed(sessionString);
            log.info("Telegram login succeeded; session string ready to save as TELEGRAM_SESSION.");
          })
          .catch((err) => {
            if (loginFlow.attempt !== mine) {
              void closeTelegramClient(client);
              return;
            }
            // Keep the reason onError already gave (the catch then only sees GramJS's "AUTH_USER_CANCEL").
            if (loginFlow.status !== "error") loginFlow.fail(telegramLoginError(err instanceof Error ? err.message : String(err)));
            activeTelegramClient = null;
            void closeTelegramClient(client);
          });
      });
      return;
    }

    // Sign-in by QR code (28 Nov 2026): Telegram said it had sent the owner's login code to the Telegram app, offered no
    // other way, and the code never arrived. Scanning a QR code from the app (Settings > Devices > Link Desktop Device)
    // needs no code. Replaces any sign-in under way; gives up after QR_WAIT_MS with nothing scanned.
    if (req.method === "POST" && path === "/internal/telegram/login/qr") {
      const apiIdRaw = process.env.TELEGRAM_API_ID;
      const apiHash = process.env.TELEGRAM_API_HASH;
      if (!apiIdRaw || !apiHash) {
        send(res, 500, { error: "TELEGRAM_API_ID and TELEGRAM_API_HASH must be set on the engine first." });
        return;
      }
      const apiId = Number(apiIdRaw);
      const QR_WAIT_MS = 5 * 60_000;
      const inProgress =
        loginFlow.status === "connecting" || loginFlow.status === "awaiting_code" || loginFlow.status === "awaiting_password" || loginFlow.status === "awaiting_qr";
      if (inProgress) {
        void closeTelegramClient(activeTelegramClient);
        activeTelegramClient = null;
      }
      loginFlow.reset();
      loginFlow.status = "connecting";
      const mine = loginFlow.attempt;
      log.info("Telegram sign-in by QR code started.");
      send(res, 200, { status: "started" });

      setImmediate(() => {
        const client = createTelegramClient(apiId, apiHash);
        activeTelegramClient = client;
        void (async () => {
          try {
            await client.connect();
            await client.signInUserWithQrCode(
              { apiId, apiHash },
              {
                qrCode: async ({ token, expires }) => {
                  if (loginFlow.attempt !== mine) throw new Error("replaced by a newer sign-in");
                  if (Date.now() - loginFlow.startedAt > QR_WAIT_MS) throw new Error("No QR code was scanned within 5 minutes. Start again when you're ready.");
                  loginFlow.showQr(qrLoginUrl(token), expires);
                },
                password: async () => loginFlow.waitForPassword(),
                onError: async (err) => {
                  if (loginFlow.attempt !== mine) return true;
                  log.error(`Telegram QR sign-in error: ${err.message}`);
                  const retry = /PASSWORD_HASH_INVALID/.test(err.message);
                  loginFlow.error = telegramLoginError(err.message);
                  if (retry) return false;
                  loginFlow.fail(telegramLoginError(err.message));
                  return true;
                },
              },
            );
            if (loginFlow.attempt !== mine) {
              void closeTelegramClient(client);
              return;
            }
            loginFlow.succeed(client.session.save() as unknown as string);
            log.info("Telegram sign-in by QR code succeeded; session string ready to save as TELEGRAM_SESSION.");
          } catch (err) {
            if (loginFlow.attempt !== mine) {
              void closeTelegramClient(client);
              return;
            }
            if (loginFlow.status !== "error") loginFlow.fail(telegramLoginError(err instanceof Error ? err.message : String(err)));
            activeTelegramClient = null;
            void closeTelegramClient(client);
          }
        })();
      });
      return;
    }

    if (req.method === "POST" && path === "/internal/telegram/login/code") {
      const body = await readJsonBody(req);
      const code = typeof body.code === "string" ? body.code.trim() : "";
      if (!code) {
        send(res, 400, { error: "code is required." });
        return;
      }
      const ok = loginFlow.submitCode(code);
      send(res, ok ? 200 : 409, { status: loginFlow.status, accepted: ok });
      return;
    }

    if (req.method === "POST" && path === "/internal/telegram/login/password") {
      const body = await readJsonBody(req);
      const password = typeof body.password === "string" ? body.password : "";
      if (!password) {
        send(res, 400, { error: "password is required." });
        return;
      }
      const ok = loginFlow.submitPassword(password);
      send(res, ok ? 200 : 409, { status: loginFlow.status, accepted: ok });
      return;
    }

    if (req.method === "GET" && path === "/internal/telegram/login/status") {
      send(res, 200, {
        status: loginFlow.status,
        error: loginFlow.error,
        sessionString: loginFlow.sessionString,
        // Where Telegram says it sent the code, and how asking again would send it (null until it has answered).
        codeSentTo: loginFlow.codeSentTo,
        codeNext: loginFlow.codeNext,
        // While waiting for a QR code to be scanned: the link the page draws, and when it expires (unix seconds).
        qrUrl: loginFlow.status === "awaiting_qr" ? loginFlow.qrUrl : null,
        qrExpires: loginFlow.status === "awaiting_qr" ? loginFlow.qrExpires : null,
        // Whether alerts are being read now (from a saved session or a login here), and the last one stored.
        listener: getListenerStatus(),
      });
      return;
    }

    if (req.method === "GET" && path === "/internal/telegram/login/chats") {
      if (!activeTelegramClient || loginFlow.status !== "logged_in") {
        send(res, 409, { error: "Not logged in yet." });
        return;
      }
      try {
        // No group/channel filter: InPlayGuru can deliver as a group post OR
        // as a DM from a personal alerts bot (a "bot" dialog looks like a
        // private chat, not a group/channel) — list everything and let the
        // admin pick the right one. Read raw (chat-list.ts): a Community
        // dialog breaks GramJS's getDialogs.
        send(res, 200, { chats: await listChats(activeTelegramClient, 80) });
      } catch (err) {
        send(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (req.method === "POST" && path === "/internal/telegram/login/watch") {
      if (!activeTelegramClient || loginFlow.status !== "logged_in") {
        send(res, 409, { error: "Not logged in yet." });
        return;
      }
      const body = await readJsonBody(req);
      const chatId = typeof body.chatId === "string" ? body.chatId.trim() : "";
      if (!chatId) {
        send(res, 400, { error: "chatId is required." });
        return;
      }
      try {
        await startTelegramListener(activeTelegramClient, dbRef, chatId);
        send(res, 200, {
          status: "watching",
          chatId,
          sessionString: loginFlow.sessionString,
          note: "Save TELEGRAM_API_ID, TELEGRAM_API_HASH, TELEGRAM_SESSION and TELEGRAM_SOURCE_CHAT_ID (this chat id) as env vars so this survives a redeploy.",
        });
        // The session string gives full access to the Telegram account: handed over this once, then not kept here.
        loginFlow.sessionString = null;
      } catch (err) {
        send(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    send(res, 404, { error: "not_found" });
  }
}

/** Telegram's login refusals in plain English (the raw code is kept in brackets for searching). */
function telegramLoginError(raw: string): string {
  const wait = /FLOOD_WAIT_(\d+)|wait of (\d+) seconds/i.exec(raw);
  if (wait) {
    const secs = Number(wait[1] ?? wait[2]);
    const mins = Math.ceil(secs / 60);
    return `Telegram says too many login attempts: wait ${mins >= 60 ? `${Math.ceil(mins / 60)} hour(s)` : `${mins} minute(s)`} and try again. (${raw})`;
  }
  if (/PHONE_NUMBER_INVALID/.test(raw)) return `Telegram doesn't recognise that phone number. Use the international format, e.g. +447700900123. (${raw})`;
  if (/PHONE_CODE_INVALID/.test(raw)) return `That code isn't right. Type the latest code Telegram sent. (${raw})`;
  if (/PHONE_CODE_EXPIRED/.test(raw)) return `That code has expired. Start again to get a new one. (${raw})`;
  if (/SEND_CODE_UNAVAILABLE/.test(raw))
    return `Telegram won't send the code any other way for this account: it only goes to your Telegram app (the chat called “Telegram”). Press Log in once and use the newest code there. (${raw})`;
  if (/PASSWORD_HASH_INVALID/.test(raw)) return `That two-step verification password isn't right. Try again. (${raw})`;
  return raw;
}
