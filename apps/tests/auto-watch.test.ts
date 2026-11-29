/**
 * Watching without asking (owner, 29 Nov 2026: "auto watch strategies, not ask me to watch them. Keep firing them in
 * loads and loads. Lets maximise our chances"): Golden's strict finds and a wide net (golden.ts STRICT / WIDE,
 * autoWatchGoldenFinds), and the lay ideas (lay-finder.ts autoWatchLayIdeas), all in Sim.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { EngineDb } from "../src/storage/engine-db";
import { parseAlert } from "../src/inplayguru/parse-alert";
import { recordSimBets, saveSendingSettings } from "../src/inplayguru/bet-feed";
import { finderFeatures, FEATURES, segmentsOf, setCustomSegments, type Feature } from "../src/server/segments";
import { autoWatchGoldenFinds, findGolden, loadCustomSegments, QUIET_LIMITS, STRICT, WIDE, type GoldenSuggestion } from "../src/server/golden";
import { autoWatchLayIdeas } from "../src/server/lay-finder";
import { layGroups, unwatchLayGroup } from "../src/inplayguru/lay-groups";

const alert = (n: number, goals: string, result?: "hit" | "miss") =>
  [
    "🔔 Blistering Momentum", "", n % 3 === 0 ? "🇩🇪 Germany Bundesliga" : "🇫🇷 France Ligue 1", `Home ${n} vs Away ${n}`, "", "Timer: 60'", `Goals: ${goals}`,
    `Over/Under ${goals === "0 - 0" ? "0.50" : "1.50"} Odds:`, "2.00 1.80",
    ...(result ? ["", "⸻⸻ Match Summary ⸻⸻", "Half-Time Score: 0-0", `Full-Time Score: ${result === "hit" ? "9-9" : goals.replace(" - ", "-")}`, "", result === "hit" ? "✅ Hit" : "❌ Miss"] : []),
  ].join("\n");

/**
 * 200 settled picks at evens: 0-0 ones win 70% in France and 40% in Germany (+20% overall), the rest win half. The edge is
 * France's alone, so the strict finder's "not one country's doing" check turns it down; the wide net keeps it.
 */
function history(): EngineDb {
  setCustomSegments([]);
  const db = new EngineDb(":memory:", () => {});
  saveSendingSettings(db, { enabled: true, stakes: { "blistering momentum": 1 }, dailyCap: 10_000 });
  recordSimBets(db, new Date(Date.now() - 120_000));
  for (let n = 1; n <= 200; n++) {
    const zero = n % 2 === 0;
    const german = n % 3 === 0;
    const k = Math.floor(n / 6);
    const win = zero ? (german ? k % 10 < 4 : k % 10 < 7) : Math.floor(n / 2) % 2 === 0;
    const goals = zero ? "0 - 0" : "1 - 0";
    const at = new Date(Date.now() - 60_000).toISOString();
    db.upsertLivePick("chat", n, alert(n, goals), parseAlert(alert(n, goals)), at);
    recordSimBets(db);
    db.upsertLivePick("chat", n, alert(n, goals, win ? "hit" : "miss"), parseAlert(alert(n, goals, win ? "hit" : "miss")), at);
  }
  return db;
}

test("the wide net finds an edge the strict finder turns down, and watches it without asking", () => {
  const db = history();
  const zeroOnly = (g: GoldenSuggestion) => g.strategyKey === "blistering momentum" && g.rule.length === 1 && g.rule[0] === "score00";
  assert.ok(!findGolden(db, STRICT).some(zeroOnly), "strict: one country's doing");
  assert.ok(findGolden(db, WIDE).some(zeroOnly), "wide: kept, to be proved from today");
  loadCustomSegments(db);
  const added = autoWatchGoldenFinds(db);
  assert.ok(added.some((c) => c.rule.length === 1 && c.rule[0] === "score00" && c.auto), "watched by itself, marked as the finder's own");
  assert.ok(segmentsOf("blistering momentum").some((s) => s.auto && s.rule?.[0] === "score00"));
  assert.equal(autoWatchGoldenFinds(db).length, 0, "not watched twice");
  setCustomSegments([]);
});

