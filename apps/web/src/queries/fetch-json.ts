export class ApiFetchError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * GET a JSON endpoint on this site; throws ApiFetchError (with the HTTP status) on failure.
 * Pass React Query's `signal` so a request is cancelled when its data is no longer wanted
 * (the page changed, or a newer filter replaced it).
 */
export async function getJson<T>(url: string, what: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiFetchError(body?.error ?? `Failed to load ${what} (${res.status})`, res.status);
  }
  return (await res.json()) as T;
}
/**
 * Sends a change to an endpoint on this site as JSON (POST unless `method` says otherwise) and returns its reply. On
 * failure throws ApiFetchError with the route's own reason, or "`failed` (status)" when it gave none (as when
 * DigitalOcean answers with its own HTML error page instead of the site's reply).
 */
export async function sendJson<T = unknown>(url: string, body: unknown, failed: string, method: "POST" | "PUT" | "DELETE" = "POST"): Promise<T> {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const reply = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiFetchError(reply?.error ?? `${failed} (${res.status})`, res.status);
  return reply;
}
