/**
 * Horse log → Download buttons (21 Dec 2026): the bets and tips CSV files.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { betsCsv, tipsCsv, toCsv } from "@/lib/horse-csv";
import type { HorseBet, HorseTipLogEntry, HorseTipResult } from "@/server/engine-client";

const bet = (rank: 1 | 2 | 3 | 4, over: Partial<HorseBet> = {}): HorseBet => ({
  id: rank, day: "2026-12-01", rank, horse: `Horse ${rank}`, course: "Ascot", stake: 5, betType: "win", ewFraction: null, ewPlaces: null, odds: 3.5, oddsText: "5/2", result: "lost", ...over,
});
const lines = (csv: string) => csv.replace(/^\uFEFF/, "").trimEnd().split("\r\n");

test("cells with commas or quotes are quoted, and formula-looking text stays text", () => {
  const out = lines(toCsv(["a", "b", "c"], [["Smith, J", 'Say "hi"', "=HYPERLINK(1)"], [-2.5, null, "-x"]]));
  assert.equal(out[1], '"Smith, J","Say ""hi""",\'=HYPERLINK(1)');
  assert.equal(out[2], "-2.5,,'-x", "a negative number stays a number");
});

test("bets: money per bet, oldest first, and a row for the day's Yankee", () => {
  const bets = [
    bet(2, { day: "2026-12-02", result: "won" }),
    bet(1, { betType: "ew", ewFraction: 4, ewPlaces: 3, odds: 5, oddsText: "4/1", result: "placed" }),
    bet(2), bet(3), bet(4),
  ];
  const out = lines(betsCsv(bets, [{ day: "2026-12-01", yankeeStake: 1 }]));
  assert.match(out[0]!, /^Date,Choice,Horse/);
  assert.equal(out[1], "2026-12-01,NAP,Horse 1,Ascot,Each-way,5,4/1,5,1/4,3,Placed,10,10,0", "each-way placed: place part at 1/4 odds");
  assert.equal(out[5], "2026-12-02,Next best,Horse 2,Ascot,Win,5,5/2,3.5,,,Won,5,17.5,12.5");
  assert.match(out[6]!, /^2026-12-01,EW Yankee,/);
  assert.equal(out.length, 7);
});

test("tips: Betfair result, points and the bet taken on the horse", () => {
  const tips: HorseTipLogEntry[] = [
    { day: "2026-12-01", rank: 1, horse: "Horse 1", course: "Ascot", raceTime: "14:05", oddsText: "4/1", betType: "win", ewPlaces: null, importedAt: "2026-12-01T11:00:00Z" },
    { day: "2026-12-01", rank: 3, horse: "Nobody", course: null, raceTime: null, oddsText: null, betType: "ew", ewPlaces: 4, importedAt: "2026-12-01T11:00:00Z" },
  ];
  const results: HorseTipResult[] = [{ day: "2026-12-01", rank: 1, result: "won", bsp: 5.2, placed: true, placeBsp: 1.9, points: { staked: 1, profit: 4.12 } }];
  const out = lines(tipsCsv(tips, results, [bet(1, { horse: "horse 1", result: "won" })]));
  assert.equal(out[1], "2026-12-01,NAP,Horse 1,Ascot,14:05,4/1,Win,,Won,Yes,5.2,1.9,1,4.12,£5 win at 5/2,Won");
  assert.equal(out[2], "2026-12-01,3rd choice,Nobody,,,,Each-way,4,No result yet,,,,,,Not bet,");
});