test("the wide net is held to its limits: 60 of the finder's own per strategy", () => {
  setCustomSegments([]);
  const db = new EngineDb(":memory:", () => {});
  loadCustomSegments(db);
  const feats = finderFeatures();
  const rules: Feature[][] = [];
  for (let i = 0; i < feats.length && rules.length < 80; i++)
    for (let j = i + 1; j < feats.length && rules.length < 80; j++) if (FEATURES[feats[i]!].group !== FEATURES[feats[j]!].group) rules.push([feats[i]!, feats[j]!]);
  const find = (rule: Feature[], k: number): GoldenSuggestion => ({ strategyKey: "time to fight", strategy: "Time to fight", rule, label: rule.join("+"), shrunk: 0.1 - k / 10_000, slice: { n: 60, hits: 35, roi: 0.05, low: -0.1 }, rest: { n: 300, roi: -0.02 }, halves: [] });
  const added = autoWatchGoldenFinds(db, new Date(), { strict: [], wide: rules.map(find) });
  assert.equal(added.length, QUIET_LIMITS.perStrategy);
  assert.deepEqual(added[0]!.rule, rules[0], "best first");
  setCustomSegments([]);
});

test("lay ideas are laid by themselves in Sim, once; one stopped by hand stays stopped", () => {
  const db = new EngineDb(":memory:", () => {});
  const now = new Date();
  const idea = { strategyKey: "blistering momentum", strategy: "Blistering Momentum", source: "NEXT_GOAL", rule: ["score00"], label: "0-0", n: 49, backedRoi: -0.2, laidRoi: 0.128, halves: [0.1, 0.15] };
  db.setSetting("lay_ideas_v2", JSON.stringify({ at: now.toISOString(), list: [idea] }));
  const before = layGroups(db).length;
  const laid = autoWatchLayIdeas(db, now);
  assert.equal(laid.length, 1);
  assert.equal(layGroups(db).length, before + 1);
  assert.match(layGroups(db).at(-1)!.why ?? "", /laid by itself: 12\.8% per £1 of liability laid over 49 picks/);
  assert.deepEqual(autoWatchLayIdeas(db, now), [], "already laid");
  unwatchLayGroup(db, laid[0]!);
  db.setSetting("lay_ideas_v2", JSON.stringify({ at: now.toISOString(), list: [idea] }));
  assert.deepEqual(autoWatchLayIdeas(db, now), [], "stopped by hand: not laid again");
});

test("the worker's retirement list is applied by the engine, only to the finder's own slices with no betting of their own", async () => {
  const { retireSlices, watchSegment } = await import("../src/server/golden");
  setCustomSegments([]);
  const db = new EngineDb(":memory:", () => {});
  loadCustomSegments(db);
  const own = watchSegment(db, "time to fight", ["goals4"], new Date(), true);
  const chosen = watchSegment(db, "time to fight", ["homeDown1"], new Date(), false);
  const keys = [`time to fight#${own.id}`, `time to fight#${chosen.id}`];
  // As the hourly run hands it over from the worker.
  const added = autoWatchGoldenFinds(db, new Date(), { strict: [], wide: [], retire: keys });
  assert.deepEqual(added, []);
  const left = loadCustomSegments(db).map((c) => c.id);
  assert.ok(!left.includes(own.id), "the finder's own, going nowhere: retired");
  assert.ok(left.includes(chosen.id), "one chosen by hand is never retired");
  assert.deepEqual(retireSlices(db, keys), [], "nothing left to retire");
  setCustomSegments([]);
});

test("a settled pick is kept with only the stats the slice features read", async () => {
  const { FACT_STATS } = await import("../src/server/segments");
  const db = history();
  const row = db.listResultsForWinLoss("1970-01-01T00:00:00.000Z").find((r) => r.facts)!;
  for (const k of Object.keys(row.facts!.stats)) assert.ok((FACT_STATS as readonly string[]).includes(k), k);
  setCustomSegments([]);
});
