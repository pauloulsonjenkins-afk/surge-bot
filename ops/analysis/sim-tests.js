#!/usr/bin/env node
/**
 * Scores the 11 ideas from the 30 Nov 2026 strategy review (ops/reports/2026-11-30-sim-test-plan.md) on NEW bets only.
 * Data-based analysis, not advice: it never changes anything, it only reads a CSV.
 *
 *   node ops/analysis/sim-tests.js <goalbrew-all-picks-YYYY-MM-DD.csv> [--since 2026-12-01]
 *
 * The CSV is the admin site's "Download every pick" export (GET /api/admin/picks/export). The default --since is
 * 2026-12-01, the day after the ideas were found: bets before it were used to find them, so they can't test them.
 *
 * Counted exactly as in the review: settled (hit or miss), not removed, with a stake and a profit, placed in Sim, on
 * Betfair or by hand ("sent, not placed" is left out). Return per £1 = the average of profit / stake, so every bet counts
 * as £1 (a lay as £1 of liability). Likely range = ±1.96 standard errors.
 * Price = the export's "Odds" column. For lays it is the price of backing the other side, so the lay price is
 * odds / (odds - 1). The site's Golden slices use the alert's own price instead, so small differences are expected.
 *
 * Stop / go rules (from the plan):
 *   slice:     check at 200 new bets (300 for lays). GO to a small Live trial only if it is ahead, the bottom of its
 *              likely range is above -5%, and it beats the rest of its strategy. STOP if it is no better than the rest.
 *   leave-out: check at 150 removed bets (300 for the lay price cap). KEEP THE CUT if the removed bets lose 5p+ per £1 and do worse than the kept
 *              ones. DROP THE CUT if they do about as well as the kept ones (within 2 points).
 */
"use strict";
const fs = require("fs");

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const sinceAt = args.indexOf("--since");
const SINCE = sinceAt >= 0 ? args[sinceAt + 1] : "2026-12-01";
if (!file || !/^\d{4}-\d{2}-\d{2}$/.test(SINCE ?? "")) {
  console.error("Usage: node ops/analysis/sim-tests.js <picks-export.csv> [--since YYYY-MM-DD]");
  process.exit(1);
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      row.push(field.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field.length || row.length) rows.push([...row, field]);
  return rows;
}

