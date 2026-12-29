import { apiClient } from "@/api/client";

import { mailApi, type DraftFile } from "./api";

export async function draftFileBlob(draftId: string, file: DraftFile): Promise<Blob> {
  const { data } = await apiClient.get<Blob>(`/mail/drafts/${draftId}/files/${file.id}`, { responseType: "blob" });
  return data.type === file.mime ? data : new Blob([data], { type: file.mime });
}

/** One draft became two: each keeps the files. */
export async function copyDraftFiles(from: string, files: DraftFile[], to: string, version: number): Promise<{ files: DraftFile[]; version: number }> {
  const out: DraftFile[] = [];
  let at = version;
  for (const f of files) {
    const got = await mailApi.addDraftFile(to, at, new File([await draftFileBlob(from, f)], f.name, { type: f.mime }));
    at = got.version;
    out.push(got.file);
  }
  return { files: out, version: at };
}
