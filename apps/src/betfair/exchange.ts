/**
 * Reads your bets straight from Betfair, so the site knows within a minute whether a pick sent to the betting software
 * was actually placed and matched (the bet history import only covers settled bets, after the match).
 *
 * READ ONLY. This module calls only listCurrentOrders, listClearedOrders, listMarketCatalogue, listEvents,
 * listMarketBook and listCompetitions. It has no code that places, changes or cancels a bet, and must never be given any:
 * placing lives in direct.ts, behind its own switches and its own login.
 *
 * It also looks each new alert's match up on Betfair (listEvents), so the Leagues page can list leagues whose matches
 * aren't on the exchange, and Live can say "Not on exchange" as soon as such an alert arrives. When the match is there,
 * it also reads the current back price of the bet the feed would send (same market and selection, see feedMarket), so
 * strategies whose alerts carry no price (Both Teams to Score, First Half Goal...) can be priced, Sim picks included.
 *
 * Settings (engine environment variables, the same names the old surge_live.py used):
 *   BF_APP_KEY                   your Betfair application key (the delayed key is fine)
 *   BF_USERNAME, BF_PASSWORD     your Betfair login
 *   BF_CERT_B64, BF_KEY_B64      the login certificate and its private key, base64-encoded
 *                                (or BF_CERT_PEM and BF_KEY_PEM holding the PEM text itself)
 * Until all are set the poller stays off and the site says so.
 *
 * Every POLL_MS it fetches orders placed in the last day (open and matched) and orders settled in the last day (won,
 * lost, lapsed, cancelled, voided), stores them in betfair_bets keyed by bet id (the same id BF Bot Manager's export
 * uses, so both sources update one record) and links them to picks (matchBets).
 */
import { isLayGroupMarket, isLayMarket } from "../inplayguru/parse-alert";
import { request as httpsRequest } from "node:https";
import type { BetfairBet, EngineDb } from "../storage/engine-db";
import { couldBeSameMatch, eventScore, matchBets } from "./reconcile";
import { betableUntil, exchangeNamer, feedMarket, getSendingSettings, strategyLabel } from "../inplayguru/bet-feed";
import { log } from "../server/log";
import { notifyUnplaced, UNPLACED_AFTER_MS } from "./unplaced";
import { runPriceChecks } from "./price-check";
import { runDripShadow } from "./drip-shadow";
import { learnName, nameToLearn, notifyLearned } from "./name-learning";

const LOGIN_URL = "https://identitysso-cert.betfair.com/api/certlogin";
const API_URL = "https://api.betfair.com/exchange/betting/rest/v1.0/";
const POLL_MS = 45_000;
/** How often the list of competitions Betfair offers is saved. */
const COMPETITIONS_EVERY_MS = 6 * 60 * 60 * 1000;
/** The daily wider read of settled bets (see the poll). */
const WIDE_EVERY_MS = 24 * 60 * 60 * 1000;
const WIDE_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
/** A Betfair session lasts hours; log in again well before it would run out. */
const SESSION_MS = 3 * 60 * 60 * 1000;
const LOOKBACK_MS = 24 * 60 * 60 * 1000;

interface Credentials {
  appKey: string;
  username: string;
  password: string;
  cert: string;
  key: string;
}

function decodeMaybeB64(b64: string | undefined, pem: string | undefined): string | null {
  if (pem?.trim()) return pem.replace(/\\n/g, "\n");
  if (!b64?.trim()) return null;
  try {
    return Buffer.from(b64.replace(/\s+/g, ""), "base64").toString("utf8");
  } catch {
    return null;
  }
}

export function readCredentials(env = process.env): Credentials | null {
  const appKey = env.BF_APP_KEY?.trim();
  const username = env.BF_USERNAME?.trim();
  const password = env.BF_PASSWORD;
  const cert = decodeMaybeB64(env.BF_CERT_B64, env.BF_CERT_PEM);
  const key = decodeMaybeB64(env.BF_KEY_B64, env.BF_KEY_PEM);
  if (!appKey || !username || !password || !cert || !key) return null;
  return { appKey, username, password, cert, key };
}

/** Which settings are missing, by name, for the status message. */
export function missingSettings(env = process.env): string[] {
  const missing: string[] = [];
  if (!env.BF_APP_KEY?.trim()) missing.push("BF_APP_KEY");
  if (!env.BF_USERNAME?.trim()) missing.push("BF_USERNAME");
  if (!env.BF_PASSWORD) missing.push("BF_PASSWORD");
  if (!env.BF_CERT_B64?.trim() && !env.BF_CERT_PEM?.trim()) missing.push("BF_CERT_B64");
  if (!env.BF_KEY_B64?.trim() && !env.BF_KEY_PEM?.trim()) missing.push("BF_KEY_B64");
  return missing;
}

export function post(url: string, body: string, headers: Record<string, string>, tls?: { cert: string; key: string }): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, { method: "POST", headers: { ...headers, "Content-Length": Buffer.byteLength(body) }, timeout: 20_000, ...(tls ?? {}) }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("timeout", () => req.destroy(new Error("Betfair did not answer within 20 seconds.")));
    req.on("error", reject);
    req.end(body);
  });
}

// ---- Betfair's shapes (only the fields used) ----

export interface CurrentOrder {
  betId: string;
  marketId: string;
  selectionId: number;
  side: "BACK" | "LAY";
  status: "EXECUTABLE" | "EXECUTION_COMPLETE";
  priceSize?: { price: number; size: number };
  placedDate?: string;
  averagePriceMatched?: number;
  sizeMatched?: number;
  sizeRemaining?: number;
  sizeLapsed?: number;
  sizeCancelled?: number;
  sizeVoided?: number;
  customerStrategyRef?: string;
}

export interface ClearedOrder {
  betId: string;
  marketId: string;
  selectionId: number;
  side?: "BACK" | "LAY";
  placedDate?: string;
  settledDate?: string;
  betOutcome?: string;
  priceMatched?: number;
  priceRequested?: number;
  sizeSettled?: number;
  sizeCancelled?: number;
  profit?: number;
  customerStrategyRef?: string;
  itemDescription?: { eventDesc?: string; marketDesc?: string; runnerDesc?: string };
}

