"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PickMode, WinLossPatch, WinLossState } from "@/server/engine-client";
import { ApiFetchError, getJson, sendJson } from "./fetch-json";
import { usePersistedQuery } from "./persist";
import type { PayingSummary } from "@/lib/paying-summary";

export type { WinLossPatch, WinLossState };

const KEY = ["winloss"];

const modeQs = (mode: PickMode) => (mode === "all" ? "" : `?mode=${mode}`);

export function useWinLoss(mode: PickMode = "all") {
  return usePersistedQuery({
    queryKey: [...KEY, mode],
    queryFn: () => getJson<WinLossState>(`/api/admin/winloss${modeQs(mode)}`, "the win/loss figures"),
    staleTime: 0,
    // The full report runs to about 0.7 MB (every strategy's line, day by day, for the year) and redraws every chart
    // when it arrives: once a minute is plenty for figures that move as bets settle, and far lighter on a phone.
    refetchInterval: 60_000,
  });
}

/** Home's "Is it paying?": the last 7 days and this month only (paying-summary.ts), a few hundred bytes, not 3 MB. */
export function usePaying(mode: "live" | "sim") {
  return usePersistedQuery({
    queryKey: [...KEY, mode, "paying"],
    queryFn: ({ signal }) => getJson<PayingSummary>(`/api/admin/winloss?mode=${mode}&view=paying`, "the profit figures", signal),
    staleTime: 0,
    refetchInterval: 60_000,
  });
}

export function useSaveWinLoss(mode: PickMode = "all") {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (patch: WinLossPatch): Promise<WinLossState> => {
      return await sendJson<WinLossState>(`/api/admin/winloss${modeQs(mode)}`, patch, "Could not save", "PUT");
    },
    onSuccess: (data) => {
      qc.setQueryData([...KEY, mode], data);
      // A changed stake or price moves every view's figures, not just this one.
      qc.invalidateQueries({ queryKey: KEY });
    },
  });
}
