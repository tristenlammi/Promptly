/** The currencies prices are given in most often; the others follow from where somebody lives. */
export const CURRENCIES: [code: string, name: string][] = [
  ["AUD", "Australian dollar"], ["USD", "US dollar"], ["EUR", "Euro"], ["GBP", "British pound"], ["CAD", "Canadian dollar"], ["NZD", "New Zealand dollar"], ["JPY", "Japanese yen"],
  ["CNY", "Chinese yuan"], ["INR", "Indian rupee"], ["SGD", "Singapore dollar"], ["HKD", "Hong Kong dollar"], ["CHF", "Swiss franc"], ["SEK", "Swedish krona"], ["NOK", "Norwegian krone"],
  ["DKK", "Danish krone"], ["ZAR", "South African rand"], ["AED", "UAE dirham"], ["BRL", "Brazilian real"], ["MXN", "Mexican peso"],
];

/** For browsers that can't say which there are. */
const COMMON_ZONES = [
  "UTC", "Australia/Brisbane", "Australia/Sydney", "Australia/Melbourne", "Australia/Perth", "Australia/Adelaide", "Pacific/Auckland", "Asia/Tokyo", "Asia/Singapore", "Asia/Hong_Kong",
  "Asia/Kolkata", "Asia/Dubai", "Europe/London", "Europe/Paris", "Europe/Berlin", "Europe/Madrid", "Europe/Rome", "Europe/Amsterdam", "Europe/Stockholm", "Europe/Moscow", "Africa/Cairo",
  "Africa/Johannesburg", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Anchorage", "America/Toronto", "America/Vancouver", "America/Mexico_City",
  "America/Sao_Paulo", "America/Buenos_Aires",
];

export function zones(): string[] {
  try {
    const all = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone");
    if (all && all.length > 10) return all;
  } catch {
    // The short list, then.
  }
  return COMMON_ZONES;
}

export function detectedZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}
