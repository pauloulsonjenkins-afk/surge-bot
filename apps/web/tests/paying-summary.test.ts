/** Home's "Is it paying?" gets its four figures per side from a trimmed report (src/lib/paying-summary.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { payingSummary } from "../src/lib/paying-summary";
import type { WinLossState } from "../src/server/engine-client";

test("keeps the last 7 days and this month, and whether running costs are on, and nothing else", () => {
  const period = (total: number, totalAfter = total) => ({ total, totalAfter, picks: 10, expenditure: 1, extra: "dropped" });
  const full = {
    settings: { expenditure: { enabled: true, monthly: 30 }, commission: 0.02 },
    periods: { d1: period(1), d7: period(16.17, 15.17), d30: period(3), mtd: period(-6.07, -7.07), ytd: period(-40) },
    series: { d7: new Array(500).fill({ x: 1 }) },
  } as unknown as WinLossState;
  const s = payingSummary(full);
  assert.deepEqual(s, {
    expenditureOn: true,
    d7: { total: 16.17, totalAfter: 15.17, picks: 10, expenditure: 1 },
    mtd: { total: -6.07, totalAfter: -7.07, picks: 10, expenditure: 1 },
  });
  assert.ok(JSON.stringify(s).length < 300, "a few hundred bytes, not megabytes");
});
