/**
 * Leagues > Profit is sent to the site in a compact form (league-returns.ts compactLeagueReturns, 29 Nov 2026): in full
 * it came to 2.4 MB and held the engine's thread for up to 1.6 s per view. Written back out, it must give the page the
 * figures it had: the same counts, the same money to well under a penny, and the same verdicts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { EngineDb } from "../src/storage/engine-db";
import { parseAlert } from "../src/inplayguru/parse-alert";
import { buildFeed, saveSendingSettings } from "../src/inplayguru/bet-feed";
import { compactLeagueReturns, computeLeagueReturns, expandLeagueReturns, judge, type LeagueReturn, type Tally } from "../src/server/league-returns";
import { clearReportCache } from "../src/server/report-cache";
import { createEngineHttpServer } from "../src/server/http";

const t = (picks: number, won: number, counted: number, staked: number, profit: number, sumR: number, sumR2: number): Tally => ({
  picks,
  won,
  lost: picks - won,
  counted,
  staked,
  profit,
  sumR,
  sumR2,
});
const NONE = t(0, 0, 0, 0, 0, 0, 0);

/** Every figure the same: counts exactly, money and return sums to well under what the page shows. */
function sameFigures(got: Tally, want: Tally, where: string): void {
  for (const k of ["picks", "won", "lost", "counted"] as const) assert.equal(got[k], want[k], `${where} ${k}`);
  for (const k of ["staked", "profit"] as const) assert.ok(Math.abs(got[k] - want[k]) <= 0.00005, `${where} ${k}: ${got[k]} vs ${want[k]}`);
  for (const k of ["sumR", "sumR2"] as const) assert.ok(Math.abs(got[k] - want[k]) <= 0.0000005, `${where} ${k}: ${got[k]} vs ${want[k]}`);
  const [a, b] = [judge(got), judge(want)];
  assert.equal(a.verdict, b.verdict, `${where} verdict`);
  if (b.roi !== null) assert.ok(Math.abs(a.roi! - b.roi) < 1e-6, `${where} return`);
}
function sameLeagues(got: LeagueReturn[], want: LeagueReturn[]): void {
  assert.deepEqual(
    got.map((l) => [l.key, l.league, l.country, Object.keys(l.byStrategy).sort()]),
    want.map((l) => [l.key, l.league, l.country, Object.keys(l.byStrategy).sort()]),
  );
  want.forEach((w, i) => {
    const g = got[i]!;
    for (const m of ["live", "sim", "all"] as const) {
      sameFigures(g.modes[m], w.modes[m], `${w.key} ${m}`);
      for (const s of Object.keys(w.byStrategy)) sameFigures(g.byStrategy[s]![m], w.byStrategy[s]![m], `${w.key}/${s} ${m}`);
    }
  });
}

test("written back out, the compact form gives the same figures and verdicts; empty ways of counting are left out", () => {
  const leagues: LeagueReturn[] = [
    {
      key: "france|ligue 1",
      league: "Ligue 1",
      country: "France",
      modes: { live: NONE, sim: t(120, 70, 118, 236.0000000001, 13.123456789, 6.5617283945, 140.987654321), all: t(121, 70, 118, 236.0000000001, 13.123456789, 6.5617283945, 140.987654321) },
      byStrategy: {
        "blistering momentum": { live: t(3, 2, 3, 6, 1.94, 0.97, 2.8809), sim: NONE, all: t(3, 2, 3, 6, 1.94, 0.97, 2.8809) },
        "time to fight": { live: NONE, sim: t(1, 0, 0, 0, 0, 0, 0), all: t(1, 0, 0, 0, 0, 0, 0) },
      },
    },
  ];
  const compact = compactLeagueReturns(leagues);
  assert.deepEqual(Object.keys(compact[0]!.modes).sort(), ["a", "s"], "no Live picks: Live left out");
  assert.deepEqual(Object.keys(compact[0]!.byStrategy["blistering momentum"]!).sort(), ["a", "l"]);
  assert.deepEqual(compact[0]!.modes.s, [120, 70, 50, 118, 236, 13.1235, 6.561728, 140.987654]);
  const back = expandLeagueReturns(compact);
  sameLeagues(back, leagues);
  assert.deepEqual(back[0]!.modes.live, NONE, "a way of counting left out comes back empty");
});

