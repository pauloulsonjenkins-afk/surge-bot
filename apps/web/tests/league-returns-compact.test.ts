/** Leagues → Profit as the engine sends it (format 2), written back out to the shape the page reads (src/lib/league-returns-compact.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { expandLeagueReturns, type CompactLeagueReturnsReport } from "../src/lib/league-returns-compact";
import type { LeagueReturnsReport, LeagueTally } from "../src/server/engine-client";

const ZERO: LeagueTally = { picks: 0, won: 0, lost: 0, counted: 0, staked: 0, profit: 0, sumR: 0, sumR2: 0 };
const blocks = { "time to fight": { "france|ligue 1": { league: "Ligue 1", at: "2026-11-20T10:00:00.000Z" } } };

test("each tally's eight numbers come back by name; a way of counting left out comes back empty", () => {
  const sent: CompactLeagueReturnsReport = {
    since: null,
    milestones: [50, 100, 250, 500],
    blockFrom: 100,
    format: 2,
    blocks,
    leagues: [
      {
        key: "france|ligue 1",
        league: "Ligue 1",
        country: "France",
        modes: { s: [120, 70, 50, 118, 236, 13.1235, 6.561728, 140.987654], a: [121, 70, 51, 118, 236, 13.1235, 6.561728, 140.987654] },
        byStrategy: { "blistering momentum": { l: [3, 2, 1, 3, 6, 1.94, 0.97, 2.8809], a: [3, 2, 1, 3, 6, 1.94, 0.97, 2.8809] } },
      },
    ],
  };
  const page = expandLeagueReturns(sent);
  assert.equal((page as unknown as { format?: number }).format, undefined, "no format marker for the page");
  assert.deepEqual(page.blocks, blocks);
  assert.equal(page.blockFrom, 100);
  const l = page.leagues[0]!;
  assert.deepEqual(l.modes.live, ZERO);
  assert.deepEqual(l.modes.sim, { picks: 120, won: 70, lost: 50, counted: 118, staked: 236, profit: 13.1235, sumR: 6.561728, sumR2: 140.987654 });
  assert.equal(l.modes.all.picks, 121);
  assert.deepEqual(l.byStrategy["blistering momentum"]!.sim, ZERO);
  assert.equal(l.byStrategy["blistering momentum"]!.live.profit, 1.94);
});

test("a reply already in full (an engine from before) is passed on as it is", () => {
  const full: LeagueReturnsReport = {
    since: "2026-11-01T00:00:00.000Z",
    milestones: [50],
    blockFrom: 100,
    blocks: {},
    leagues: [{ key: "k", league: "L", country: null, modes: { live: ZERO, sim: ZERO, all: { ...ZERO, picks: 1, lost: 1 } }, byStrategy: {} }],
  };
  assert.equal(expandLeagueReturns(full), full);
});
