/**
 * Small in-memory rate limiter for the routes opened by their own key (the widget and the horse import). It resets
 * when the site restarts, which is fine for a small private site. The admin sign-in has its own, stricter throttle.
 */
const buckets = new Map<string, { count: number; resetAt: number }>();

/** Counts one attempt against `key`; true means the limit has been passed and the request should be refused. */
export function overLimit(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  if (buckets.size > 2000) for (const [k, v] of buckets) if (now > v.resetAt) buckets.delete(k);
  const entry = buckets.get(key);
  if (!entry || now > entry.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return 1 > max;
  }
  entry.count += 1;
  return entry.count > max;
}

/**
 * The caller's address. DigitalOcean's edge sets DO-Connecting-IP; otherwise the LAST X-Forwarded-For entry, the one
 * the proxy added (the first entries are whatever the client chose to send, so they can't be trusted).
 */
export function clientIp(req: Request): string {
  const direct = req.headers.get("do-connecting-ip")?.trim();
  if (direct) return direct;
  const hops = (req.headers.get("x-forwarded-for") ?? "").split(",").map((h) => h.trim()).filter(Boolean);
  return hops[hops.length - 1] ?? "unknown";
}
