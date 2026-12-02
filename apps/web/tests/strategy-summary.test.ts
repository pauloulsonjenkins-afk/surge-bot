/** The trimmed data the pages load (src/lib/strategy-summary.ts, toResultsPick) keeps every figure each page uses. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { goldenPage, goldenStatus, liveSlices, strategyToday, summariseStrategy } from "../src/lib/strategy-summary";
import { toResultsPick, type AdminStrategy, type GoldenSlice, type LivePick, type StrategyReturn } from "../src/server/engine-client";

const ret = (counted: number, profit: number, staked: number) => ({ counted, profit, staked, roi: profit / staked, verdict: "too early", hits: 1 }) as unknown as StrategyReturn;

test("a strategy keeps its mode, status and real / trial / combined money, and nothing heavy", () => {
  const full = {
    label: "OG 2 SHG",
    market: "OVER_0_5",
    mode: "live",
    mergedInto: null,
    sendingOn: true,
    lastAlertAt: "2026-11-28T10:00:00Z",
    returns: { live: ret(20, -12.69, 30), sim: ret(50, 59.18, 70), all: ret(70, 46.49, 100), segments: [{ id: "x" }] },
    form: { recent: {} },
    spark: [1, 2, 3],
  } as unknown as AdminStrategy;
  const s = summariseStrategy(full);
  assert.deepEqual(s.returns, { live: { counted: 20, profit: -12.69, staked: 30 }, sim: { counted: 50, profit: 59.18, staked: 70 }, all: { counted: 70, profit: 46.49, staked: 100 } });
  assert.equal(s.mode, "live");
  assert.equal(s.sendingOn, true);
  assert.equal("form" in s || "spark" in s, false);
});

test("only Golden slices betting real money are kept, on their own real bets when they have them", () => {
  const slice = (id: string, live: boolean, ownLive: GoldenSlice["ownLive"]) =>
    ({ id, label: `Golden: ${id}`, strategy: "Second Pour", strategyKey: "second pour", bet: { live, stakePct: null, stake: 1 }, ownLive, slice: { live: ret(9, 4, 9), sim: ret(1, 1, 1), all: ret(10, 5, 10) } }) as unknown as GoldenSlice;
  const kept = liveSlices([slice("a", true, { n: 3, won: 2, staked: 3, profit: 1.5, roi: 0.5 }), slice("b", false, null), slice("c", true, null)]);
  assert.deepEqual(kept.map((s) => s.id), ["a", "c"]);
  assert.deepEqual(kept[0]!.own, { counted: 3, profit: 1.5, staked: 3 });
  assert.deepEqual(kept[1]!.own, { counted: 9, profit: 4, staked: 9 }, "no own bets yet: the slice's Live record");
});

test("Home's by-strategy-today keeps the day's figures and the longer Sim record, and nothing heavy", () => {
  const day = { settled: 6, counted: 5, hits: 3, pricedHits: 3, staked: 10, profit: 4.2, roi: 0.42, verdict: "too early", worstDay: null };
  const full = {
    label: "OG 2 SHG",
    sendingOn: false,
    today: { live: { ...day, profit: 0 }, sim: day },
    returns: { live: ret(20, -12.69, 30), sim: ret(60, 9, 70), all: ret(80, -3.69, 100) },
    form: { recent: {} },
  } as unknown as AdminStrategy;
  const t = strategyToday(full);
  assert.deepEqual(t.today?.sim, { settled: 6, counted: 5, hits: 3, pricedHits: 3, staked: 10, profit: 4.2, roi: 0.42 });
  assert.deepEqual(t.sim, { counted: 60, roi: 9 / 70 });
  assert.equal(t.sendingOn, false);
  assert.equal("form" in t || "returns" in t, false);
  assert.equal(strategyToday({ ...full, today: null, returns: null } as unknown as AdminStrategy).today, null, "no day yet: null, as before");
});

test("Golden's status view keeps each slice's stage and pick count, and the stage thresholds", () => {
  const slice = { id: "a", strategyKey: "second pour", status: "candidate", slice: { live: ret(9, 4, 9), sim: ret(1, 1, 1), all: ret(57, 5, 10) }, rest: {}, label: "x" } as unknown as GoldenSlice;
  const s = goldenStatus({ slices: [slice], candidateFrom: 50, trialFrom: 150 });
  assert.deepEqual(s, { slices: [{ strategyKey: "second pour", id: "a", status: "candidate", counted: 57 }], candidateFrom: 50, trialFrom: 150, safety: undefined });
});

test("a Results pick keeps what the page shows and leaves out the match stats", () => {
  const p = {
    id: 7,
    firstSeenAt: "2026-12-01T12:00:00Z",
    strategy: "OG 2 SHG",
    market: "OVER_0_5",
    selection: "Over",
    competition: "Serie A",
    home: "A",
    away: "B",
    goalsHome: 1,
    goalsAway: 0,
    ftScore: "2-0",
    result: "hit",
    resultOverridden: false,
    originalResult: "hit",
    excluded: false,
    similar: { n: 40 },
    flags: [],
    detail: { stats: { shots: [3, 1] }, positions: null, lastGoal: null, matched: null, strikeRate: null, result: "hit", alertResult: "miss", resultSource: "score" },
  } as unknown as LivePick;
  const r = toResultsPick(p);
  assert.deepEqual(r.detail, { result: "hit", alertResult: "miss", resultSource: "score" });
  assert.equal(r.originalResult, "hit");
  assert.equal(r.goalsHome, 1);
  assert.equal("similar" in r || "flags" in r, false);
});

test("the Golden page's data keeps its settings and each slice's shown figures, and lists quiet slices briefly", () => {
  const full = (counted: number) => ({ ...ret(counted, 5, 10), units: 1.5, settled: counted + 2, worstDay: { day: "2026-11-01", profit: -3 }, roiRange: { low: -1, high: 1 } }) as unknown as StrategyReturn;
  const side = (n: number) => ({ live: full(n), sim: full(n), all: full(n) });
  const slice = (id: string, quiet: boolean) =>
    ({ id, label: `Golden: ${id}`, strategy: "Second Pour", strategyKey: "second pour", status: "quiet", quiet, shelved: null, bet: null, slice: side(12), rest: side(40), recent: { n: 30, won: 15, roi: 0.1 } }) as unknown as GoldenSlice;
  const page = goldenPage({ slices: [slice("a", false), slice("q", true)], suggestions: { at: "2026-12-01T10:00:00Z", list: [] }, candidateFrom: 50, notifyQuiet: true, safety: { minBets: 30, worstRoi: -0.05 } });
  assert.equal(page.slices.length, 1, "quiet slices are not in the main list");
  assert.deepEqual(page.slices[0]!.slice.all, { settled: 14, hits: 1, counted: 12, units: 1.5, roi: 0.5 });
  assert.equal("worstDay" in page.slices[0]!.rest.live || "roiRange" in page.slices[0]!.rest.live, false);
  assert.deepEqual(page.slices[0]!.recent, { n: 30, won: 15, roi: 0.1 }, "the slice's own fields are kept");
  assert.deepEqual(page.quiet, [{ strategyKey: "second pour", strategy: "Second Pour", id: "q", label: "Golden: q", counted: 12 }]);
  assert.equal(page.notifyQuiet, true);
  assert.deepEqual(page.safety, { minBets: 30, worstRoi: -0.05 });
  assert.equal(goldenStatus({ slices: [], safety: { minBets: 30, worstRoi: -0.05 } }).safety?.minBets, 30, "the status view carries the safety limits for the betting switch");
});
