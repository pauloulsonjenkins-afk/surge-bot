import type { WinLossState } from "@/server/engine-client";

/**
 * Home's "Is it paying?" shows four numbers per side, but the full Profit report it came from runs to 0.8 MB (real money)
 * and 2.3 MB (trial). This trim is applied on the server, so a phone downloads a few hundred bytes instead of 3 MB.
 */
type Period = WinLossState["periods"]["d7"];
export type PayingPeriod = Pick<Period, "total" | "totalAfter" | "picks" | "expenditure">;

export interface PayingSummary {
  /** The monthly running cost is switched on (Profit > Expenditure). */
  expenditureOn: boolean;
  d7: PayingPeriod;
  mtd: PayingPeriod;
}

const period = (p: Period): PayingPeriod => ({ total: p.total, totalAfter: p.totalAfter, picks: p.picks, expenditure: p.expenditure });

export function payingSummary(w: WinLossState): PayingSummary {
  return { expenditureOn: w.settings.expenditure.enabled, d7: period(w.periods.d7), mtd: period(w.periods.mtd) };
}
