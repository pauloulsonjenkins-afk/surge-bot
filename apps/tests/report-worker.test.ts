/** The report worker: the same reports, worked out on a second thread from its own connection to the database file. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EngineDb } from "../src/storage/engine-db";
import { parseAlert } from "../src/inplayguru/parse-alert";
import { recordSimBets, saveSendingSettings } from "../src/inplayguru/bet-feed";
import { setCustomSegments } from "../src/server/segments";
import { runReport, isReportName } from "../src/server/reports";
import { IDLE_MS, reportWorkerReady, reportWorkerStatus, sleepIfIdle, startReportWorker, stopReportWorker, workerReport } from "../src/server/report-client";
import { cachedReportVia, clearReportCache, freshReportVia, TODAY_TTL_MS } from "../src/server/report-cache";
import { refreshLeagueFormOffThread, storedBacktest, workOutLeagueForm } from "../src/server/league-form";
import { getStoredLeagueForm } from "../src/inplayguru/league-form";

const dir = mkdtempSync(join(tmpdir(), "goalbrew-worker-"));
const dbPath = join(dir, "engine.db");

const alert = (n: number, goals: string, result: "hit" | "miss") =>
  [
    "🔔 Blistering Momentum", "", "🇫🇷 France Ligue 1 (3rd vs 9th)", `Home ${n} vs Away ${n}`, "", "Timer: 60'", `Goals: ${goals}`,
    `Over/Under ${goals === "0 - 0" ? "0.50" : "1.50"} Odds:`, "2.00 1.80", "", "⸻⸻ Match Summary ⸻⸻", "Half-Time Score: 0-0", `Full-Time Score: ${result === "hit" ? "9-9" : goals.replace(" - ", "-")}`, "", result === "hit" ? "✅ Hit" : "❌ Miss",
  ].join("\n");

function settle(db: EngineDb, from: number, to: number): void {
  for (let n = from; n <= to; n++) {
    const goals = n % 2 === 0 ? "0 - 0" : "1 - 0";
    const win = n % 3 !== 0;
    const at = new Date(Date.now() - 60_000).toISOString();
    const open = alert(n, goals, win ? "hit" : "miss").split("\n\n⸻")[0]!;
    db.upsertLivePick("chat", n, open, parseAlert(open), at);
    recordSimBets(db);
    db.upsertLivePick("chat", n, alert(n, goals, win ? "hit" : "miss"), parseAlert(alert(n, goals, win ? "hit" : "miss")), at);
  }
}

/** A report without the parts that differ from one run to the next (how long it took, and when). */
const steady = (body: Record<string, unknown>) => {
  const { timings: _t, at: _a, ...rest } = body;
  return JSON.parse(JSON.stringify(rest)) as Record<string, unknown>;
};

setCustomSegments([]);
const db = new EngineDb(dbPath, () => {});
saveSendingSettings(db, { enabled: true, stakes: { "blistering momentum": 1 }, dailyCap: 1000 });
recordSimBets(db, new Date(Date.now() - 120_000));
settle(db, 1, 40);

