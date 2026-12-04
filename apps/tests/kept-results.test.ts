/**
 * The kept settled picks (engine-db.ts listResultsForWinLoss / readResultsForWinLoss): only picks that changed are read
 * in full (29 Nov 2026: reading every alert's text on each new result held the engine's thread for 2.5 s). A write to a
 * pick's parsed alert bumps its text_version (a trigger), so a changed alert is noticed without comparing its text.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { EngineDb, leagueIdentity } from "../src/storage/engine-db";
import { parseAlert } from "../src/inplayguru/parse-alert";

const alert = (n: number, goals: string, result: "hit" | "miss") =>
  [
    "🔔 Time to fight", "", "🇫🇷 France Ligue 1", `Home ${n} vs Away ${n}`, "", "Timer: 60'", `Goals: ${goals}`, "Over/Under 2.50 Odds:", "2.00 1.80",
    "", "⸻⸻ Match Summary ⸻⸻", "Half-Time Score: 0-0", `Full-Time Score: ${result === "hit" ? "9-9" : goals.replace(" - ", "-")}`, "", result === "hit" ? "✅ Hit" : "❌ Miss",
  ].join("\n");

function db(): EngineDb {
  const d = new EngineDb(":memory:", () => {});
  for (let n = 1; n <= 30; n++) {
    const text = alert(n, "2 - 0", n % 2 ? "hit" : "miss");
    d.upsertLivePick("chat", n, text, parseAlert(text), new Date(Date.now() - (40 - n) * 60_000).toISOString());
  }
  return d;
}
const raw = (d: EngineDb) => (d as unknown as { db: import("better-sqlite3").Database }).db;

test("a write to a pick's alert bumps its text_version", () => {
  const d = db();
  const id = d.getLivePickByMessage("chat", 5)!.id;
  const before = (raw(d).prepare("SELECT text_version AS v FROM live_picks WHERE id = ?").get(id) as { v: number }).v;
  const text = alert(5, "3 - 1", "hit");
  d.upsertLivePick("chat", 5, text, parseAlert(text), new Date().toISOString());
  const after = (raw(d).prepare("SELECT text_version AS v FROM live_picks WHERE id = ?").get(id) as { v: number }).v;
  assert.ok(after > before, `${before} -> ${after}`);
});

test("only changed picks are worked out again, and the figures match a read from scratch", () => {
  const d = db();
  const first = d.readResultsForWinLoss("1970-01-01T00:00:00.000Z");
  assert.equal(first.length, 30);
  const again = d.readResultsForWinLoss("1970-01-01T00:00:00.000Z");
  assert.ok(again.every((r, i) => r === first[i]), "nothing changed: the same kept rows, not worked out again");

  // An old pick's alert changes (the score), a new one settles.
  const text = alert(5, "3 - 1", "hit");
  d.upsertLivePick("chat", 5, text, parseAlert(text), new Date().toISOString());
  const added = alert(31, "2 - 0", "hit");
  d.upsertLivePick("chat", 31, added, parseAlert(added), new Date().toISOString());
  const now = d.readResultsForWinLoss("1970-01-01T00:00:00.000Z");
  assert.equal(now.length, 31);
  const five = now.find((r) => r.id === d.getLivePickByMessage("chat", 5)!.id)!;
  assert.equal(five.facts?.goalsHome, 3, "the changed alert is read again");
  assert.ok(now.filter((r) => first.includes(r)).length >= 28, "the unchanged ones are reused");

  // The same as a fresh read with nothing kept.
  (d as unknown as { winLossRowMemo: Map<number, unknown> }).winLossRowMemo.clear();
  assert.deepEqual(JSON.parse(JSON.stringify(d.readResultsForWinLoss("1970-01-01T00:00:00.000Z"))), JSON.parse(JSON.stringify(now)));
});

// ---- 4 Dec 2026: the kept copy is brought up to date from the change log (settled_changes), not read again in full ----

/** listResultsForWinLoss as a full read from scratch would give it, nothing kept. */
function fromScratch(d: EngineDb, since = "1970-01-01T00:00:00.000Z", opts: { ignoreFreshStart?: boolean; includeHiddenLeagues?: boolean } = {}) {
  const fresh = d as unknown as { settledKept: unknown; winLossRowMemo: Map<number, unknown> };
  const keptBefore = fresh.settledKept;
  const memoBefore = new Map(fresh.winLossRowMemo);
  fresh.settledKept = null;
  fresh.winLossRowMemo.clear();
  const out = JSON.parse(JSON.stringify(d.listResultsForWinLoss(since, opts)));
  fresh.settledKept = keptBefore;
  fresh.winLossRowMemo.clear();
  for (const [k, v] of memoBefore) fresh.winLossRowMemo.set(k, v);
  return out;
}
const same = (d: EngineDb, why: string, since?: string, opts?: { ignoreFreshStart?: boolean; includeHiddenLeagues?: boolean }) =>
  assert.deepEqual(JSON.parse(JSON.stringify(d.listResultsForWinLoss(since ?? "1970-01-01T00:00:00.000Z", opts))), fromScratch(d, since, opts), why);

