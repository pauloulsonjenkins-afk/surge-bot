import { NextResponse } from "next/server";
import { engineErrorStatus } from "./engine-client";

/**
 * The reply a public data route gives when the engine can't be reached. The real reason goes to
 * the server log only: engine error text can name environment variables and internal addresses. A 500, never 502-504:
 * DigitalOcean swaps those for its own HTML page, and the page could no longer read this message.
 */
export function engineUnavailable(route: string, err: unknown): NextResponse {
  console.error(`[${route}] engine request failed:`, err instanceof Error ? err.message : String(err));
  return NextResponse.json({ error: "The data is temporarily unavailable. Try again in a moment." }, { status: 500 });
}

/**
 * The reply an admin route gives when its engine call failed: the engine's own reason (admin only, so it may be shown),
 * with the engine's refusal status passed on (400 "Which strategy?") and anything else as 500. Never 502-504: DigitalOcean
 * swaps those for its own HTML page, so the admin saw "Couldn't load (502)" instead of the reason (30 Nov 2026 review).
 */
export function engineFailed(err: unknown, fallback = "unknown_error"): NextResponse {
  return NextResponse.json({ error: err instanceof Error ? err.message : fallback }, { status: engineErrorStatus(err) });
}