const table = parseCsv(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
const head = table[0];
const col = (name) => {
  const i = head.indexOf(name);
  if (i < 0) throw new Error(`The export has no "${name}" column: is this the "Download every pick" file?`);
  return i;
};
const C = Object.fromEntries(
  [
    "Date", "Hour", "Strategy (InPlayGuru)", "How bet", "Country", "Minute", "Home goals", "Away goals", "Market", "Odds",
    "Stake £", "Profit £", "Result", "Excluded", "xG home", "xG away",
  ].map((n) => [n, col(n)]),
);
const num = (v) => (v === "" || v == null ? null : Number(v));
const THIRD_PARTY = /^(Telegram|TipMan|Best Value Cuppa)/;

const bets = [];
for (const r of table.slice(1)) {
  if (r.length < head.length / 2) continue;
  const result = r[C.Result];
  if (result !== "hit" && result !== "miss") continue;
  if (r[C.Excluded] === "yes") continue;
  const how = r[C["How bet"]];
  if (how !== "Sim" && how !== "Betfair bet" && how !== "placed by hand") continue;
  const stake = num(r[C["Stake £"]]);
  const profit = num(r[C["Profit £"]]);
  if (!stake || profit === null) continue;
  const date = r[C.Date];
  if (date < SINCE) continue;
  const strategy = r[C["Strategy (InPlayGuru)"]];
  const market = r[C.Market];
  const odds = num(r[C.Odds]);
  const lay = /_LAY$/.test(market);
  bets.push({
    date,
    hour: num(r[C.Hour]),
    strategy,
    real: how !== "Sim",
    country: r[C.Country] || "",
    minute: num(r[C.Minute]),
    hg: num(r[C["Home goals"]]),
    ag: num(r[C["Away goals"]]),
    market,
    odds,
    layPrice: lay && odds && odds > 1 ? odds / (odds - 1) : null,
    lay,
    back: !lay && !THIRD_PARTY.test(strategy),
    xgLead: num(r[C["xG home"]]) !== null && num(r[C["xG away"]]) !== null ? num(r[C["xG home"]]) - num(r[C["xG away"]]) : null,
    ret: profit / stake,
    won: result === "hit",
  });
}

function stats(list) {
  const n = list.length;
  if (!n) return { n: 0, roi: null, moe: null, hit: null, real: 0 };
  const mean = list.reduce((t, b) => t + b.ret, 0) / n;
  const sd = Math.sqrt(list.reduce((t, b) => t + (b.ret - mean) ** 2, 0) / n);
  return { n, roi: mean, moe: (1.96 * sd) / Math.sqrt(n), hit: list.filter((b) => b.won).length / n, real: list.filter((b) => b.real).length };
}
const pct = (v, d = 1) => (v === null ? "–" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(d)}%`);
const show = (s) => (s.n ? `${String(s.n).padStart(5)} bets  ${pct(s.roi).padStart(7)}  range ${pct(s.roi - s.moe, 0)} to ${pct(s.roi + s.moe, 0)}` : "    0 bets");

const of = (name) => bets.filter((b) => b.strategy === name);
const apart = (b) => (b.hg === null || b.ag === null ? null : Math.abs(b.hg - b.ag));

/** A slice against the rest of its strategy. */
function slice(list, test, checkAt) {
  const inside = stats(list.filter(test));
  const rest = stats(list.filter((b) => !test(b)));
  let verdict;
  if (inside.n < checkAt) verdict = `keep watching (${inside.n} of ${checkAt})`;
  else if (inside.roi > 0 && inside.roi - inside.moe > -0.05 && (rest.n === 0 || inside.roi > rest.roi)) verdict = "GO: a small Live trial is supported (your call)";
  else if (rest.n > 0 && inside.roi <= rest.roi) verdict = "STOP: no better than the rest of the strategy";
  else verdict = "not proven either way: keep watching";
  return [`  slice ${show(inside)}`, `  rest  ${show(rest)}`, `  -> ${verdict}`];
}

/** A leave-out: the bets a cut would remove against the ones it keeps. */
function leaveOut(list, removed, checkAt = 150) {
  const cut = stats(list.filter(removed));
  const kept = stats(list.filter((b) => !removed(b)));
  let verdict;
  if (cut.n < checkAt) verdict = `keep watching (${cut.n} of ${checkAt} removed bets)`;
  else if (cut.roi <= -0.05 && (kept.n === 0 || cut.roi < kept.roi)) verdict = "KEEP THE CUT: the removed bets keep losing";
  else if (kept.n > 0 && cut.roi >= kept.roi - 0.02) verdict = "DROP THE CUT: the removed bets do as well as the rest";
  else verdict = "not proven either way: keep watching";
  return [`  removed ${show(cut)}`, `  kept    ${show(kept)}`, `  -> ${verdict}`];
}

const nextGoalOrHomeLays = bets.filter((b) => b.market === "NEXT_GOAL_LAY" || b.market === "HOME_WIN_LAY");
const backBets = bets.filter((b) => b.back);
const STRONG_COUNTRIES = ["France", "Germany", "Saudi Arabia", "Paraguay", "Brazil"];

const ideas = [
  ["1. Cap next-goal and home-win lays at 2.29 (not Away Win Lay)", leaveOut(nextGoalOrHomeLays, (b) => b.layPrice !== null && b.layPrice >= 2.3, 300)],
  ["2. LAY next goal · Japan and Brazil (stays in Sim)", [`  all   ${show(stats(of("LAY next goal · Japan and Brazil")))}`, "  -> stays out of real money unless this turns clearly positive over 300+ bets"]],
  ["3a. Dominant momentum 0-0: before 60', priced under 1.50, 16:00-22:59 UK (Golden slice)", slice(of("Dominant momentum 0-0"), (b) => b.minute !== null && b.minute < 60 && b.odds !== null && b.odds < 1.5 && b.hour >= 16 && b.hour <= 22, 200)],
  ["3b. Dominant momentum 0-0: leave out 61-75', 12:00-14:59 UK, prices 1.50-1.79", leaveOut(of("Dominant momentum 0-0"), (b) => (b.minute !== null && b.minute >= 61 && b.minute <= 75) || (b.hour >= 12 && b.hour < 15) || (b.odds !== null && b.odds >= 1.5 && b.odds < 1.8))],
  ["4. Blistering Momentum: leave out 2+ goals apart and away 0.3+ ahead on xG", leaveOut(of("Blistering Momentum"), (b) => (apart(b) ?? 0) >= 2 || (b.xgLead !== null && b.xgLead <= -0.3))],
  ["5. Time to fight: leave out before 12:00 and 15:00-17:59 UK", leaveOut(of("Time to fight"), (b) => b.hour < 12 || (b.hour >= 15 && b.hour < 18))],
  ["6. Back bets in UK leagues (removed) against everywhere else", leaveOut(backBets, (b) => b.country === "United Kingdom")],
  ["7. Matched odds home: home 0.3+ ahead on xG (Live at 2%)", slice(of("Matched odds home"), (b) => b.xgLead !== null && b.xgLead >= 0.3, 200)],
  ["8. OG 2 SHG at a level score", slice(of("OG 2 SHG"), (b) => b.hg !== null && b.hg === b.ag, 200)],
  ["9. Away Super Fav 2 Goals: 1 goal apart (Golden slice)", slice(of("Away Super Fav 2 Goals"), (b) => apart(b) === 1, 200)],
  ["10. Early Pressure with Low Score: 1 goal apart", slice(of("Early Pressure with Low Score"), (b) => apart(b) === 1, 200)],
  ["11. Back bets in France, Germany, Saudi Arabia, Paraguay, Brazil", slice(backBets, (b) => STRONG_COUNTRIES.includes(b.country), 300)],
];

const all = stats(bets);
const lastDate = bets.reduce((m, b) => (b.date > m ? b.date : m), "");
console.log(`GoalBrew Sim tests: bets from ${SINCE}${lastDate ? ` to ${lastDate}` : " (none yet)"}`);
console.log(`File: ${file}`);
console.log(`Counted: ${all.n} bets (${all.real} real money), ${pct(all.roi)} per £1 overall. Data-based analysis, not advice.\n`);
for (const [title, lines] of ideas) console.log([title, ...lines, ""].join("\n"));
