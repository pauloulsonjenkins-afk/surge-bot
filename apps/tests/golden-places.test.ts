/**
 * Golden by place (owner, 29 Nov 2026: "identify opportunity by leagues AND time within that league"): a slice's rule can
 * hold a country or a league, alone or with a match-minute band or UK time window (segments.ts PLACES, golden.ts).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { EngineDb, leagueIdentity } from "../src/storage/engine-db";
import { parseAlert } from "../src/inplayguru/parse-alert";
import { pickFacts, recordSimBets, saveSendingSettings } from "../src/inplayguru/bet-feed";
import { countryRule, FEATURES, finderFeatures, isRuleItem, leagueRule, ruleLabel, ruleTest, segmentsOf, setCustomSegments } from "../src/server/segments";
import { findGolden, leagueOutRobustness, watchSegment } from "../src/server/golden";

const base = { goalsHome: 1, goalsAway: 0, stats: {}, preMatch1x2: null, live1x2: null, minute: 65 };

test("places read as places, and match on the alert's country and league (case and accents aside)", () => {
  const japan = countryRule("Japan");
  const j1 = leagueRule("Japan", "J-League");
  assert.equal(ruleLabel([japan, "min60to69"]), "Golden: in Japan, 60-69'");
  assert.equal(ruleLabel([j1, "ukMorning"]), "Golden: in J-League (Japan), 06:00-11:59 UK");
  // The facts key a league as leagueIdentity does, from the alert's competition ("Japan J-League") and flag.
  const f = { ...base, country: "japan", leagueKey: leagueIdentity("Japan J-League", "Japan").key };
  assert.equal(ruleTest([japan, "min60to69"])(f), true);
  assert.equal(ruleTest([japan, "min70"])(f), false);
  assert.equal(ruleTest([j1])(f), true);
  assert.equal(ruleTest([leagueRule("Japan", "J2-League")])(f), false);
  assert.equal(ruleTest([countryRule("Brazil")])(f), false);
  assert.equal(ruleTest([leagueRule("Brazil", "Série A")])({ ...base, country: "Brazil", leagueKey: leagueIdentity("Serie A", "Brazil").key }), true, "accents don't matter");
  assert.equal(ruleTest([j1])({ ...base, country: "Japan" }), false, "no league known: not in a league slice");
  assert.ok(isRuleItem("min70") && isRuleItem(japan) && isRuleItem(j1));
  assert.ok(!isRuleItem("country:") && !isRuleItem("nonsense") && !isRuleItem(42));
});

test("the UK time windows for places are tried only with a place, never across a whole strategy", () => {
  const whole = finderFeatures();
  for (const f of ["ukNight", "ukMorning", "ukAfternoon"] as const) {
    assert.ok("placeOnly" in FEATURES[f], f);
    assert.ok(!whole.includes(f), `${f} isn't tried across a whole strategy`);
  }
  assert.ok(whole.includes("uk16to22"), "the evening window still is");
  const at = (ukHour: number) => ({ ...base, country: "Japan", ukHour });
  assert.ok(FEATURES.ukNight.test(at(23)) && FEATURES.ukNight.test(at(5)) && !FEATURES.ukNight.test(at(6)));
  assert.ok(FEATURES.ukMorning.test(at(6)) && FEATURES.ukMorning.test(at(11)) && !FEATURES.ukMorning.test(at(12)));
  assert.ok(FEATURES.ukAfternoon.test(at(12)) && FEATURES.ukAfternoon.test(at(15)) && !FEATURES.ukAfternoon.test(at(16)));
});

test("a country slice must still pay without its best league", () => {
  const pick = (name: string, profit: number) => ({ stake: 1, profit, league: { name } });
  const many = (name: string, n: number, winShare: number) => Array.from({ length: n }, (_, i) => pick(name, i < n * winShare ? 1 : -1));
  const spread = leagueOutRobustness([...many("Ligue 1 (France)", 40, 0.75), ...many("Ligue 2 (France)", 40, 0.7)]);
  assert.equal(spread.ok, true);
  assert.equal(spread.by, "league");
  const oneLeague = leagueOutRobustness([...many("Ligue 1 (France)", 40, 0.8), ...many("Ligue 2 (France)", 40, 0.35)]);
  assert.equal(oneLeague.top?.country, "Ligue 1 (France)");
  assert.equal(oneLeague.ok, false);
});

const alert = (n: number, line: string, result?: "hit" | "miss") =>
  [
    "🔔 Blistering Momentum", "", line, `Home ${n} vs Away ${n}`, "", "Timer: 60'", "Goals: 1 - 0", "Over/Under 1.50 Odds:", "2.00 1.80",
    ...(result ? ["", "⸻⸻ Match Summary ⸻⸻", "Half-Time Score: 0-0", `Full-Time Score: ${result === "hit" ? "9-9" : "1-0"}`, "", result === "hit" ? "✅ Hit" : "❌ Miss"] : []),
  ].join("\n");

/** 240 settled picks: Ligue 1, Ligue 2 and the Bundesliga a third each; `wins` says which win 80% (the rest 35%). */
function history(wins: (place: "ligue1" | "ligue2" | "bundesliga") => boolean): EngineDb {
  setCustomSegments([]);
  const db = new EngineDb(":memory:", () => {});
  saveSendingSettings(db, { enabled: true, stakes: { "blistering momentum": 1 }, dailyCap: 10_000 });
  recordSimBets(db, new Date(Date.now() - 120_000));
  for (let n = 1; n <= 240; n++) {
    const place = (["bundesliga", "ligue1", "ligue2"] as const)[n % 3]!;
    const line = place === "bundesliga" ? "🇩🇪 Germany Bundesliga" : place === "ligue1" ? "🇫🇷 France Ligue 1" : "🇫🇷 France Ligue 2";
    const win = wins(place) ? n % 5 !== 0 : n % 20 < 7;
    const at = new Date(Date.now() - 60_000).toISOString();
    db.upsertLivePick("chat", n, alert(n, line), parseAlert(alert(n, line)), at);
    recordSimBets(db);
    db.upsertLivePick("chat", n, alert(n, line, win ? "hit" : "miss"), parseAlert(alert(n, line, win ? "hit" : "miss")), at);
  }
  return db;
}

