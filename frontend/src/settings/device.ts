/** "Chrome on Windows" from what a browser says of itself. */
export function device(ua: string): string {
  if (!ua) return "";
  if (/okhttp|Promptly-Android|Dalvik/i.test(ua)) return "Promptly for Android";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Version\/\S+.*Safari/.test(ua) ? "Safari" : "";
  const os = /Windows NT/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad|iPod/.test(ua) ? "iPhone or iPad" : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  return browser && os ? `${browser} on ${os}` : browser || os || "Another app";
}
