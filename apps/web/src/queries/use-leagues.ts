"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AdminLeagueRow, CoverageReport, CoverageResult, LeaguePatch } from "@/server/engine-client";
import { ApiFetchError, getJson, sendJson } from "./fetch-json";

export type { AdminLeagueRow, CoverageReport, CoverageResult, LeaguePatch };

/** Which of the leagues your alerts came from are on Betfair. */
export function useCoverage() {
  return useQuery({
    queryKey: ["betfair-coverage"],
    queryFn: ({ signal }) => getJson<CoverageReport>("/api/admin/betfair/coverage", "the Betfair coverage", signal),
    staleTime: 60_000,
  });
}

/** Checks a pasted list of league names (e.g. InPlayGuru's) against Betfair. */
export function useCheckCoverage() {
  return useMutation({
    mutationFn: async ({ names, save }: { names: string[]; save: boolean }): Promise<CoverageReport> => {
      return await sendJson<CoverageReport>("/api/admin/betfair/coverage", { names, save }, "Couldn't check the list");
    },
  });
}

/** Matches a league to a Betfair competition by hand ("none": not on Betfair; null: back to matching by name). */
export function useSetLeagueOverride() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { league: string; competition: string | null }) => {
      await sendJson("/api/admin/betfair/coverage/override", v, "Couldn't save");
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["betfair-coverage"] }),
  });
}

const KEY = ["admin-leagues"];

export function useAdminLeagues() {
  return useQuery({
    queryKey: KEY,
    queryFn: async () => (await getJson<{ leagues: AdminLeagueRow[] }>("/api/admin/leagues", "the leagues")).leagues,
    staleTime: 0,
  });
}

export function useUpdateLeague() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ key, patch }: { key: string; patch: LeaguePatch }): Promise<void> => {
      await sendJson("/api/admin/leagues", { key, ...patch }, "Could not save");
    },
    onSuccess: () => {
      // The Dashboard's figures depend on these choices, so refresh them too.
      void qc.invalidateQueries({ queryKey: KEY });
      void qc.invalidateQueries({ queryKey: ["performance"] });
      void qc.invalidateQueries({ queryKey: ["hit-rate-stats"] });
    },
  });
}