const S = "Blistering Momentum";
const alert = (n: number, league: string, result?: "hit" | "miss") =>
  [
    `🔔 ${S}`,
    "",
    `🇫🇷 France ${league} (3rd vs 9th)`,
    `Home ${n} vs Away ${n}`,
    "",
    "Timer: 60'",
    "Goals: 0 - 0",
    "Over/Under 0.50 Odds:",
    `${(1.5 + (n % 7) / 10).toFixed(2)} 1.80`,
    ...(result ? ["", "⸻⸻ Match Summary ⸻⸻", "Half-Time Score: 0-0", `Full-Time Score: ${result === "hit" ? "1-0" : "0-0"}`, "", result === "hit" ? "✅ Hit" : "❌ Miss"] : []),
  ].join("\n");

function engine(): EngineDb {
  const db = new EngineDb(":memory:", () => {});
  saveSendingSettings(db, { enabled: true, stakes: { [S.toLowerCase()]: 1.37 }, strategies: { [S.toLowerCase()]: true }, dailyCap: 1000 });
  for (let n = 1; n <= 30; n++) {
    const league = n % 3 === 0 ? "Ligue 2" : "Ligue 1";
    const r = n % 4 === 0 ? "miss" : "hit";
    const posted = new Date(Date.now() - 60_000).toISOString();
    db.upsertLivePick("chat", n, alert(n, league), parseAlert(alert(n, league)), posted);
    if (n % 2 === 0) buildFeed(db, { markSent: true });
    db.upsertLivePick("chat", n, alert(n, league, r), parseAlert(alert(n, league, r)), posted);
  }
  return db;
}

test("on real figures, a round trip gives the page what it had, at a fraction of the size", () => {
  const db = engine();
  const full = computeLeagueReturns(db);
  assert.ok(full.length >= 2, "leagues to compare");
  sameLeagues(expandLeagueReturns(compactLeagueReturns(full)), full);
  assert.ok(JSON.stringify(compactLeagueReturns(full)).length < JSON.stringify(full).length / 2, "under half the size");
  db.close();
});

test("the route: the compact form for a site that asks, the figures in full for one that doesn't", async () => {
  const db = engine();
  const before = process.env.ADMIN_INTERNAL_KEY;
  const key = "test-key-0123456789abcdef0123456789abcdef";
  process.env.ADMIN_INTERNAL_KEY = key;
  const server = createEngineHttpServer({} as never, db, { getStatus: () => ({}) } as never);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  const get = async (path: string) => (await (await fetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: `Bearer ${key}` } })).json()) as Record<string, unknown>;
  try {
    const compact = await get("/internal/leagues/returns?compact=1");
    assert.equal(compact.format, 2);
    assert.ok(Array.isArray(compact.leagues) && "a" in ((compact.leagues as Array<{ modes: object }>)[0]!.modes), "compact tallies");
    assert.ok(compact.blocks && typeof compact.blocks === "object", "blocks read fresh");
    const full = await get("/internal/leagues/returns");
    assert.equal(full.format, undefined, "in full: no format marker");
    assert.ok(full.blocks && typeof full.blocks === "object");
    sameLeagues(full.leagues as LeagueReturn[], computeLeagueReturns(db));
  } finally {
    server.close();
    clearReportCache(db);
    db.close();
    if (before === undefined) delete process.env.ADMIN_INTERNAL_KEY;
    else process.env.ADMIN_INTERNAL_KEY = before;
  }
});
