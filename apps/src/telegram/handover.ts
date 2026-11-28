/**
 * A deploy's hand-over of the Telegram session, without the fixed wait (12 Nov 2026).
 *
 * Two containers must never be on the one Telegram session together (Telegram cancels it for good: 20 Oct 2026). So a
 * new container used to wait a fixed 90 seconds before connecting, and the outgoing one only noticed it once a minute:
 * every deploy cost several minutes of alerts. Now the outgoing container looks for a newer one every 10 seconds
 * (spaces-sync.ts watchLease), disconnects, and only THEN writes a note naming the container it released the session
 * to. The new container connects as soon as it reads that note. If no note comes (the outgoing container was killed, or
 * is an older build that writes none) it falls back to the full wait, exactly as before: the note can only make the
 * hand-over quicker, never riskier.
 *
 * From 28 Nov 2026 the same note also releases the database: the outgoing container writes it only once it takes no more
 * changes and its last copy is in the Space (`uploaded`), and the new container restores only after reading it
 * (storage/spaces-sync.ts restoreAtStart).
 */

/** The outgoing container's note: who it released the session to, and when. */
export interface Release {
  to: string;
  at: number;
  /**
   * The outgoing container's last copy, with every change it took, is in the Space. False when it couldn't upload it;
   * missing from builds before 28 Nov 2026, which uploaded nothing once they had let go.
   */
  uploaded?: boolean;
}

export type HandoverResult = "released" | "timed out";

/**
 * How long a previous container's lease must have gone unrefreshed, without it saying it stopped, before a new container
 * connects to Telegram anyway (28 Nov 2026). Such a container crashed, was killed, or is frozen: one held its thread for
 * minutes that evening, DigitalOcean started a replacement about 6 minutes in, and the Telegram login was cancelled for
 * good (AUTH_KEY_DUPLICATED). A frozen container still holds its Telegram connection, and connecting alongside it is what
 * Telegram punishes; if it comes back it sees the newer container within seconds and lets go (with a note), so waiting
 * costs nothing then. Before, a lease 3 minutes old was taken for abandoned and the new container connected at once.
 */
export const SILENT_LEASE_MS = 8 * 60_000;

/** How a new container connects to Telegram: after a pause, or after the previous one's note (or the time limit). */
export type TelegramStart = { connectInMs: number } | { waitForNoteMs: number };

/**
 * When a new container may connect to Telegram, from how its start went (storage/spaces-sync.ts restoreAtStart):
 *   - the outgoing container's note was read before restoring: it is off Telegram already;
 *   - the same container restarted mid-deploy: wait for the note as before, up to `handoverWaitMs`;
 *   - otherwise, if another container held the lease without saying it stopped (`previousAt`, its last refresh):
 *     wait for its note until that lease has been silent for SILENT_LEASE_MS; else connect at once.
 */
export function telegramStartPlan(
  start: { handover: boolean; waited: HandoverResult | null; previousAt: number | null },
  now: number,
  handoverWaitMs: number,
): TelegramStart {
  if (start.waited === "released") return { connectInMs: 2_000 };
  if (start.handover && start.waited === null) return { waitForNoteMs: handoverWaitMs };
  const silentLeft = start.previousAt === null ? 0 : Math.max(0, start.previousAt + SILENT_LEASE_MS - now);
  return silentLeft > 0 ? { waitForNoteMs: silentLeft } : { connectInMs: 0 };
}

/**
 * Waits until the outgoing container says it has let go for `me`, or `maxMs` has passed. A note that can't be read is
 * treated as not there yet. Never throws.
 */
export async function waitForHandover(opts: {
  readRelease: () => Promise<Release | null>;
  /** This container's lease id. */
  me: string;
  maxMs: number;
  everyMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<HandoverResult> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const every = opts.everyMs ?? 3_000;
  const until = now() + opts.maxMs;
  while (now() < until) {
    const note = await opts.readRelease().catch(() => null);
    if (note && note.to === opts.me) return "released";
    await sleep(Math.min(every, Math.max(0, until - now())));
  }
  return "timed out";
}
