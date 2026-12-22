import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  modelsApi,
  type CreateProviderPayload,
  type UpdateProviderPayload,
} from "@/api/models";
import type { AvailableModel } from "@/api/types";
import { useModelStore } from "@/store/modelStore";

export const PROVIDERS_KEY = ["providers"] as const;
export const AVAILABLE_MODELS_KEY = ["available-models"] as const;

export function useProviders(enabled = true) {
  return useQuery({
    queryKey: PROVIDERS_KEY,
    queryFn: () => modelsApi.list(),
    enabled,
  });
}

/** Models on the person's own computer answer their chat messages and
 *  nothing else, so everything but the chat works with the rest. */
export const isPersonal = (m: AvailableModel) => m.provider_type === "computer";
const shared = (list: AvailableModel[]) => list.filter((m) => !isPersonal(m));

/** The models any part of Promptly may be given: for defaults, tasks,
 *  documents and the like. */
export function useAvailableModels() {
  return useModelQuery(shared);
}

/** What the person can chat with: also the models on their own computer. */
export function useChatModels() {
  return useModelQuery();
}

function useModelQuery(select?: (list: AvailableModel[]) => AvailableModel[]) {
  const setAvailable = useModelStore((s) => s.setAvailable);
  return useQuery({
    select,
    queryKey: AVAILABLE_MODELS_KEY,
    queryFn: async () => {
      const list = await modelsApi.available();
      setAvailable(list);
      return list;
    },
  });
}

export function useCreateProvider() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateProviderPayload) => modelsApi.create(payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: PROVIDERS_KEY });
      qc.invalidateQueries({ queryKey: AVAILABLE_MODELS_KEY });
    },
  });
}

export function useUpdateProvider() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: UpdateProviderPayload }) =>
      modelsApi.update(id, payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: PROVIDERS_KEY });
      qc.invalidateQueries({ queryKey: AVAILABLE_MODELS_KEY });
    },
  });
}

export function useDeleteProvider() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => modelsApi.remove(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: PROVIDERS_KEY });
      qc.invalidateQueries({ queryKey: AVAILABLE_MODELS_KEY });
    },
  });
}

export function useTestProvider() {
  return useMutation({
    mutationFn: (id: string) => modelsApi.test(id),
  });
}

export function useFetchModels() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => modelsApi.fetchModels(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: PROVIDERS_KEY });
      qc.invalidateQueries({ queryKey: AVAILABLE_MODELS_KEY });
    },
  });
}
