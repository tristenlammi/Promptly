import { useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { photosApi, understandingProgress } from "@/api/photos";

import type { LiveCardData, LiveFeed } from "../types";

/** Photos: how far "understanding your photos" has got, while there's work
 *  left. Shares the Photos header's cache; once a minute while it's working,
 *  every ten minutes otherwise (to notice a new batch). */
function useCards(): LiveCardData[] {
  const navigate = useNavigate();
  const { data } = useQuery({
    queryKey: ["photos", "understanding"],
    queryFn: photosApi.understanding,
    staleTime: 60_000,
    retry: false,
    refetchInterval: (q) => (q.state.data && !q.state.data.complete ? 60_000 : 10 * 60_000),
  });
  if (!data || data.complete) return [];
  const got = understandingProgress(data.stages ?? []);
  if (!got) return [];
  const { progress, waiting } = got;
  return [
    {
      id: "photos:understanding",
      priority: 20,
      icon: Sparkles,
      title: "Understanding your photos",
      detail: waiting ?? `${Math.floor(progress * 100)}% done`,
      progress,
      onOpen: () => navigate("/photos"),
    },
  ];
}

export const photosFeed: LiveFeed = { id: "photos", useCards };
