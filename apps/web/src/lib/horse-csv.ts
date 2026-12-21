/**
 * Horses as CSV files, for the download buttons on the Horse log page (the owner, 21 Dec 2026: to take the horse
 * stats into other tools). Two files:
 *   bets  every bet saved on the Horses page, with what it cost and returned, plus a row per day's EW Yankee
 *   tips  every horse the daily fetch logged, with its Betfair result, level-stakes points and the bet taken on it
 * Pure functions: the page passes in what it already loaded, so nothing new is asked of the engine.
 */
import type { HorseBet, HorseDay, HorseTipLogEntry, HorseTipResult } from "@/server/engine-client";
import { moneyOf, RANK_LABEL, yankees } from "./horses";

type Cell = string | number | null | undefined;

/** One CSV cell. Text that a spreadsheet would read as a formula (=, +, -, @ first) is kept as text. */
function cell(v: Cell): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Header and rows as CSV text, with Windows line ends and a byte-order mark so Excel reads £ and accents. */
export function toCsv(header: string[], rows: Cell[][]): string {
  return "\uFEFF" + [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const RESULT_TEXT: Record<HorseBet["result"], string> = { won: "Won", placed: "Placed", lost: "Lost", void: "Void", pending: "Pending" };
const choice = (rank: number) => RANK_LABEL[rank as HorseBet["rank"]] ?? `Pick ${rank}`;

/** Every saved bet, oldest first, then each day's EW Yankee. */
export function betsCsv(bets: HorseBet[], days: HorseDay[]): string {
  const header = ["Date", "Choice", "Horse", "Course", "Bet type", "Stake per part (£)", "Odds", "Decimal odds", "Place terms", "Places", "Result", "Cost (£)", "Returned (£)", "Profit (£)"];
  const sorted = [...bets].sort((a, b) => a.day.localeCompare(b.day) || a.rank - b.rank);
  const rows: Cell[][] = sorted.map((b) => {
    const m = moneyOf(b);
    return [
      b.day, choice(b.rank), b.horse, b.course, b.betType === "ew" ? "Each-way" : "Win", b.stake, b.oddsText, b.odds,
      b.betType === "ew" && b.ewFraction ? `1/${b.ewFraction}` : null, b.betType === "ew" ? b.ewPlaces : null,
      RESULT_TEXT[b.result], m.cost, m.returned, m.profit,
    ];
  });
  for (const y of yankees(days, bets).sort((a, b) => a.day.localeCompare(b.day))) {
    rows.push([y.day, "EW Yankee", "Day's four selections", null, "EW Yankee (22 bets)", y.unit, null, null, null, null, y.returned === null ? "Pending" : "Settled", y.cost, y.returned, y.profit]);
  }
  return toCsv(header, rows);
}

/** Every logged tip, oldest first, with what Betfair's results say and whether a bet was taken. */
export function tipsCsv(tipLog: HorseTipLogEntry[], tipResults: HorseTipResult[], bets: HorseBet[]): string {
  const header = ["Date", "Choice", "Horse", "Course", "Race time", "Tipped odds", "Tipped as", "Places", "Result", "Placed", "Betfair SP", "Place SP", "Points staked", "Points profit", "Your bet", "Your result"];
  const results = new Map(tipResults.map((r) => [`${r.day}|${r.rank}`, r]));
  const sorted = [...tipLog].sort((a, b) => a.day.localeCompare(b.day) || a.rank - b.rank);
  const rows: Cell[][] = sorted.map((t) => {
    const o = results.get(`${t.day}|${t.rank}`) ?? null;
    const bet = bets.find((b) => b.day === t.day && b.horse && norm(b.horse) === norm(t.horse)) ?? null;
    return [
      t.day, choice(t.rank), t.horse, t.course, t.raceTime, t.oddsText, t.betType === "ew" ? "Each-way" : "Win", t.betType === "ew" ? t.ewPlaces : null,
      !o ? "No result yet" : o.result === "won" ? "Won" : o.result === "lost" ? "Lost" : "Not in Betfair's files",
      o?.placed === true ? "Yes" : o?.placed === false ? "No" : null,
      o?.bsp ?? null, o?.placeBsp ?? null, o?.points?.staked ?? null, o?.points?.profit ?? null,
      bet ? `£${bet.stake} ${bet.betType === "ew" ? "each-way" : "win"} at ${bet.oddsText}` : "Not bet",
      bet ? RESULT_TEXT[bet.result] : null,
    ];
  });
  return toCsv(header, rows);
}
