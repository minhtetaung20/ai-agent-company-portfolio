// Internet awareness (D-081). The laptop gets the internet from the owner's phone hotspot, so it is often
// offline. Work that needs the internet (uploads, Telegram, Claude, Google, Facebook, TikTok) waits while
// offline instead of failing, does not use up its retry count, and starts again by itself as soon as the
// internet is back. Work that does not need it (drawing drafts, building packages, the Windows test voice)
// carries on offline.

export type NetState = { online: boolean; since: string; checkedAt: string };

let state: NetState = { online: true, since: new Date(0).toISOString(), checkedAt: new Date(0).toISOString() };

export function netState(): NetState {
  return { ...state };
}

// Sets the state; returns the length of the outage in minutes when the internet just came back, else undefined.
export function setOnline(online: boolean, now = new Date()): number | undefined {
  const was = state;
  state = { online, since: was.online === online ? was.since : now.toISOString(), checkedAt: now.toISOString() };
  if (online && !was.online) return Math.round((now.getTime() - Date.parse(was.since)) / 60_000);
  return undefined;
}

// For tests.
export function resetNet(): void {
  state = { online: true, since: new Date(0).toISOString(), checkedAt: new Date(0).toISOString() };
}

const NET_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "EPIPE", "ECONNABORTED", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

// True when an error means "could not reach the other side" (no answer at all), not "the other side said no".
export function isNetworkError(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e !== undefined && e !== null && depth < 4; depth += 1) {
    const x = e as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };
    if (x.name === "AbortError" || x.name === "TimeoutError") return true;
    if (typeof x.code === "string" && NET_CODES.has(x.code)) return true;
    if (typeof x.message === "string" && /fetch failed|network|getaddrinfo|socket hang up|timed? ?out/i.test(x.message)) return true;
    e = x.cause;
  }
  return false;
}

export type Probe = (url: string, init: { method: string; signal?: AbortSignal }) => Promise<{ status: number }>;

// Any HTTP answer from Telegram's server means the internet works (the office already talks to it).
export async function probeOnline(send?: Probe): Promise<boolean> {
  const go: Probe = send ?? ((url, init) => (globalThis["fetch"] as typeof fetch)(url, init as RequestInit));
  try {
    const r = await go("https://api.telegram.org/", { method: "HEAD", signal: AbortSignal.timeout(8_000) });
    return typeof r.status === "number" && r.status > 0;
  } catch {
    return false;
  }
}