export interface MarketCatalogue {
  marketId: string;
  marketName?: string;
  event?: { name?: string };
  runners?: Array<{ selectionId: number; runnerName: string }>;
}

/** Betfair's open and settled orders as stored bets. Settled records win over open ones for the same bet. */
export function toStoredBets(currentOrders: CurrentOrder[], cleared: ClearedOrder[], catalogue: Map<string, MarketCatalogue>): BetfairBet[] {
  const bets = new Map<string, BetfairBet>();
  for (const o of currentOrders) {
    const m = catalogue.get(o.marketId);
    const matched = o.sizeMatched ?? 0;
    bets.set(o.betId, {
      betId: o.betId,
      placedAt: o.placedDate ?? null,
      settledAt: null,
      event: m?.event?.name ?? `Market ${o.marketId}`,
      market: m?.marketName ?? null,
      selection: m?.runners?.find((r) => r.selectionId === o.selectionId)?.runnerName ?? null,
      side: o.side.toLowerCase(),
      provider: o.customerStrategyRef ?? null,
      status: matched > 0 ? "matched" : o.status === "EXECUTABLE" ? "pending" : "unmatched",
      stake: o.priceSize?.size ?? null,
      matched,
      odds: o.averagePriceMatched && o.averagePriceMatched > 1 ? o.averagePriceMatched : null,
      profit: null,
    });
  }
  // Settled records win over open ones for the same bet.
  for (const o of cleared) {
    const outcome = (o.betOutcome ?? "").toUpperCase();
    const status: BetfairBet["status"] =
      outcome === "WON" || outcome === "PLACE" ? "won" : outcome === "LOST" ? "lost" : outcome === "VOIDED" ? "void" : "unmatched";
    const prev = bets.get(o.betId);
    bets.set(o.betId, {
      betId: o.betId,
      placedAt: o.placedDate ?? prev?.placedAt ?? null,
      settledAt: o.settledDate ?? null,
      event: o.itemDescription?.eventDesc ?? prev?.event ?? `Market ${o.marketId}`,
      market: o.itemDescription?.marketDesc ?? prev?.market ?? null,
      selection: o.itemDescription?.runnerDesc ?? prev?.selection ?? null,
      side: o.side ? o.side.toLowerCase() : (prev?.side ?? null),
      provider: o.customerStrategyRef ?? prev?.provider ?? null,
      status,
      stake: prev?.stake ?? o.sizeSettled ?? null,
      matched: status === "unmatched" ? 0 : (o.sizeSettled ?? prev?.matched ?? null),
      odds: o.priceMatched && o.priceMatched > 1 ? o.priceMatched : (prev?.odds ?? null),
      profit: status === "unmatched" || status === "void" ? 0 : (o.profit ?? null),
    });
  }
  return [...bets.values()];
}

export class BetfairReader {
  private session: { token: string; at: number } | null = null;
  private catalogue = new Map<string, MarketCatalogue>();

  constructor(private readonly creds: Credentials) {}

  private async login(): Promise<string> {
    const body = new URLSearchParams({ username: this.creds.username, password: this.creds.password }).toString();
    const res = await post(LOGIN_URL, body, { "X-Application": this.creds.appKey, "Content-Type": "application/x-www-form-urlencoded" }, { cert: this.creds.cert, key: this.creds.key });
    let parsed: { sessionToken?: string; loginStatus?: string } = {};
    try {
      parsed = JSON.parse(res.text) as typeof parsed;
    } catch {
      throw new Error(`Betfair login failed (HTTP ${res.status}).`);
    }
    if (parsed.loginStatus !== "SUCCESS" || !parsed.sessionToken) {
      throw new Error(`Betfair login refused: ${parsed.loginStatus ?? `HTTP ${res.status}`}.`);
    }
    this.session = { token: parsed.sessionToken, at: Date.now() };
    return parsed.sessionToken;
  }

  private async call<T>(
    operation: "listCurrentOrders" | "listClearedOrders" | "listMarketCatalogue" | "listEvents" | "listMarketBook" | "listCompetitions",
    params: unknown,
    retried = false,
  ): Promise<T> {
    const token = this.session && Date.now() - this.session.at < SESSION_MS ? this.session.token : await this.login();
    const res = await post(`${API_URL}${operation}/`, JSON.stringify(params), {
      "X-Application": this.creds.appKey,
      "X-Authentication": token,
      "Content-Type": "application/json",
      Accept: "application/json",
    });
    if (res.status === 200) return JSON.parse(res.text) as T;
    // An expired session: log in once more and try again.
    if (!retried && /INVALID_SESSION|NO_SESSION/.test(res.text)) {
      this.session = null;
      return this.call<T>(operation, params, true);
    }
    const code = /"errorCode"\s*:\s*"([A-Z_]+)"/.exec(res.text)?.[1];
    throw new Error(`Betfair ${operation} failed: ${code ?? `HTTP ${res.status}`}.`);
  }

  /** Event, market and runner names for markets not seen yet (open orders carry only ids). */
  private async names(marketIds: string[]): Promise<void> {
    const wanted = [...new Set(marketIds)].filter((id) => !this.catalogue.has(id));
    for (let i = 0; i < wanted.length; i += 40) {
      const chunk = wanted.slice(i, i + 40);
      const list = await this.call<MarketCatalogue[]>("listMarketCatalogue", {
        filter: { marketIds: chunk },
        marketProjection: ["EVENT", "RUNNER_DESCRIPTION"],
        maxResults: chunk.length,
      });
      for (const m of list) this.catalogue.set(m.marketId, m);
    }
  }

  /** Every football competition Betfair lists right now (those with upcoming or live matches). */
  async footballCompetitions(): Promise<Array<{ id: string; name: string; region: string | null; marketCount: number }>> {
    const r = await this.call<Array<{ competition: { id: string; name: string }; marketCount?: number; competitionRegion?: string }>>("listCompetitions", {
      filter: { eventTypeIds: ["1"] },
    });
    return r.map((c) => ({ id: c.competition.id, name: c.competition.name, region: c.competitionRegion ?? null, marketCount: c.marketCount ?? 0 }));
  }

