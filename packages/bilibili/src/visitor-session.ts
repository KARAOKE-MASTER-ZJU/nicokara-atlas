import type { VisitorFingerprint } from "./model.js";
export async function buildVisitorCookie(
  setCookies: readonly string[],
  loadFinger: (
    cookie: string,
  ) => Promise<VisitorFingerprint | null | undefined>,
  now = Date.now,
) {
  const cookies = new Map<string, string>();
  for (const value of setCookies) {
    const pair = String(value).split(";")[0],
      index = pair.indexOf("=");
    if (index > 0)
      cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1));
  }
  if (!cookies.get("buvid3") || !cookies.get("buvid4")) {
    const finger = await loadFinger(
      [...cookies].map(([key, value]) => `${key}=${value}`).join("; "),
    );
    if (!cookies.get("buvid3") && finger?.b_3)
      cookies.set("buvid3", finger.b_3);
    if (!cookies.get("buvid4") && finger?.b_4)
      cookies.set("buvid4", finger.b_4);
  }
  if (!cookies.get("b_nut"))
    cookies.set("b_nut", String(Math.floor(now() / 1000)));
  return [...cookies].map(([key, value]) => `${key}=${value}`).join("; ");
}