test("a live alert and the stored result key its league the same way, so a league slice matches both", () => {
  const db = history(() => true);
  const live = db.getLivePickByMessage("chat", 1)!;
  const stored = db.listResultsForWinLoss("1970-01-01T00:00:00.000Z").find((r) => r.id === live.id)!;
  assert.ok(stored.facts?.leagueKey, "stored facts carry the league");
  assert.equal(pickFacts(live).leagueKey, stored.facts!.leagueKey);
  assert.equal(pickFacts(live).country, "France");
});

test("the finder suggests a country when the edge is spread across its leagues", () => {
  const db = history((p) => p !== "bundesliga");
  const found = findGolden(db);
  const france = found.filter((g) => g.strategyKey === "blistering momentum" && g.rule.includes(countryRule("France")));
  assert.equal(france.length, 1, JSON.stringify(found.map((g) => g.label)));
  assert.equal(france[0]!.leagues?.by, "league", "checked without its best league");
  assert.ok(france[0]!.leagues!.ok);
  setCustomSegments([]);
});

test("one league carrying a country: the country isn't suggested, the league is", () => {
  const db = history((p) => p === "ligue1");
  const found = findGolden(db).filter((g) => g.strategyKey === "blistering momentum");
  assert.ok(!found.some((g) => g.rule.includes(countryRule("France"))), "France only pays in Ligue 1");
  const ligue1 = found.find((g) => g.rule.some((r) => r.startsWith("league:France|Ligue 1")));
  assert.ok(ligue1, JSON.stringify(found.map((g) => g.label)));
  assert.ok(ligue1!.slice.low > 0, "a one-league slice needs its whole likely range above break-even");
  assert.match(ligue1!.label, /in Ligue 1 \(France\)/);
  setCustomSegments([]);
});

test("a place slice can be watched; a rule with two places can't", () => {
  setCustomSegments([]);
  const db = new EngineDb(":memory:", () => {});
  const rule = [leagueRule("Japan", "J-League"), "min60to69" as const];
  watchSegment(db, "time to fight", rule);
  const seg = segmentsOf("time to fight").find((s) => s.custom)!;
  assert.equal(seg.label, "Golden: in J-League (Japan), 60-69'");
  assert.equal(seg.test({ ...base, country: "Japan", leagueKey: leagueIdentity("J-League", "Japan").key }), true);
  assert.throws(() => watchSegment(db, "time to fight", [countryRule("Japan"), leagueRule("Japan", "J-League")]), /isn't a rule/);
  setCustomSegments([]);
});