  /** Football events on Betfair whose names contain this text, starting from 8 hours ago to 36 hours ahead of `at`. */
  async searchEvents(text: string, at: Date): Promise<Array<{ id: string; name: string; openDate?: string }>> {
    const query = text.replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
    if (!query) return [];
    const r = await this.call<Array<{ event: { id: string; name: string; openDate?: string } }>>("listEvents", {
      filter: {
        eventTypeIds: ["1"],
        textQuery: query,
        marketStartTime: { from: new Date(at.getTime() - 8 * 3_600_000).toISOString(), to: new Date(at.getTime() + 36 * 3_600_000).toISOString() },
      },
    });
    return r.map((e) => ({ id: e.event.id, name: e.event.name, openDate: e.event.openDate }));
  }

  /** The corner markets Betfair offers for an event: name, market code, selections (and ids, for reading a price). */
  async cornerMarkets(eventId: string): Promise<Array<CornerMarket & { marketId: string; runners: Array<{ selectionId: number; runnerName: string }> }>> {
    return (await this.marketsNamed(eventId, "Corner")).filter((m) => /corner/i.test(m.name));
  }

  /** An event's markets whose names contain this text (e.g. "Corner", or a team's name), with codes and selections. */
  async marketsNamed(eventId: string, text: string): Promise<Array<CornerMarket & { marketId: string; runners: Array<{ selectionId: number; runnerName: string }> }>> {
    const markets = await this.call<Array<MarketCatalogue & { description?: { marketType?: string } }>>("listMarketCatalogue", {
      filter: { eventIds: [eventId], textQuery: text },
      marketProjection: ["MARKET_DESCRIPTION", "RUNNER_DESCRIPTION"],
      maxResults: 50,
    });
    return markets
      .map((m) => ({
        name: m.marketName ?? "",
        code: m.description?.marketType ?? "",
        selections: (m.runners ?? []).slice(0, 4).map((r) => r.runnerName),
        marketId: m.marketId,
        runners: m.runners ?? [],
      }));
  }

  /**
   * The best price available to back a selection right now, in one market of an event (by Betfair's market code, e.g.
   * BOTH_TEAMS_TO_SCORE), or null when the market or selection isn't there or has no price.
   */
  async backPrice(eventId: string, marketType: string, selectionName: string): Promise<number | null> {
    return (await this.checkBet(eventId, marketType, selectionName)).price;
  }

  /**
   * Whether Betfair has the exact bet the feed sends for this event (its market code, then its selection wording) and
   * the price of it now. The betting software finds the bet by these same names, so "noMarket" or "noSelection" means
   * it can't place it: the market code or wording on the Sending page doesn't match Betfair's.
   */
  async checkBet(
    eventId: string,
    marketType: string,
    selectionName: string,
    /** "lay" for a LAY pick: the best price available to lay at, instead of the best to back. */
    side: "back" | "lay" = "back",
  ): Promise<{ status: MarketCheck; price: number | null; runners: string[]; marketId?: string; selectionId?: number }> {
    const markets = await this.call<MarketCatalogue[]>("listMarketCatalogue", {
      filter: { eventIds: [eventId], marketTypeCodes: [marketType] },
      marketProjection: ["RUNNER_DESCRIPTION"],
      maxResults: 5,
    });
    const market = markets[0];
    if (!market) return { status: "noMarket", price: null, runners: [] };
    const runners = (market.runners ?? []).map((r) => r.runnerName);
    const runner = market.runners ? findRunner(market.runners, selectionName) : undefined;
    if (!runner) return { status: "noSelection", price: null, runners };
    return { status: "ok", price: await this.priceOf(market.marketId, runner.selectionId, side), runners, marketId: market.marketId, selectionId: runner.selectionId };
  }

  /**
   * Horse racing (Horses page results): the day's open WIN and PLACE markets, with their runners and venue. Only open
   * markets are listed by Betfair, so this is read before the races and the market ids kept (server/horse-results.ts).
   */
  async horseMarkets(fromIso: string, toIso: string): Promise<Array<{ marketId: string; marketType: string; venue: string | null; start: string | null; runners: Array<{ selectionId: number; runnerName: string }> }>> {
    const list = await this.call<Array<MarketCatalogue & { description?: { marketType?: string }; event?: { name?: string; venue?: string }; marketStartTime?: string }>>("listMarketCatalogue", {
      filter: { eventTypeIds: ["7"], marketTypeCodes: ["WIN", "PLACE"], marketStartTime: { from: fromIso, to: toIso } },
      marketProjection: ["RUNNER_DESCRIPTION", "EVENT", "MARKET_START_TIME", "MARKET_DESCRIPTION"],
      maxResults: 1000,
    });
    return list.map((m) => ({ marketId: m.marketId, marketType: m.description?.marketType ?? "", venue: m.event?.venue ?? null, start: m.marketStartTime ?? null, runners: m.runners ?? [] }));
  }

  /**
   * How one selection finished once its market has closed: "WINNER", "LOSER", or "REMOVED" (voided). Null while the
   * market is still open or Betfair no longer has it.
   */
  async runnerResult(marketId: string, selectionId: number): Promise<"WINNER" | "LOSER" | "REMOVED" | null> {
    const books = await this.call<Array<{ status?: string; runners?: Array<{ selectionId: number; status?: string }> }>>("listMarketBook", { marketIds: [marketId] });
    const book = books[0];
    if (!book || book.status !== "CLOSED") return null;
    const s = book.runners?.find((r) => r.selectionId === selectionId)?.status;
    return s === "WINNER" || s === "LOSER" || s === "REMOVED" ? s : null;
  }