test("the kept settled picks match a read from scratch after every kind of write", () => {
  const d = db();
  const id = (n: number) => d.getLivePickByMessage("chat", n)!.id;
  same(d, "first read");
  const steps: Array<[string, () => void]> = [
    ["a new pick settles", () => { const t = alert(31, "2 - 0", "hit"); d.upsertLivePick("chat", 31, t, parseAlert(t), new Date().toISOString()); }],
    ["a new pick still waiting (not settled)", () => { const t = alert(32, "0 - 0", "hit").split("⸻")[0]!; d.upsertLivePick("chat", 32, t, parseAlert(t), new Date().toISOString()); }],
    ["an old pick's alert changes", () => { const t = alert(5, "3 - 1", "hit"); d.upsertLivePick("chat", 5, t, parseAlert(t), new Date().toISOString()); }],
    ["a result amended by hand", () => d.setResultOverride(id(6), "hit")],
    ["a pick excluded", () => d.setPickExcluded(id(7), true)],
    ["a pick bet by hand", () => d.setManualBet(id(8), { stake: 3, odds: 2.1 })],
    ["a pick sent", () => d.markSent([{ id: id(9), rowJson: '{"stake":2}' }])],
    ["a Sim bet recorded", () => d.setSimRows([{ id: id(10), rowJson: '{"stake":1,"minPrice":1.5}' }], new Date().toISOString())],
    ["the Betfair price read", () => d.setPickExchangeOdds(id(11), 1.95)],
    ["a Betfair bet saved and linked", () => {
      d.saveBetfairBets([{ betId: "B1", placedAt: new Date(Date.now() - 50 * 60_000).toISOString(), settledAt: null, event: "Home 12 v Away 12", market: null, selection: null, side: "back", provider: null, status: "matched", stake: 2, matched: 2, odds: 2.2, profit: null }], new Date().toISOString());
      d.linkBetfairBets([{ betId: "B1", pickId: id(12) }]);
    }],
    ["the Betfair bet settles", () => d.saveBetfairBets([{ betId: "B1", placedAt: new Date(Date.now() - 50 * 60_000).toISOString(), settledAt: new Date().toISOString(), event: "Home 12 v Away 12", market: null, selection: null, side: "back", provider: null, status: "won", stake: 2, matched: 2, odds: 2.2, profit: 2.4 }], new Date().toISOString())],
    ["the Betfair bet moved to another pick", () => d.linkBetfairBets([{ betId: "B1", pickId: id(13) }])],
    ["a pick removed", () => raw(d).prepare("DELETE FROM live_picks WHERE id = ?").run(id(14))],
    ["a league hidden", () => d.setSetting("league_prefs", JSON.stringify({ leagues: { [leagueIdentity("France Ligue 1", "France").key]: { hidden: true } } }))],
    ["the fresh start", () => d.setFreshStart(new Date(Date.now() - 20 * 60_000).toISOString())],
  ];
  for (const [why, write] of steps) {
    write();
    same(d, why);
    same(d, `${why} (a window)`, new Date(Date.now() - 15 * 60_000).toISOString());
    same(d, `${why} (everything)`, "1970-01-01T00:00:00.000Z", { ignoreFreshStart: true, includeHiddenLeagues: true });
  }
});

test("after a result only the changed picks are read again, not every settled pick", () => {
  const d = db();
  const reads: Array<{ since?: string; ids?: number[] }> = [];
  const spy = d as unknown as { readSettled: (w: { since?: string; ids?: number[] }, o: unknown) => unknown };
  const real = spy.readSettled.bind(d);
  spy.readSettled = (w, o) => {
    reads.push(w);
    return real(w, o);
  };
  assert.equal(d.listResultsForWinLoss("1970-01-01T00:00:00.000Z").length, 30);
  assert.deepEqual(reads, [{ since: "1970-01-01T00:00:00.000Z" }], "the first look reads everything once");
  reads.length = 0;
  d.listResultsForWinLoss("1970-01-01T00:00:00.000Z");
  assert.deepEqual(reads, [], "nothing written: nothing read");
  const five = d.getLivePickByMessage("chat", 5)!.id;
  d.setResultOverride(five, "miss");
  const now = d.listResultsForWinLoss("1970-01-01T00:00:00.000Z");
  assert.deepEqual(reads, [{ ids: [five] }], "one pick changed: that pick read");
  assert.equal(now.find((r) => r.id === five)!.result, "miss");
});

test("a result written through another connection (the engine, seen from the report worker) shows at once", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const file = join(mkdtempSync(join(tmpdir(), "kept-")), "engine.db");
  const engine = new EngineDb(file, () => {});
  const text = alert(1, "2 - 0", "hit");
  engine.upsertLivePick("chat", 1, text, parseAlert(text), new Date().toISOString());
  const worker = new EngineDb(file, () => {});
  assert.equal(worker.listResultsForWinLoss("1970-01-01T00:00:00.000Z")[0]!.result, "hit");
  engine.setResultOverride(engine.getLivePickByMessage("chat", 1)!.id, "miss");
  assert.equal(worker.listResultsForWinLoss("1970-01-01T00:00:00.000Z")[0]!.result, "miss", "no wait for a minute to pass or resultsVersion to move");
});
