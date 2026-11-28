/**
 * The reads made on every alert and every Betfair poll were rewritten to use indexes (28 Nov 2026: they walked the whole
 * pick table, 0.3-1 s each on the live data). These check they still return exactly the same picks.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { EngineDb } from "../src/storage/engine-db";
import { parseAlert } from "../src/inplayguru/parse-alert";

const ALERT = (n: number) => ["🔔 Time to fight", "", "🇫🇷 France Ligue 1", `Team${n} vs Other${n}`, "", "Timer: 60'", "Goals: 0 - 1", "Over/Under 1.50 Odds:", "1.80 2.00"].join("\n");

function db(): EngineDb {
  return new EngineDb(":memory:", () => {});
}
function add(d: EngineDb, n: number, at: string): number {
  d.upsertLivePick("chat", n, ALERT(n), parseAlert(ALERT(n)), at, at);
  return d.getLivePickByMessage("chat", n)!.id;
}

test("sent picks since a time: sent ones by when they were sent, picks only bet by hand by when they arrived, in that order", () => {
  const d = db();
  const old = add(d, 1, "2026-11-28T08:00:00.000Z");
  const sentLate = add(d, 2, "2026-11-28T09:00:00.000Z");
  const byHand = add(d, 3, "2026-11-28T10:00:00.000Z");
  const sentEarly = add(d, 4, "2026-11-28T11:00:00.000Z");
  const neither = add(d, 5, "2026-11-28T12:00:00.000Z");
  const handOld = add(d, 6, "2026-11-28T07:00:00.000Z");
  const raw = (d as unknown as { db: import("better-sqlite3").Database }).db;
  const send = (id: number, at: string) => raw.prepare(`UPDATE live_picks SET sent_at = ?, sent_row = '{"stake":2}' WHERE id = ?`).run(at, id);
  send(old, "2026-11-28T08:00:20.000Z");
  send(sentLate, "2026-11-28T11:30:00.000Z"); // arrived at 09:00 but sent at 11:30: ordered by when it was sent
  send(sentEarly, "2026-11-28T11:00:20.000Z");
  d.setManualBet(byHand, { stake: 2, odds: 1.9 });
  d.setManualBet(handOld, { stake: 2, odds: 1.9 });

  const since = d.listSentPicks("2026-11-28T09:30:00.000Z").map((p) => p.id);
  assert.deepEqual(since, [byHand, sentEarly, sentLate], "10:00 by hand, 11:00:20 sent, 11:30 sent; not 08:00 or the 07:00 hand bet");
  const all = d.listSentPicks().map((p) => p.id);
  assert.deepEqual(all, [handOld, old, byHand, sentEarly, sentLate]);
  assert.ok(!all.includes(neither));
  const one = d.listSentPicks("2026-11-28T09:30:00.000Z").find((p) => p.id === sentLate)!;
  assert.equal(one.sentAt, "2026-11-28T11:30:00.000Z");
  assert.deepEqual(one.sentRow, { stake: 2 });
});

test("Sim candidates: picks in the window not sent, not recorded and not excluded, newest first", () => {
  const d = db();
  const now = Date.now();
  const at = (minsAgo: number) => new Date(now - minsAgo * 60_000).toISOString();
  const tooOld = add(d, 1, at(600));
  const fresh = add(d, 2, at(30));
  const recorded = add(d, 3, at(20));
  const sent = add(d, 4, at(10));
  const excluded = add(d, 5, at(5));
  const newest = add(d, 6, at(1));
  d.setSimRows([{ id: recorded, rowJson: '{"stake":1}' }], at(19));
  d.markSent([{ id: sent, rowJson: '{"stake":2}' }]);
  d.setPickExcluded(excluded, true);
  const ids = d.listSimCandidates(at(120)).map((p) => p.id);
  assert.deepEqual(ids, [newest, fresh]);
  assert.ok(!ids.includes(tooOld));
  assert.equal(d.listSimCandidates(at(120))[0]!.strategy, "Time to fight", "the whole pick, decoded as before");
});