  /** The best back (or, with side "lay", lay) price of one selection in one market right now (else its last traded price), or null. */
  async priceOf(marketId: string, selectionId: number, side: "back" | "lay" = "back"): Promise<number | null> {
    const books = await this.call<Array<{ runners?: Array<{ selectionId: number; lastPriceTraded?: number; ex?: { availableToBack?: Array<{ price: number }>; availableToLay?: Array<{ price: number }> } }> }>>(
      "listMarketBook",
      { marketIds: [marketId], priceProjection: { priceData: ["EX_BEST_OFFERS"] } },
    );
    const r = books[0]?.runners?.find((x) => x.selectionId === selectionId);
    const price = (side === "lay" ? r?.ex?.availableToLay?.[0]?.price : r?.ex?.availableToBack?.[0]?.price) ?? r?.lastPriceTraded ?? null;
    return price !== null && price > 1 ? price : null;
  }

  /** Both best prices of one selection and the market's and selection's status (read only; the drip shadow test records these). */
  async quote(marketId: string, selectionId: number): Promise<{ marketStatus: string | null; runnerStatus: string | null; back: number | null; lay: number | null }> {
    const books = await this.call<Array<{ status?: string; runners?: Array<{ selectionId: number; status?: string; ex?: { availableToBack?: Array<{ price: number }>; availableToLay?: Array<{ price: number }> } }> }>>(
      "listMarketBook",
      { marketIds: [marketId], priceProjection: { priceData: ["EX_BEST_OFFERS"] } },
    );
    const book = books[0];
    const r = book?.runners?.find((x) => x.selectionId === selectionId);
    const back = r?.ex?.availableToBack?.[0]?.price;
    const lay = r?.ex?.availableToLay?.[0]?.price;
    return { marketStatus: book?.status ?? null, runnerStatus: r?.status ?? null, back: typeof back === "number" && back > 1 ? back : null, lay: typeof lay === "number" && lay > 1 ? lay : null };
  }

  /** Every bet placed or settled in the last day (or `lookbackMs`), in the stored shape. */
  async recentBets(now = new Date(), lookbackMs = LOOKBACK_MS): Promise<BetfairBet[]> {
    const from = new Date(now.getTime() - lookbackMs).toISOString();
    const current = await this.call<{ currentOrders: CurrentOrder[] }>("listCurrentOrders", {
      dateRange: { from },
      orderProjection: "ALL",
      orderBy: "BY_PLACE_TIME",
      recordCount: 1000,
    });
    const cleared: ClearedOrder[] = [];
    for (const betStatus of ["SETTLED", "LAPSED", "CANCELLED", "VOIDED"] as const) {
      // Betfair returns up to 1000 at a time: the 30-day read pages through them all (at most 10 pages).
      for (let page = 0, fromRecord = 0; page < 10; page++) {
        const r = await this.call<{ clearedOrders: ClearedOrder[]; moreAvailable?: boolean }>("listClearedOrders", {
          betStatus,
          settledDateRange: { from },
          includeItemDescription: true,
          fromRecord,
          recordCount: 1000,
        });
        for (const o of r.clearedOrders) cleared.push({ ...o, betOutcome: betStatus === "SETTLED" ? o.betOutcome : betStatus });
        if (!r.moreAvailable || r.clearedOrders.length === 0) break;
        fromRecord += r.clearedOrders.length;
      }
    }
    await this.names(current.currentOrders.map((o) => o.marketId));

    return toStoredBets(current.currentOrders, cleared, this.catalogue);
  }
}

// ---------------------------------------------------------------------------
// Is the match on Betfair?

/**
 * What Betfair's event list says about a match: on (both teams match an event), nameDiffers (only one team does, so
 * Betfair spells the other differently: a Match names entry fixes it), or off (no event for either team).
 */
export function judgeExchange(
  home: string,
  away: string,
  events: Array<string | { id: string; name: string }>,
): { result: "on" | "nameDiffers" | "off"; event: string | null; eventId: string | null } {
  let best: { score: number; name: string; id: string | null } | null = null;
  for (const e of events) {
    const name = typeof e === "string" ? e : e.name;
    // An event only counts if it can really be this match: the same squad, and the other team the same club when only
    // one name matches (otherwise "Portugalete v Alaves B" was taken for "Portugal v Norway").
    const pickEvent = `${home} v ${away}`;
    const score = couldBeSameMatch(name, pickEvent) ? eventScore(name, pickEvent) : 0;
    if (!best || score > best.score) best = { score, name, id: typeof e === "string" ? null : e.id };
  }
  if (best?.score === 2) return { result: "on", event: best.name, eventId: best.id };
  if (best?.score === 1) return { result: "nameDiffers", event: best.name, eventId: best.id };
  return { result: "off", event: null, eventId: null };
}

/** The runner whose name matches the feed's selection wording, ignoring case, punctuation and word order. */
export function findRunner<T extends { runnerName: string }>(runners: T[], selectionName: string): T | undefined {
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]+/g, " ").trim().split(" ").sort().join(" ");
  const want = words(selectionName);
  return runners.find((r) => r.runnerName.trim().toLowerCase() === selectionName.trim().toLowerCase()) ?? runners.find((r) => words(r.runnerName) === want);
}

/** Words that say nothing about which club it is. */
const COMMON = new Set(["fc", "afc", "cf", "sc", "ac", "fk", "sk", "cd", "club", "united", "city", "town", "real", "sporting", "deportivo", "atletico", "athletic", "women", "u17", "u18", "u19", "u20", "u21", "u23", "reserves", "res"]);

/**
 * The word to search Betfair for: the team's longest distinctive word ("Wigan" for "Wigan Athletic U21"). One word finds
 * the event however the rest of the name is written; judgeExchange then checks both teams properly.
 */
export function searchWord(team: string): string {
  const words = team.normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^A-Za-z0-9]+/).filter((w) => w.length >= 3);
  const distinctive = words.filter((w) => !COMMON.has(w.toLowerCase()));
  const pool = distinctive.length > 0 ? distinctive : words;
  return pool.sort((a, b) => b.length - a.length)[0] ?? team;
}

/** Alerts are looked up while their match is still listed: Betfair drops an event soon after it finishes. */
const CHECK_WITHIN_MS = 90 * 60 * 1000;
const CHECKS_PER_POLL = 10;

