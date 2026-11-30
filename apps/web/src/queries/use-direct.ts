"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiFetchError, getJson, sendJson } from "./fetch-json";
import type { DirectSettings, DirectStatus } from "@/server/engine-client";

const KEY = ["direct"];

/** Direct betting's settings, readiness and recent bets. Refreshed every 10 s while the page is open. */
export function useDirect() {
  return useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) => getJson<DirectStatus>("/api/admin/direct", "direct betting", signal),
    refetchInterval: 10_000,
  });
}

export function useSaveDirect() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (patch: Partial<DirectSettings>): Promise<DirectStatus> => {
      return await sendJson<DirectStatus>("/api/admin/direct", patch, "Could not save", "PUT");
    },
    onSuccess: (data) => qc.setQueryData(KEY, data),
  });
}