after(async () => {
  await stopReportWorker();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test("only the listed reports can be asked for", () => {
  assert.ok(isReportName("strategies") && isReportName("winloss") && isReportName("today") && isReportName("golden") && isReportName("strategy-weeks"));
  assert.ok(!isReportName("constructor") && !isReportName("toString") && !isReportName(""));
});

test("it is off unless asked for, and then reports are worked out on the calling thread as before", async () => {
  assert.equal(startReportWorker(dbPath), false, "REPORT_WORKER is not set");
  assert.equal(reportWorkerReady(), false);
  await assert.rejects(workerReport("strategies", [null], db.resultsVersion()), /not running/);
  const body = await cachedReportVia(db, "strategies:null", "strategies", [null]);
  assert.deepEqual(steady(body).strategies, steady(runReport(db, "strategies", [null])).strategies);
  clearReportCache(db);
});

test("the worker gives the same reports as the engine's own thread", async () => {
  assert.equal(startReportWorker(dbPath, true), true);
  for (const [name, args] of [["strategies", [null]], ["winloss", ["all"]], ["strategy-weeks", []]] as const) {
    const fromWorker = await workerReport(name, [...args], db.resultsVersion());
    assert.deepEqual(steady(fromWorker), steady(runReport(db, name, [...args])), name);
  }
  const s = reportWorkerStatus();
  assert.equal(s.on, true);
  assert.equal(s.done, 3);
  assert.equal(s.failed, 0);
});

test("results settled after the worker started show in its next report", async () => {
  const before = (await workerReport("strategies", [null], db.resultsVersion())).strategies as Array<{ settled?: number; hits?: number; misses?: number }>;
  settle(db, 41, 60);
  const fresh = await workerReport("strategies", [null], db.resultsVersion());
  assert.deepEqual(steady(fresh), steady(runReport(db, "strategies", [null])));
  assert.notDeepEqual(fresh.strategies, before);
});

test("the hourly league form is worked out on the worker, the same as on the engine's thread, and stored by the engine", async () => {
  const now = new Date("2026-11-28T12:00:00.000Z");
  const done = reportWorkerStatus().done;
  const form = await refreshLeagueFormOffThread(db, now);
  assert.equal(reportWorkerStatus().done, done + 1, "worked out on the worker");
  const here = JSON.parse(JSON.stringify(workOutLeagueForm(db, now)));
  assert.ok(Object.keys(here.form.strategies).length > 0, "there is a form to compare");
  assert.deepEqual(form, here.form);
  assert.deepEqual(getStoredLeagueForm(db), here.form, "stored by the engine");
  assert.deepEqual(storedBacktest(db), { at: now.toISOString(), strategies: here.backtest });
});

test("the Sending page's figures are the same from the worker as from the engine's thread", async () => {
  for (const args of [
    [false, false],
    [true, false],
  ] as const) {
    const fromWorker = await workerReport("sending", [...args], db.resultsVersion());
    assert.ok(Array.isArray(fromWorker.strategies) && (fromWorker.strategies as unknown[]).length > 0, "strategies listed");
    assert.deepEqual(steady(fromWorker), steady(runReport(db, "sending", [...args])), JSON.stringify(args));
  }
  // After a change: worked out afresh, on the worker.
  const done = reportWorkerStatus().done;
  assert.deepEqual(steady(await freshReportVia(db, "sending", [false, false])), steady(runReport(db, "sending", [false, false])));
  assert.equal(reportWorkerStatus().done, done + 1);
});

test("Leagues > Profit is the same from the worker as from the engine's thread", async () => {
  for (const since of [null, "2026-11-01T00:00:00.000Z"]) {
    const fromWorker = await workerReport("league-returns", [since], db.resultsVersion());
    assert.ok(Array.isArray(fromWorker.leagues) && (fromWorker.leagues as unknown[]).length > 0, "leagues listed");
    assert.deepEqual(steady(fromWorker), steady(runReport(db, "league-returns", [since])), String(since));
  }
});

test("hit-rate stats, the LAY page and \"by method\" are the same on the worker as on the engine's thread", async () => {
  for (const [name, args] of [["hit-rate", [null, null, "all", null]], ["hit-rate", [30, "blistering momentum", "sim", null]], ["lay", []], ["by-method", []]] as const) {
    const fromWorker = await workerReport(name, [...args], db.resultsVersion());
    assert.deepEqual(steady(fromWorker), steady(runReport(db, name, [...args])), name);
  }
});

test("the hourly finders' searches are the same on the worker as on the engine's thread", async () => {
  const lay = await workerReport("lay-find", [], db.resultsVersion());
  assert.deepEqual(steady(lay), steady(runReport(db, "lay-find", [])));
  const golden = await workerReport("golden-find", [], db.resultsVersion());
  assert.deepEqual(steady(golden), steady(runReport(db, "golden-find", [])));
  assert.ok(Array.isArray(golden.strict) && Array.isArray(golden.wide));
});

test("a report that fails on the worker is not worked out on the engine's thread: the last copy is shown, or the page is asked to try again", async () => {
  clearReportCache(db);
  // Nothing kept: an error that says to try again, not the report's own error from being run here.
  await assert.rejects(cachedReportVia(db, "lf-test", "league-form", ["not a date"], Date.now(), TODAY_TTL_MS), /taking too long to work out\. Try again/);
  // Kept, then out of date (a result came in): the worker fails, so the kept copy is shown as it was.
  const good = await cachedReportVia(db, "lf-test", "league-form", ["2026-11-28T12:00:00.000Z"], Date.now(), TODAY_TTL_MS);
  settle(db, 61, 62);
  const shown = await cachedReportVia(db, "lf-test", "league-form", ["not a date"], Date.now(), TODAY_TTL_MS);
  assert.deepEqual(shown, good);
  clearReportCache(db);
});

test("a report the worker can't do is refused, and the page still gets its report from the engine's thread", async () => {
  await assert.rejects(workerReport("nope" as never, [], db.resultsVersion()), /No report called/);
  clearReportCache(db);
  const body = await cachedReportVia(db, "winloss:all", "winloss", ["all"]);
  assert.deepEqual(steady(body), steady(runReport(db, "winloss", ["all"])));
});

test("unused for a while the worker sleeps, giving its memory back; the next request wakes it, with the same figures", async () => {
  assert.equal(sleepIfIdle(Date.now()), false, "just used: stays awake");
  assert.equal(sleepIfIdle(Date.now() + IDLE_MS + 1_000), true);
  assert.equal(reportWorkerStatus().asleep, true);
  assert.equal(reportWorkerReady(), true, "asleep still counts as ready: asking wakes it");
  const woken = await workerReport("strategies", [null], db.resultsVersion());
  assert.equal(reportWorkerStatus().asleep, false);
  assert.deepEqual(steady(woken), steady(runReport(db, "strategies", [null])));
});

test("stopped: reports carry on from the engine's own thread", async () => {
  await stopReportWorker();
  assert.equal(reportWorkerReady(), false);
  const now = new Date("2026-11-28T13:00:00.000Z");
  const form = await refreshLeagueFormOffThread(db, now);
  assert.equal(form?.at, now.toISOString(), "the league form too");
  assert.deepEqual(getStoredLeagueForm(db), form);
  clearReportCache(db);
  const body = await cachedReportVia(db, "strategies:null", "strategies", [null]);
  assert.deepEqual(steady(body).strategies, steady(runReport(db, "strategies", [null])).strategies);
});
