"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiFetchError, getJson, sendJson } from "./fetch-json";

const KEY = ["admin-access"];

export function usePublicView() {
  return useQuery({
    queryKey: KEY,
    queryFn: async () => (await getJson<{ publicView: boolean }>("/api/admin/access", "the public view setting")).publicView,
    staleTime: 0,
  });
}

export function useSetPublicView() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (publicView: boolean): Promise<boolean> => {
      return (await sendJson<{ publicView: boolean }>("/api/admin/access", { publicView }, "Could not save", "PUT")).publicView;
    },
    onSuccess: (value) => qc.setQueryData(KEY, value),
  });
}