/** Whether Betfair has the bet the feed would send for an alert's match: see BetfairReader.checkBet. */
export type MarketCheck = "ok" | "noMarket" | "noSelection";

export interface CornerMarket {
  name: string;
  /** The market code the bet feed would need, e.g. FIRST_HALF_CORNERS. */
  code: string;
  selections: string[];
}

const CORNER_MARKETS_KEY = "betfair_corner_markets";
const TEAM_MARKETS_KEY = "betfair_team_markets";

/**
 * Corner markets seen on Betfair for First Half Corner Race alerts, by code, newest first. The strategy can't be sent
 * until its exact market is known; this shows what Betfair actually offers so it can be chosen.
 */
export function cornerMarketsSeen(db: EngineDb): Array<CornerMarket & { seenAt: string; example: string }> {
  return marketsSeen(db, CORNER_MARKETS_KEY);
}

/**
 * Team goal markets seen on Betfair for the favourite in "Pass Master 1st half" alerts (favourite to score again), by
 * code, newest first: to choose the market codes to send it with.
 */
export function teamMarketsSeen(db: EngineDb): Array<CornerMarket & { seenAt: string; example: string }> {
  // Filtered on reading too, so markets noted before the filter existed (whole-match ones) drop out of the list.
  return marketsSeen(db, TEAM_MARKETS_KEY).filter(isTeamGoalsMarket);
}

/**
 * One team's own goals market ("Germany Over/Under 1.5 Goals", code TEAM_A_OVER_UNDER_15). Searching an event by the
 * team's name also returns its whole-match markets (Over/Under, First Half Goals...), which aren't the team's goals.
 */
export function isTeamGoalsMarket(m: { code: string | null }): boolean {
  return /^TEAM_[AB]_OVER_UNDER_\d+$/.test(m.code ?? "");
}

function marketsSeen(db: EngineDb, key: string): Array<CornerMarket & { seenAt: string; example: string }> {
  try {
    const raw = db.getSetting(key);
    const map = raw ? (JSON.parse(raw) as Record<string, CornerMarket & { seenAt: string; example: string }>) : {};
    return Object.values(map).sort((a, b) => (a.seenAt < b.seenAt ? 1 : -1));
  } catch {
    return [];
  }
}

/**
 * A team's own goals market and its "Over <line>" selection, found by name (e.g. "Lens Over/Under 1.5 Goals" with
 * "Over 1.5 Goals"), so a favourite-to-score pick can be priced before its market codes are set.
 */
export function teamGoalsRunner<M extends { name: string; runners: Array<{ selectionId: number; runnerName: string }> }>(
  markets: M[],
  team: string,
  line: number,
): { market: M; selectionId: number } | null {
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const t = words(team);
  const over = new RegExp(`\\bover\\s*${line.toFixed(1).replace(".", "\\.")}\\b`, "i");
  for (const m of markets) {
    const name = words(m.name);
    if (!name.includes(t) || !/over|under|goals/.test(name)) continue;
    const runner = m.runners.find((r) => over.test(r.runnerName));
    if (runner) return { market: m, selectionId: runner.selectionId };
  }
  return null;
}

/**
 * The first-half corners market and its "Over <line>" selection, found by name, so a First Half Corner Race pick can be
 * priced before its market code is set on the Sending page.
 */
export function firstHalfCornersRunner<M extends { name: string; runners: Array<{ selectionId: number; runnerName: string }> }>(
  markets: M[],
  line: number,
): { market: M; selectionId: number } | null {
  const over = new RegExp(`\\bover\\s*${line.toFixed(1).replace(".", "\\.")}\\b`, "i");
  for (const m of markets) {
    if (!/\b(1st|first)\s*half\b/i.test(m.name)) continue;
    const runner = m.runners.find((r) => over.test(r.runnerName));
    if (runner) return { market: m, selectionId: runner.selectionId };
  }
  return null;
}

function noteCornerMarkets(db: EngineDb, markets: CornerMarket[], example: string): void {
  noteMarkets(db, CORNER_MARKETS_KEY, markets, example);
}

function noteMarkets(db: EngineDb, key: string, markets: CornerMarket[], example: string): void {
  if (markets.length === 0) return;
  const map = Object.fromEntries(marketsSeen(db, key).map((m) => [m.code || m.name, m]));
  const now = new Date().toISOString();
  for (const m of markets) map[m.code || m.name] = { ...m, seenAt: now, example };
  db.setSetting(key, JSON.stringify(map));
}

type MatchCache = Map<
  string,
  { result: "on" | "nameDiffers" | "off"; event: string | null; eventId: string | null; candidates: Array<{ id: string; name: string }>; at: number }
>;

/**
 * The events Betfair's search returned that come closest to the alert's match, best first: those with one team
 * matching, then those sharing a word of 4+ letters with either team. Offered on Live when the match wasn't found, so a
 * game Betfair lists under other team names can be picked ("Odra Bytom" for "Odra Bytom Odrzanski").
 */
