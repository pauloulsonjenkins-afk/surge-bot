"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { getJson, sendJson } from "./fetch-json";
import { usePersistedQuery } from "./persist";
import type { GoldenActionBody, GoldenReport, GoldenSlice, GoldenSuggestion } from "@/server/engine-client";
import type { GoldenPage, GoldenPageSlice, GoldenStatus, LiveSlice, QuietSlice } from "@/lib/strategy-summary";

export type { GoldenPage, GoldenPageSlice, GoldenReport, GoldenSlice, GoldenSuggestion, QuietSlice };

/**
 * The Golden report, opening on the figures from the last visit while fresh ones load. Pass enabled=false where the
 * visitor may not be the admin (the Live tab).
 */
export function useGolden(enabled = true) {
  return usePersistedQuery({
    queryKey: ["golden"],
    staleTime: 60_000,
    enabled,
    queryFn: ({ signal }) => getJson<GoldenReport>("/api/admin/golden", "Golden", signal),
  });
}

/** Only the Golden slices betting real money, trimmed (strategy-summary.ts): for the Strategies overview. */
export function useLiveSlices() {
  return usePersistedQuery({
    queryKey: ["golden", "live"],
    staleTime: 60_000,
    queryFn: ({ signal }) => getJson<{ slices: LiveSlice[] }>("/api/admin/golden?view=live", "Golden", signal),
  });
}

/**
 * Each watched slice's stage and pick count only (strategy-summary.ts): a few KB where the full report is about 1 MB.
 * For Live's Golden lines and the strategy cards. Pass enabled=false where the visitor may not be the admin.
 */
export function useGoldenStatus(enabled = true) {
  return usePersistedQuery({
    queryKey: ["golden", "status"],
    staleTime: 60_000,
    enabled,
    queryFn: ({ signal }) => getJson<GoldenStatus>("/api/admin/golden?view=status", "Golden", signal),
  });
}

/** Looks up a watched slice's status ("strategy key", slice id), or null until the statuses have loaded. */
export function useSliceStatus(enabled = true) {
  const { data } = useGoldenStatus(enabled);
  return (strategyKey: string, id: string): GoldenSlice["status"] | null =>
    data?.slices.find((s) => s.strategyKey === strategyKey.toLowerCase() && s.id === id)?.status ?? null;
}

/** The Golden page's own data (strategy-summary.ts goldenPage): about a fifth of the full report. */
export function useGoldenPage() {
  return usePersistedQuery({
    queryKey: ["golden", "page"],
    staleTime: 60_000,
    queryFn: ({ signal }) => getJson<GoldenPage>("/api/admin/golden?view=page", "Golden", signal),
  });
}

/** A change on the Golden page: the reply is the page's data after it, so the page updates without fetching again. */
export function useGoldenAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: GoldenActionBody) => {
      return await sendJson<GoldenPage>("/api/admin/golden?view=page", body, "Couldn't change that");
    },
    onSuccess: (data) => {
      qc.setQueryData(["golden", "page"], data);
      // The other views refetch when next shown (exact keys, so the page's own figures aren't fetched again).
      void qc.invalidateQueries({ queryKey: ["golden"], exact: true });
      void qc.invalidateQueries({ queryKey: ["golden", "live"] });
      void qc.invalidateQueries({ queryKey: ["golden", "status"] });
      void qc.invalidateQueries({ queryKey: ["admin-strategies"] });
    },
  });
}
