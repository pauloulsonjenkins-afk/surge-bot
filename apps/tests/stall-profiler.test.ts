/** Naming what holds the engine's thread (src/server/stall-profiler.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { findStalls, recentStalls, startStallProfiler, type Profile } from "../src/server/stall-profiler";

const SRC = "file:///workspace/apps/dist/src";

/** A profile: the job (a Betfair poll) calls into the database for 1.5 s; later a short 0.2 s blip; idle around both. */
function profile(): Profile {
  const nodes = [
    { id: 1, callFrame: { functionName: "(root)", url: "", lineNumber: -1 }, children: [2, 3, 6] },
    { id: 2, callFrame: { functionName: "(idle)", url: "", lineNumber: -1 } },
    { id: 3, callFrame: { functionName: "tick", url: `${SRC}/betfair/exchange.js`, lineNumber: 890 }, children: [4] },
    { id: 4, callFrame: { functionName: "readResultsForWinLoss", url: `${SRC}/storage/engine-db.js`, lineNumber: 2200 }, children: [5] },
    { id: 5, callFrame: { functionName: "all", url: "", lineNumber: -1 } },
    { id: 6, callFrame: { functionName: "(garbage collector)", url: "", lineNumber: -1 } },
  ];
  const samples: number[] = [];
  const add = (id: number, n: number) => {
    for (let i = 0; i < n; i++) samples.push(id);
  };
  add(2, 5);
  add(5, 140); // 1.4 s in the database call, under tick
  add(6, 10); // 0.1 s of garbage collection, still no break
  add(2, 3);
  add(3, 20); // a 0.2 s blip: not a stall
  add(2, 2);
  const timeDeltas = samples.map(() => 10_000);
  const startTime = 1_000_000;
  return { nodes, samples, timeDeltas, startTime, endTime: startTime + samples.length * 10_000 };
}

test("a busy stretch of a second or more is named by its job and where the time went; a short one is not kept", () => {
  const wallEnd = Date.parse("2026-11-28T18:30:00.000Z");
  const found = findStalls(profile(), wallEnd);
  assert.equal(found.length, 1);
  const s = found[0]!;
  assert.equal(s.ms, 1500);
  assert.deepEqual(s.jobs[0], { fn: "tick betfair/exchange.js:891", ms: 1400 });
  assert.deepEqual(s.hotspots[0], { fn: "readResultsForWinLoss storage/engine-db.js:2201", ms: 1400 });
  assert.deepEqual(s.hotspots[1], { fn: "(garbage collector)", ms: 100 });
  // It ended 25 samples (0.25 s) before the profile did.
  assert.equal(s.at, "2026-11-28T18:29:59.750Z");
});

test("time with no engine function is named by its package, else by the part of Node it was in", () => {
  const nodes = [
    { id: 1, callFrame: { functionName: "(root)", url: "", lineNumber: -1 }, children: [2, 3, 6] },
    { id: 2, callFrame: { functionName: "(idle)", url: "", lineNumber: -1 } },
    { id: 3, callFrame: { functionName: "processImmediate", url: "node:internal/timers", lineNumber: 400 }, children: [4, 7] },
    { id: 4, callFrame: { functionName: "step", url: "file:///workspace/node_modules/better-sqlite3/lib/methods/backup.js", lineNumber: 40 }, children: [5] },
    { id: 5, callFrame: { functionName: "transfer", url: "", lineNumber: -1 } },
    { id: 6, callFrame: { functionName: "(program)", url: "", lineNumber: -1 } },
    { id: 7, callFrame: { functionName: "emit", url: "node:events", lineNumber: 10 } },
  ];
  const samples = [2, ...Array<number>(80).fill(5), ...Array<number>(15).fill(7), ...Array<number>(10).fill(6), 2];
  const p: Profile = { nodes, samples, timeDeltas: samples.map(() => 10_000), startTime: 0, endTime: samples.length * 10_000 };
  const s = findStalls(p, Date.now())[0]!;
  assert.equal(s.ms, 1050);
  assert.deepEqual(s.jobs, [
    { fn: "step in better-sqlite3", ms: 800 },
    { fn: "processImmediate in Node timers", ms: 150 },
    { fn: "(program)", ms: 100 },
  ]);
  assert.deepEqual(s.hotspots, [
    { fn: "step in better-sqlite3", ms: 800 },
    { fn: "emit in Node events", ms: 150 },
    { fn: "(program)", ms: 100 },
  ]);
});

test("the real profiler, run inside this process, catches a 1.2 s freeze", async () => {
  startStallProfiler(300);
  await new Promise((r) => setTimeout(r, 400)); // let it start
  const end = Date.now() + 1200;
  let x = 0;
  while (Date.now() < end) x += Math.sqrt(x + 1);
  for (let i = 0; i < 30 && recentStalls().length === 0; i++) await new Promise((r) => setTimeout(r, 100));
  const s = recentStalls()[0];
  assert.ok(s, `a stall was recorded (spin result ${x > 0})`);
  assert.ok(s.ms >= 1000 && s.ms < 3000, `about 1.2 s, got ${s.ms} ms`);
});
