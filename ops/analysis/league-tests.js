#!/usr/bin/env node
/**
 * Scores the two league ideas of the 30 Nov 2026 strategy review on NEW bets only, from the agents' read-only league
 * view, so the Strategy Auditor can run them each week without the admin's "Download every pick" export:
 *   idea 6   back bets in UK leagues: a leave-out (the bets it would remove, against everywhere else)
 *   idea 11  back bets in France, Germany, Saudi Arabia, Paraguay and Brazil: a slice (against the rest)
 * Data-based analysis, not advice: it never changes anything, it only reads a saved JSON file.
 *
 *   GET https://seashell-app-z8xl5.ondigitalocean.app/api/agent/league-returns?since=2026-12-01   (save the reply)
 *   node ops/analysis/league-tests.js <saved reply.json>
 *
 * Counted as ops/analysis/sim-tests.js counts ideas 6 and 11: every settled bet with a stake and a profit, Sim or real
 * money, of a back strategy (no lays; no Telegram, TipMan or Best Value Cuppa). Return per £1 = the average of
 * profit / stake, so every bet counts as £1; likely range = ±1.96 standard errors. The league view prices bets as
 * Profit and Strategies do, so a figure can differ a little from the pick export's.
 * The reply must count from 1 Dec 2026 or later: bets before it were used to find the ideas, so they can't test them.
 * The England-only and Brazil-only lines (owner, 13 Dec 2026) are for information; the verdicts are ideas 6 and 11's.
 *
 * Stop / go rules (from the plan, as in sim-tests.js):
 *   slice:     check at 300 new bets. GO to a small Live trial only if it is ahead, the bottom of its likely range is
 *              above -5%, and it beats the rest. STOP if it is no better than the rest.
 *   leave-out: check at 150 removed bets. KEEP THE CUT if the removed bets lose 5p+ per £1 and do worse than the kept
 *              ones. DROP THE CUT if they do about as well as the kept ones (within 2 points).
 */
"use strict";
const fs = require("fs");

const FROM = "2026-12-01";
const file = process.argv[2];
if (!file) {
  console.error(`Usage: node ops/analysis/league-tests.js <reply from /api/agent/league-returns?since=${FROM}>`);
  process.exit(1);
}
const report = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
if (!Array.isArray(report.leagues)) {
  console.error("This file has no leagues: is it the reply from /api/agent/league-returns?");
  process.exit(1);
}
if (!report.since || report.since.slice(0, 10) < FROM) {
  console.error(`These tests count bets from ${FROM} only, and this file counts from ${report.since ?? "the start"}. Ask for ?since=${FROM}.`);
  process.exit(1);
}

/** Lay strategies ("LAY next goal · …", "LAY home win · …", "Away Win Lay") and the third-party tips aren't back bets. */
const LAY = /^lay |\blay$/;
const THIRD_PARTY = /^(telegram|tipman|best value cuppa)/;
const isBack = (strategyKey) => !LAY.test(strategyKey) && !THIRD_PARTY.test(strategyKey);

/** Back bets (Live and Sim) in the leagues that pass `test`. */
function tally(test) {
  const t = { n: 0, real: 0, sumR: 0, sumR2: 0 };
  for (const league of report.leagues) {
    if (!test(league)) continue;
    for (const [key, m] of Object.entries(league.byStrategy ?? {})) {
      if (!isBack(key) || !m.all) continue;
      t.n += m.all.counted;
      t.sumR += m.all.sumR;
      t.sumR2 += m.all.sumR2;
      t.real += m.live ? m.live.counted : 0;
    }
  }
  if (!t.n) return { n: 0, roi: null, moe: null, real: 0 };
  const mean = t.sumR / t.n;
  const sd = Math.sqrt(Math.max(0, t.sumR2 / t.n - mean * mean));
  return { n: t.n, roi: mean, moe: (1.96 * sd) / Math.sqrt(t.n), real: t.real };
}

const pct = (v, d = 1) => (v === null ? "–" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(d)}%`);
const show = (s) => (s.n ? `${String(s.n).padStart(5)} bets  ${pct(s.roi).padStart(7)}  range ${pct(s.roi - s.moe, 0)} to ${pct(s.roi + s.moe, 0)}` : "    0 bets");

/** A slice against the rest (sim-tests.js slice()). */
function slice(test, checkAt) {
  const inside = tally(test);
  const rest = tally((l) => !test(l));
  let verdict;
  if (inside.n < checkAt) verdict = `keep watching (${inside.n} of ${checkAt})`;
  else if (inside.roi > 0 && inside.roi - inside.moe > -0.05 && (rest.n === 0 || inside.roi > rest.roi)) verdict = "GO: a small Live trial is supported (your call)";
  else if (rest.n > 0 && inside.roi <= rest.roi) verdict = "STOP: no better than the rest";
  else verdict = "not proven either way: keep watching";
  return [`  slice ${show(inside)}`, `  rest  ${show(rest)}`, `  -> ${verdict}`];
}

/** A leave-out: the bets a cut would remove against the ones it keeps (sim-tests.js leaveOut()). */
function leaveOut(removed, checkAt) {
  const cut = tally(removed);
  const kept = tally((l) => !removed(l));
  let verdict;
  if (cut.n < checkAt) verdict = `keep watching (${cut.n} of ${checkAt} removed bets)`;
  else if (cut.roi <= -0.05 && (kept.n === 0 || cut.roi < kept.roi)) verdict = "KEEP THE CUT: the removed bets keep losing";
  else if (kept.n > 0 && cut.roi >= kept.roi - 0.02) verdict = "DROP THE CUT: the removed bets do as well as the rest";
  else verdict = "not proven either way: keep watching";
  return [`  removed ${show(cut)}`, `  kept    ${show(kept)}`, `  -> ${verdict}`];
}

/** For information only: one group against everywhere else, with no verdict. */
function info(label, test) {
  const inside = tally(test);
  const rest = tally((l) => !test(l));
  return `  ${label}: ${show(inside).trim()} | everywhere else ${show(rest).trim()}`;
}

const STRONG_COUNTRIES = ["France", "Germany", "Saudi Arabia", "Paraguay", "Brazil"];
const uk = (l) => l.country === "United Kingdom";
const england = (l) => uk(l) && /^england\b/i.test(l.league ?? "");
const brazil = (l) => l.country === "Brazil";

const all = tally(() => true);
console.log(`GoalBrew league tests: back bets from ${report.since.slice(0, 10)} (Leagues → Profit, as the agents read it)`);
console.log(`File: ${file}`);
console.log(`Counted: ${all.n} back bets (${all.real} real money), ${pct(all.roi)} per £1 overall. Data-based analysis, not advice.\n`);
for (const [title, lines] of [
  ["6. Back bets in UK leagues (removed) against everywhere else", [...leaveOut(uk, 150), info("England only (information)", england)]],
  ["11. Back bets in France, Germany, Saudi Arabia, Paraguay, Brazil", [...slice((l) => STRONG_COUNTRIES.includes(l.country), 300), info("Brazil only (information)", brazil)]],
]) {
  console.log([title, ...lines, ""].join("\n"));
}
