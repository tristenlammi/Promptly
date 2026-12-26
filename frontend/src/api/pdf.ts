import type { Box, Point } from "@/components/files/pdf/geometry";
import type { Align, FontKind, Mark } from "@/components/files/pdf/model";

import { apiClient } from "./client";
import { filesApi } from "./files";

/** The PDF editor's questions and its save. */
export interface PdfInfo {
  can_edit: boolean;
  revision: string;
}

/** A line or paragraph that can be changed. */
export interface WordBlock {
  n: number;
  text: string;
  lines: string[];
  box: Box;
  /** Upper left corner on the page, and measures before it is turned. */
  corner: Point;
  w: number;
  h: number;
  turn: number;
  size: number;
  leading: number;
  align: Align;
  font: FontKind;
  bold: boolean;
  italic: boolean;
  color: string;
  /** Its letters can't be read, so it can only be deleted. */
  locked: boolean;
}

export interface PageWords {
  blocks: WordBlock[];
  pictures: { n: number; box: Box }[];
  marks: (Omit<Mark, "id"> & { id?: string; annot: number })[];
  /** A picture of a page, without words. */
  scan: boolean;
}

export interface PdfBuilt {
  size_bytes: number;
  revision: string | null;
  version_id: string | null;
  file_id: string | null;
  filename: string | null;
}

export interface Signature {
  id: string;
  /** A data address: a picture with a see-through ground. */
  picture: string;
}

/** Which bytes a question is about. */
export interface PdfAt {
  fileId: string;
  revision: string;
  password?: string;
}

const LONG = 300_000;

function form(at: PdfAt, plan: unknown, files: Map<string, Blob>, more: Record<string, string> = {}): FormData {
  const f = new FormData();
  f.append("plan", JSON.stringify(plan));
  f.append("revision", at.revision);
  if (at.password) f.append("password", at.password);
  for (const [k, v] of Object.entries(more)) f.append(k, v);
  for (const [k, v] of files) f.append(k, v, k);
  return f;
}

const multipart = { headers: { "Content-Type": "multipart/form-data" }, timeout: LONG };

export const pdfApi = {
  /** The bytes, and which revision they are (sent back on save). */
  async load(fileId: string): Promise<{ data: ArrayBuffer; revision: string | null }> {
    const res = await apiClient.get<ArrayBuffer>(filesApi.downloadUrl(fileId).replace(/^\/api/, ""), {
      responseType: "arraybuffer",
      timeout: 120_000,
    });
    return { data: res.data, revision: (res.headers["x-file-revision"] as string | undefined) ?? null };
  },

  async info(fileId: string): Promise<PdfInfo> {
    const { data } = await apiClient.get<PdfInfo>(`/files/${fileId}/pdf`);
    return data;
  },

  /** What can be clicked on a page of the file. */
  async words({ fileId, ...at }: PdfAt, index: number): Promise<PageWords> {
    const { data } = await apiClient.post<PageWords>(`/files/${fileId}/pdf/words`, { ...at, index }, { timeout: 60_000 });
    return data;
  },

  /** One page with its changed words and pictures, and where the words lie now. */
  async preview(at: PdfAt, plan: unknown, files: Map<string, Blob>, signal?: AbortSignal): Promise<{ pdf: Uint8Array; boxes: Record<number, Box> }> {
    const { data } = await apiClient.post<{ pdf: string; boxes: Record<number, Box> }>(`/files/${at.fileId}/pdf/preview`, form(at, plan, files), {
      ...multipart,
      signal,
    });
    return { pdf: Uint8Array.from(atob(data.pdf), (c) => c.charCodeAt(0)), boxes: data.boxes };
  },

  /** The words in a scanned page. */
  async read({ fileId, ...at }: PdfAt, index: number): Promise<{ text: string; box: number[] }[]> {
    const { data } = await apiClient.post<{ lines: { text: string; box: number[] }[] }>(`/files/${fileId}/pdf/read`, { ...at, index }, { timeout: LONG });
    return data.lines;
  },

  /** Carry the plan out. A 409 on ``save`` means someone saved since ``revision``. */
  async build(
    at: PdfAt,
    as: "save" | "copy" | "size",
    plan: unknown,
    files: Map<string, Blob>,
    more: { name?: string; folderId?: string | null } = {},
  ): Promise<PdfBuilt> {
    const fields: Record<string, string> = { as };
    if (more.name) fields.name = more.name;
    if (more.folderId) fields.folder_id = more.folderId;
    const { data } = await apiClient.post<PdfBuilt>(`/files/${at.fileId}/pdf/build`, form(at, plan, files, fields), multipart);
    return data;
  },

  async signatures(): Promise<Signature[]> {
    const { data } = await apiClient.get<Signature[]>("/files/pdf-signatures");
    return data;
  },

  async keepSignature(picture: Blob): Promise<Signature> {
    const f = new FormData();
    f.append("file", picture, "signature.png");
    const { data } = await apiClient.post<Signature>("/files/pdf-signatures", f, multipart);
    return data;
  },

  async forgetSignature(id: string): Promise<void> {
    await apiClient.delete(`/files/pdf-signatures/${id}`);
  },
};
