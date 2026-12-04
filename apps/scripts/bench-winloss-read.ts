/**
 * Times EngineDb.listResultsForWinLoss on a synthetic database the size of the live one (~126 MB, ~40k picks).
 * Usage: npx tsx scripts/bench-winloss-read.ts <dir> [picks]
 */
import { EngineDb } from "../src/storage/engine-db";
import { parseAlert } from "../src/inplayguru/parse-alert";
import { existsSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] ?? ".";
const n = Number(process.argv[3] ?? 40_000);
const path = join(dir, `bench-${n}.db`);
const fresh = !existsSync(path);
const d = new EngineDb(path, () => {});
const raw = (d as unknown as { db: import("better-sqlite3").Database }).db;
if (fresh) {
  const pad = "x".repeat(900);
  const alert = (i: number) => ["🔔 Time to fight " + (i % 60), "", "🇫🇷 France Ligue 1", `Team${i} vs Other${i}`, "", "Timer: 60'", "Goals: 0 - 1", "Over/Under 1.50 Odds:", "1.80 2.00", pad].join("\n");
  const ins = raw.prepare(`INSERT INTO live_picks (chat_id, message_id, first_seen_at, updated_at, strategy, market, selection, competition, result, status, sendable, flags_json, parsed_json, raw_text, sim_row, sim_at, country, exchange, exchange_odds, message_at)
    VALUES ('chat', ?, ?, ?, ?, 'Over 1.5', 'Over', 'France Ligue 1', ?, 'settled', 1, '{}', ?, ?, ?, ?, 'France', 'on', 1.9, ?)`);
  const bet = raw.prepare(`INSERT INTO betfair_bets (bet_id, placed_at, event, status, matched, odds, profit, pick_id, imported_at) VALUES (?, ?, 'e', 'won', 2, 1.9, 1.8, ?, ?)`);
  const t0 = Date.parse("2026-03-01T00:00:00Z");
  raw.transaction(() => {
    for (let i = 0; i < n; i++) {
      const at = new Date(t0 + i * 600_000).toISOString();
      const parsed = JSON.stringify({ ...parseAlert(alert(i)), extra: "y".repeat(1500) });
      const info = ins.run(i, at, at, "Time to fight " + (i % 60), i % 3 ? "hit" : "miss", parsed, alert(i), JSON.stringify({ stake: 1, odds: 1.9, note: "z".repeat(200) }), at, at);
      if (i % 10 === 0) bet.run(`b${i}`, at, info.lastInsertRowid, at);
    }
  })();
  raw.exec("ANALYZE");
}
const time = (label: string, f: () => unknown) => {
  const t = performance.now();
  const out = f() as unknown[];
  console.log(`${label}: ${Math.round(performance.now() - t)} ms (${Array.isArray(out) ? out.length : ""} rows)`);
  return out;
};
console.log(`db ${path}`);
time("first read (parses every pick)", () => d.listResultsForWinLoss("1970-01-01T00:00:00.000Z"));
const ids = (raw.prepare("SELECT id FROM live_picks ORDER BY id DESC LIMIT 5").all() as Array<{ id: number }>).map((r) => r.id);
for (let k = 0; k < 5; k++) {
  d.setResultOverride(ids[k]!, k % 2 ? "hit" : "miss"); // one result written, as on a matchday every few seconds
  time(`read after one result (${k + 1})`, () => d.listResultsForWinLoss("1970-01-01T00:00:00.000Z"));
}
time("read with nothing new", () => d.listResultsForWinLoss("1970-01-01T00:00:00.000Z"));