export function nearMatches(home: string, away: string, events: Array<{ id: string; name: string }>, limit = 5): Array<{ id: string; name: string }> {
  const words = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4);
  const ours = [...words(home), ...words(away)];
  const pickEvent = `${home} v ${away}`;
  const seen = new Set<string>();
  return events
    .filter((e) => / v /i.test(e.name) && !seen.has(e.id) && seen.add(e.id))
    .map((e) => ({
      e,
      score: eventScore(e.name, pickEvent) * 10 + words(e.name).filter((w) => ours.some((o) => o.startsWith(w) || w.startsWith(o))).length,
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.e);
}

async function checkNewAlerts(db: EngineDb, reader: BetfairReader, cache: MatchCache): Promise<void> {
  const namer = exchangeNamer(db);
  const settings = getSendingSettings(db);
  const now = Date.now();
  for (const p of db.picksToCheckOnExchange(new Date(now - CHECK_WITHIN_MS).toISOString(), CHECKS_PER_POLL)) {
    if (!p.home || !p.away) {
      db.setPickExchange(p.id, "unknown", null);
      continue;
    }
    // Names as the exchange writes them (Match names on the Sending page), the same as the bet feed sends.
    const home = namer(p.home);
    const away = namer(p.away);
    const key = `${home}|${away}`.toLowerCase();
    let found = cache.get(key);
    if (!found || now - found.at > 30 * 60 * 1000) {
      const at = new Date(p.firstSeenAt);
      // Every event the searches return, kept to offer the nearest ones if the match isn't found.
      const seen: Array<{ id: string; name: string; openDate?: string }> = [];
      const search = async (text: string) => {
        const events = await reader.searchEvents(text, at);
        seen.push(...events);
        return events;
      };
      let judged = judgeExchange(home, away, await search(searchWord(home)));
      if (judged.result !== "on") {
        const byAway = judgeExchange(home, away, await search(searchWord(away)));
        if (byAway.result === "on" || (byAway.result === "nameDiffers" && judged.result === "off")) judged = byAway;
      }
      // One word can miss (Betfair's search is word-based and some names are abbreviated): try each full name too.
      for (const name of [home, away]) {
        if (judged.result !== "off") break;
        const byName = judgeExchange(home, away, await search(name));
        if (byName.result !== "off") judged = byName;
      }
      // One team spelled differently, but it can only be this match: learn the name and bet it under Betfair's.
      const full = judged.result === "nameDiffers" ? db.getLivePick(p.id) : null;
      const name = full ? nameToLearn(full, home, away, judged, seen) : null;
      const learned = full && name ? learnName(db, full, name, judged.event!) : null;
      if (learned) {
        judged = { ...judged, result: "on" };
        void notifyLearned(db, learned);
      }
      found = { ...judged, candidates: judged.result === "off" ? nearMatches(home, away, seen) : [], at: now };
      cache.set(key, found);
    }
    // The price of the bet the feed would send, read now, so the pick can be priced even when the alert has none.
    let odds: number | null = null;
    let check: { status: MarketCheck; detail: string } | null = null;
    const pick = found.result === "on" && found.eventId ? db.getLivePick(p.id) : null;
    if (pick) {
      const market = feedMarket(pick, settings, namer);
      if (!("error" in market)) {
        const bet = await reader.checkBet(found.eventId!, market.marketType, market.selectionName, isLayGroupMarket(pick.market) ? "lay" : "back").catch(() => null);
        if (bet) {
          odds = bet.price;
          check = {
            status: bet.status,
            detail:
              bet.status === "noMarket"
                ? `Betfair has no ${market.marketType} market for this match.`
                : bet.status === "noSelection"
                  ? `Betfair's ${market.marketType} market has no "${market.selectionName}"; it has ${bet.runners.map((r) => `"${r}"`).join(", ")}.`
                  : `${market.marketType} · ${market.selectionName}`,
          };
          if (bet.status !== "ok") log.warn(`Bet not on Betfair as sent (pick ${p.id}, ${home} v ${away}): ${check.detail}`);
        }
      }
    }
    db.setPickExchange(p.id, found.result, found.event, odds, check, found.eventId);
    db.setPickExchangeCandidates(p.id, found.result === "off" ? found.candidates : null);
    // Favourite to score again ("Pass Master 1st half"): note the favourite's goal markets on offer (to choose the codes),
    // and if they aren't set yet, find the favourite's goals market by name to price the pick anyway.
    if (pick?.market === "FAVOURITE_TO_SCORE" && found.eventId && pick.detail?.favourite) {
      const team = namer(pick.detail.favourite === "home" ? (pick.home ?? "") : (pick.away ?? ""));
      const markets = team ? await reader.marketsNamed(found.eventId, team).catch(() => []) : [];
      noteMarkets(
        db,
        TEAM_MARKETS_KEY,
        markets.filter(isTeamGoalsMarket).map(({ name, code, selections }) => ({ name, code, selections })),
        `${found.event ?? `${home} v ${away}`} (favourite ${team})`,
      );
      const line = pick.detail.targetLine ?? null;
      const hit = odds === null && line !== null ? teamGoalsRunner(markets, team, line) : null;
      if (hit) {
        odds = await reader.priceOf(hit.market.marketId, hit.selectionId).catch(() => null);
        if (odds !== null) db.setPickExchange(p.id, found.result, found.event, odds, check, found.eventId);
      }
    }
    // First Half Corner Race: note the corner markets on offer (to choose its market code), and if its code isn't set
    // yet, find the first-half corners market by name to price the pick anyway.
    if (pick?.market === "FIRST_HALF_CORNERS" && found.eventId) {
      const markets = await reader.cornerMarkets(found.eventId).catch(() => []);
      noteCornerMarkets(
        db,
        markets.map(({ name, code, selections }) => ({ name, code, selections })),
        found.event ?? `${home} v ${away}`,
      );
      const line = pick.detail?.targetLine ?? null;
      const hit = odds === null && line !== null ? firstHalfCornersRunner(markets, line) : null;
      if (hit) {
        odds = await reader.priceOf(hit.market.marketId, hit.selectionId).catch(() => null);
        if (odds !== null) db.setPickExchange(p.id, found.result, found.event, odds, check, found.eventId);
      }
    }
    if (found.result === "off") log.info(`Not on Betfair: ${home} v ${away} (pick ${p.id}).`);
  }
}

/** How many held picks have their price read again per poll. */
const REPRICE_PER_POLL = 10;

/**
 * Picks held back because Betfair's price was below their strategy's minimum odds (see buildFeed): reads the price
 * again, so a pick goes out as soon as its price reaches the minimum, while its match can still be bet.
 */
/** Reads the price of picks held for their minimum (or maximum lay) odds again. Returns how many prices moved. */
async function repriceHeld(db: EngineDb, reader: BetfairReader): Promise<number> {
  const settings = getSendingSettings(db);
  if (!settings.enabled) return 0;
  const namer = exchangeNamer(db);
  const now = Date.now();
  const held = db
    .listLivePicks(200)
    .filter((p) => {
      if (p.sentAt !== null || p.status !== "captured" || p.excluded || p.exchange !== "on" || !p.exchangeEventId || p.exchangeOdds === null) return false;
      const key = strategyLabel(p.strategy).toLowerCase();
      if (settings.strategies[key] !== true || now > betableUntil(p, settings.maxAgeMinutes)) return false;
      // A lay waits for its price to FALL to the maximum lay price; a back bet for its price to RISE to the minimum.
      if (isLayMarket(p.market)) {
        const max = settings.maxLayOdds[key];
        return max !== undefined && p.exchangeOdds > max;
      }
      const min = settings.minOdds[key];
      return min !== undefined && p.exchangeOdds < min;
    })
    .slice(0, REPRICE_PER_POLL);
  let moved = 0;
  for (const p of held) {
    const market = feedMarket(p, settings, namer);
    if ("error" in market) continue;
    const bet = await reader.checkBet(p.exchangeEventId!, market.marketType, market.selectionName, isLayGroupMarket(p.market) ? "lay" : "back").catch(() => null);
    if (bet?.price != null && bet.price !== p.exchangeOdds) {
      db.setPickExchangeOdds(p.id, bet.price);
      moved++;
    }
  }
  return moved;
}

// ---------------------------------------------------------------------------
// The poller

export interface BetfairLinkStatus {
  configured: boolean;
  /** Settings still needed, by name. */
  missing: string[];
  /** When Betfair last answered, and when the last attempt failed and why. */
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  /** Bets seen on the last good poll. */
  lastCount: number;
  /** When Betfair's list of competitions was last saved. */
  competitionsAt?: string | null;
}

const status: BetfairLinkStatus = { configured: false, missing: [], lastOkAt: null, lastErrorAt: null, lastError: null, lastCount: 0 };

let sharedReader: BetfairReader | null = null;

/** The read-only Betfair reader once the poller has started (null when the Betfair link isn't set up). Edge prices use it. */
export function getExchangeReader(): BetfairReader | null {
  return sharedReader;
}

export function getBetfairLinkStatus(): BetfairLinkStatus {
  return { ...status, missing: [...status.missing] };
}

/** Runs the new-alert match check now (set while the poller runs). */
let checkNow: (() => void) | null = null;

/**
 * Called once new alerts' matches have been looked up, or a held pick's price has moved: direct betting's wake (set in
 * main.ts; this module can't import direct.ts, which imports it). Without it a pick ready to bet waited for direct
 * betting's next 4-second pass, about 2 seconds on average (20 Oct 2026: 3.2 s from alert to bet, median).
 */
let onReady: (() => void) | null = null;
export function whenPicksReady(fn: () => void): void {
  onReady = fn;
}

/**
 * Looks up a new alert's match on Betfair straight away, rather than at the next 45-second poll, so the bet feed can
 * send Betfair's own event name (see buildFeed's holdForExchangeMs). Does nothing when the Betfair link isn't set up.
 */
export function requestExchangeCheck(): void {
  checkNow?.();
}

/** Starts reading bets from Betfair every POLL_MS, if the settings are there. Returns a stop function. */
export function startBetfairPoller(db: EngineDb): () => void {
  const creds = readCredentials();
  status.missing = missingSettings();
  status.configured = creds !== null;
  if (!creds) {
    log.info(`Betfair bet check is off until these engine settings are added: ${status.missing.join(", ")}.`);
    return () => {};
  }
  const reader = new BetfairReader(creds);
  sharedReader = reader;
  const exchangeCache: MatchCache = new Map();
  let running = false;
  let competitionsAt = 0;
  let wideAt = 0;
  // The match lookup runs from the poll and on demand (requestExchangeCheck), one at a time; a request made while
  // one is running runs it again afterwards, so a new alert is never left for the next poll.
  let looking = false;
  let lookAgain = false;
  const lookup = async (): Promise<void> => {
    if (looking) {
      lookAgain = true;
      return;
    }
    looking = true;
    try {
      do {
        lookAgain = false;
        await checkNewAlerts(db, reader, exchangeCache).catch((err: unknown) => {
          log.warn(`Betfair event lookup failed: ${err instanceof Error ? err.message : String(err)}`);
        });
      } while (lookAgain);
    } finally {
      looking = false;
    }
    // A new pick waits for this check before it can be bet: bet it now rather than at the next pass.
    onReady?.();
  };
  checkNow = () => void lookup();
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const bets = await reader.recentBets();
      db.saveBetfairBets(bets, new Date().toISOString());
      // Once a day, the last 30 days of settled bets too: one that settled while GoalBrew was down (the usual read only
      // looks back a day) would otherwise stay open for good.
      if (Date.now() - wideAt > WIDE_EVERY_MS) {
        wideAt = Date.now();
        await reader
          .recentBets(new Date(), WIDE_LOOKBACK_MS)
          .then((old) => db.saveBetfairBets(old, new Date().toISOString()))
          .catch((err: unknown) => log.warn(`Betfair 30-day bet read failed: ${err instanceof Error ? err.message : String(err)}`));
      }
      // Bets GoalBrew placed itself (direct.ts) are linked by their bet id before any guessing by match and time.
      db.linkDirectBets();
      const linked = matchBets(db);
      if (linked > 0) log.info(`Betfair: ${linked} new bet(s) linked to picks.`);
      const corrected = db.markBetPicksOnExchange();
      if (corrected > 0) log.info(`Betfair: ${corrected} pick(s) marked on Betfair from their placed bets.`);
      for (const c of db.applyBetfairResults()) log.info(`Betfair: pick ${c.id} amended ${c.from} → ${c.to} to match how Betfair settled its bet.`);
      // Live picks whose score never came, a day on: settled from how Betfair settled their bets.
      for (const c of db.settleOpenFromBetfair(new Date(Date.now() - 86_400_000).toISOString()))
        log.info(`Betfair: pick ${c.id} had no full-time score; settled ${c.result} from its Betfair bet.`);
      status.lastOkAt = new Date().toISOString();
      status.lastCount = bets.length;
      // Picks still with no bet 3 minutes after sending: one push notification each (betfair/unplaced.ts).
      await notifyUnplaced(db, status.lastOkAt).catch((err: unknown) => log.warn(`Not-placed check failed: ${err instanceof Error ? err.message : String(err)}`));
      if (status.lastError) log.info("Betfair bet check is working again.");
      status.lastError = null;
      // Every few hours, save the competitions Betfair lists (for the Leagues page's Betfair coverage check).
      if (Date.now() - competitionsAt > COMPETITIONS_EVERY_MS) {
        competitionsAt = Date.now();
        await reader
          .footballCompetitions()
          .then((list) => {
            db.saveBetfairCompetitions(list, new Date().toISOString());
            status.competitionsAt = new Date().toISOString();
          })
          .catch((err: unknown) => log.warn(`Betfair competitions list failed: ${err instanceof Error ? err.message : String(err)}`));
      }
      // Then look up any new alerts' matches; a failure here leaves them to try again next time.
      await lookup();
      // And read again the price of picks waiting for it to reach their minimum odds; one that moved may be ready to bet.
      const repriced = await repriceHeld(db, reader).catch((err: unknown) => {
        log.warn(`Betfair re-pricing failed: ${err instanceof Error ? err.message : String(err)}`);
        return 0;
      });
      if (repriced > 0) onReady?.();
      // And read the price of recent picks' bets again a few minutes later (Strategies: price check).
      await runPriceChecks(db, reader).catch((err: unknown) => log.warn(`Price check failed: ${err instanceof Error ? err.message : String(err)}`));
      // And, silently, the price paths of the four half-time strategies for the drip shadow test (betfair/drip-shadow.ts).
      await runDripShadow(db, reader).catch((err: unknown) => log.warn(`Drip shadow failed: ${err instanceof Error ? err.message : String(err)}`));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Log a new problem once, not every 45 seconds.
      if (message !== status.lastError) log.warn(`Betfair bet check failed: ${message}`);
      status.lastError = message;
      status.lastErrorAt = new Date().toISOString();
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
  log.info("Betfair bet check started (read only, every 45 seconds).");
  return () => {
    clearInterval(timer);
    checkNow = null;
  };
}

// ---------------------------------------------------------------------------
// Placement status per pick, for the Live page

/** How long after a pick is sent the betting software normally places it; past this with no bet, it's "not placed". */
/** The same 3 minutes as the "not placed" notification (betfair/unplaced.ts). */
const NOT_PLACED_AFTER_MS = UNPLACED_AFTER_MS;

type PlacementState = "checking" | "beforeKickoff" | "waiting" | "matched" | "won" | "lost" | "lapsed" | "notPlaced" | "manual";

export interface Placement {
  state: PlacementState;
  /** Stake asked for and matched, average price matched, and profit once settled (all across the pick's bets). */
  stake: number | null;
  matched: number;
  odds: number | null;
  profit: number | null;
  bets: number;
  /** Logged on Live as placed by hand. */
  manual?: { stake: number; odds: number } | null;
}

/**
 * Where each pick sent in the last `hours` stands on Betfair: matched (and at what price), waiting to be matched,
 * settled, lapsed, or not placed at all. "Not placed" is only said once Betfair has been checked at least
 * NOT_PLACED_AFTER_MS after the pick was sent; until then it is "checking".
 */
export function pickPlacements(db: EngineDb, link: BetfairLinkStatus, now = new Date(), hours = 12): Record<number, Placement> {
  const since = now.getTime() - hours * 60 * 60 * 1000;
  const byPick = new Map<number, ReturnType<EngineDb["listBetfairBets"]>>();
  for (const b of db.listBetfairBets()) if (b.pickId !== null) (byPick.get(b.pickId) ?? byPick.set(b.pickId, []).get(b.pickId)!).push(b);
  const lastOk = link.lastOkAt ? Date.parse(link.lastOkAt) : null;
  const out: Record<number, Placement> = {};
  for (const p of db.listSentPicks(new Date(since).toISOString())) {
    const sent = Date.parse(p.sentAt);
    if (sent < since) continue;
    const bets = byPick.get(p.id) ?? [];
    const matched = bets.reduce((n, b) => n + (b.matched ?? 0), 0);
    const odds = matched > 0 ? bets.reduce((n, b) => n + (b.matched ?? 0) * (b.odds ?? 0), 0) / matched : null;
    const settled = bets.filter((b) => b.status === "won" || b.status === "lost");
    // A bet placed by hand (and nothing on Betfair for it): settled from the pick's own result.
    if (p.manualBet && bets.length === 0) {
      const result = db.getLivePick(p.id)?.result ?? null;
      const m = p.manualBet;
      out[p.id] = {
        state: result === "hit" ? "won" : result === "miss" ? "lost" : "manual",
        stake: m.stake,
        matched: m.stake,
        odds: m.odds,
        profit: result === "hit" ? Math.round(m.stake * (m.odds - 1) * 100) / 100 : result === "miss" ? -m.stake : null,
        bets: 0,
        manual: { stake: m.stake, odds: m.odds },
      };
      continue;
    }
    let state: PlacementState;
    if (settled.length > 0) state = settled.some((b) => b.status === "won") ? "won" : "lost";
    else if (matched > 0) state = "matched";
    else if (bets.some((b) => b.status === "pending")) state = "waiting";
    else if (bets.length > 0) state = "lapsed";
    else {
      // The betting software bets as soon as it reads a pick, pre-match ones included (its betting window opens before
      // the alert arrives), so no bet 3 minutes on means it turned the pick down. A pre-match pick stays in the feed
      // until kick-off, so it can still be placed later, and then shows as placed.
      state = lastOk !== null && lastOk >= sent + NOT_PLACED_AFTER_MS ? "notPlaced" : "checking";
    }
    out[p.id] = {
      state,
      stake: bets.reduce<number | null>((n, b) => (b.stake === null ? n : (n ?? 0) + b.stake), null),
      matched: Math.round(matched * 100) / 100,
      odds: odds === null ? null : Math.round(odds * 100) / 100,
      profit: settled.length > 0 ? Math.round(bets.reduce((n, b) => n + (b.profit ?? 0), 0) * 100) / 100 : null,
      bets: bets.length,
    };
  }
  return out;
}
