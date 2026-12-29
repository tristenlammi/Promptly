import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Row, Rows, Switch } from "@/settings/parts";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { notesApi } from "./api";

/** Notes: whether voice notes are transcribed, for everyone on this Promptly. */
export function NotesTranscriptionCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["notes-transcription"], queryFn: notesApi.transcription });
  const change = useMutation({
    mutationFn: notesApi.setTranscription,
    onSuccess: (next) => qc.setQueryData(["notes-transcription"], next),
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't change that.")),
  });
  if (!data) return null;
  const local = data.backend === "local";
  return (
    <Rows title="Recordings in Notes">
      {data.ready ? (
        <Switch
          at="notes-words"
          title="Write out what is said"
          detail={local ? "So people can read and search it. This server does it itself." : "So people can read and search it. Everybody's recordings go to OpenAI for it."}
          checked={data.on}
          disabled={change.isPending}
          onChange={(on) => change.mutate(on)}
        />
      ) : (
        <Row title="Write out what is said" detail={local ? "Speech isn't set up on this server yet (no Whisper address)." : "The cloud speech service has no API key yet."} />
      )}
    </Rows>
  );
}
