import { apiClient } from "./client";

/**
 * Settings, This Promptly, Forms (``/api/admin/forms``, Forms WP-F1.3): the server-wide
 * switch for answers from people without an account, the forms anyone with
 * the link can answer (with reports), and closing one. Admins can't read
 * answers here.
 */

export interface AdminFormRow {
  form_id: string;
  title: string;
  owner: string | null;
  audience: "server" | "link";
  answers: number;
  created_at: string | null;
  state: "open" | "closed" | "trashed";
  reports: number;
  last_report_at: string | null;
}

export interface AdminFormsOverview {
  link_answers: boolean;
  /** Each form's files allowance for 24 hours, in MB (WP-F1.6). */
  upload_cap_mb: number;
  link_upload_cap_mb: number;
  /** Reported forms only (admin privacy): other forms are just counted. */
  forms: AdminFormRow[];
  /** How many forms anyone with the link can answer right now. */
  link_form_count: number;
}

export interface FormReportRow {
  id: string;
  reason: string;
  created_at: string | null;
}

export const formsAdminApi = {
  async overview(): Promise<AdminFormsOverview> {
    const { data } = await apiClient.get<AdminFormsOverview>("/admin/forms");
    return data;
  },
  async setLinkAnswers(on: boolean): Promise<AdminFormsOverview> {
    const { data } = await apiClient.patch<AdminFormsOverview>("/admin/forms/settings", { link_answers: on });
    return data;
  },
  async setUploadCaps(caps: { upload_cap_mb?: number; link_upload_cap_mb?: number }): Promise<AdminFormsOverview> {
    const { data } = await apiClient.patch<AdminFormsOverview>("/admin/forms/settings", caps);
    return data;
  },
  async reports(formId: string): Promise<FormReportRow[]> {
    const { data } = await apiClient.get<{ reports: FormReportRow[] }>(`/admin/forms/${formId}/reports`);
    return data.reports;
  },
  async close(formId: string, reason: string): Promise<AdminFormsOverview> {
    const { data } = await apiClient.post<AdminFormsOverview>(`/admin/forms/${formId}/close`, { reason });
    return data;
  },
};
