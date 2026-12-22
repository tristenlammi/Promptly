export type ViewportId = "responsive" | "phone" | "tablet" | "desktop";

export interface ViewportPreset {
  id: ViewportId;
  label: string;
  /** Width and height in CSS pixels; none for "responsive" (fills the panel). */
  width?: number;
  height?: number;
}

export const VIEWPORTS: ViewportPreset[] = [
  { id: "responsive", label: "Fit" },
  { id: "phone", label: "Phone", width: 390, height: 844 },
  { id: "tablet", label: "Tablet", width: 768, height: 1024 },
  { id: "desktop", label: "Desktop", width: 1280, height: 800 },
];

/** How much a fixed-size frame is shrunk to fit a panel of `available` pixels (never enlarged). */
export function fitScale(width: number, available: number): number {
  if (available <= 0 || width <= 0) return 1;
  return Math.min(1, available / width);
}
