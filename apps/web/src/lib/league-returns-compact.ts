/**
 * Leagues → Profit as the engine sends it (format 2, 29 Nov 2026), written back out to the shape the page reads.
 *
 * In full the figures came to 2.4 MB (790 leagues, 20,838 tallies of eight named numbers), and copying and writing that
 * out held the engine's thread for up to 1.6 s per view. So the engine sends each tally as its eight numbers in order
 * ([picks, won, lost, counted, staked, profit, sumR, sumR2]), leaves out a way of counting with no picks, and this puts
 * it back (the engine's own copy of the rule is in src/server/league-returns.ts). A reply already in full (an engine
 * from before) is passed on as it is.
 */
import type { LeagueModes, LeagueReturnRow, LeagueReturnsReport, LeagueTally } from "@/server/engine-client";

export type CompactTally = [picks: number, won: number, lost: number, counted: number, staked: number, profit: number, sumR: number, sumR2: number];
/** l = Live, s = Sim, a = all picks; each left out when it has none. */
export interface CompactModes {
  l?: CompactTally;
  s?: CompactTally;
  a?: CompactTally;
}
export interface CompactLeagueReturn {
  key: string;
  league: string;
  country: string | null;
  modes: CompactModes;
  byStrategy: Record<string, CompactModes>;
}
export type CompactLeagueReturnsReport = Omit<LeagueReturnsReport, "leagues"> & { format: 2; leagues: CompactLeagueReturn[] };

const expandTally = (t: CompactTally | undefined): LeagueTally =>
  t
    ? { picks: t[0], won: t[1], lost: t[2], counted: t[3], staked: t[4], profit: t[5], sumR: t[6], sumR2: t[7] }
    : { picks: 0, won: 0, lost: 0, counted: 0, staked: 0, profit: 0, sumR: 0, sumR2: 0 };
const expandModes = (m: CompactModes): LeagueModes => ({ live: expandTally(m.l), sim: expandTally(m.s), all: expandTally(m.a) });

function isCompact(body: LeagueReturnsReport | CompactLeagueReturnsReport): body is CompactLeagueReturnsReport {
  return (body as { format?: unknown }).format === 2;
}

/** The report in the shape the page reads, from either form the engine sends. */
export function expandLeagueReturns(body: LeagueReturnsReport | CompactLeagueReturnsReport): LeagueReturnsReport {
  if (!isCompact(body)) return body;
  const { format: _format, leagues, ...rest } = body;
  return {
    ...rest,
    leagues: leagues.map(
      (l): LeagueReturnRow => ({
        key: l.key,
        league: l.league,
        country: l.country,
        modes: expandModes(l.modes),
        byStrategy: Object.fromEntries(Object.entries(l.byStrategy).map(([s, m]) => [s, expandModes(m)])),
      }),
    ),
  };
}
