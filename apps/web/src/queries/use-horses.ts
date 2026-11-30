"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { HorseBet, HorseDay, HorseEntryInput, HorseImportStatus, HorseSuggestion, HorseTipLogEntry, HorseTipResult } from "@/server/engine-client";
import { ApiFetchError, getJson, sendJson } from "./fetch-json";

export type { HorseBet, HorseDay, HorseEntryInput, HorseImportStatus, HorseSuggestion, HorseTipLogEntry, HorseTipResult };

const KEY = ["horses"];

export function useHorseBets() {
  return useQuery({
    queryKey: KEY,
    queryFn: async ({ signal }) => {
      const data = await getJson<{
        bets: HorseBet[];
        days?: HorseDay[];
        courses?: string[];
        knownCourses?: string[];
        suggestions?: HorseSuggestion[];
        tipLog?: HorseTipLogEntry[];
        tipResults?: HorseTipResult[];
        importStatus?: HorseImportStatus | null;
      }>("/api/admin/horses", "your horse bets", signal);
      return {
        bets: data.bets,
        days: data.days ?? [],
        courses: data.courses ?? [],
        knownCourses: data.knownCourses ?? [],
        suggestions: data.suggestions ?? [],
        tipLog: data.tipLog ?? [],
        tipResults: data.tipResults ?? [],
        importStatus: data.importStatus ?? null,
      };
    },
    staleTime: 30_000,
  });
}

export function useSaveHorseDay() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { day: string; entries: HorseEntryInput[]; yankeeStake: string | null }) => sendJson("/api/admin/horses", v, "Could not save", "PUT"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
}

export function useSetHorseResult() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: number; result: HorseBet["result"] }) => sendJson("/api/admin/horses/result", v, "Could not save the result"),
    // Show the new result straight away; the refetch confirms it.
    onMutate: (v) =>
      qc.setQueryData<{ bets: HorseBet[]; days: HorseDay[] }>(KEY, (old) =>
        old ? { ...old, bets: old.bets.map((b) => (b.id === v.id ? { ...b, result: v.result } : b)) } : old,
      ),
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
}
