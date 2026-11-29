/**
 * The kept settled picks (engine-db.ts listResultsForWinLoss / readResultsForWinLoss): only picks that changed are read
 * in full (29 Nov 2026: reading every alert's text on each new result held the engine's thread for 2.5 s). A write to a
 * pick's parsed alert bumps its text_version (a trigger), so a changed alert is noticed without comparing its text.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { EngineDb } from "../src/storage/engine-db";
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
