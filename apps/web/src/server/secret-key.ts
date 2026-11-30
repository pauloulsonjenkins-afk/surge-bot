import { createHash, timingSafeEqual } from "node:crypto";

const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

/**
 * Whether a key sent with a request matches the one set on the server, compared in constant time (both are hashed first,
 * so their lengths always match). False when the server's key isn't set or is shorter than `minLength`, which switches the
 * route off rather than leaving it open with a weak key. Used by the agent, widget and horse-import keys.
 */
export function secretMatches(given: string | null | undefined, expected: string | undefined, minLength: number): boolean {
  if (!expected || expected.length < minLength || !given) return false;
  return timingSafeEqual(digest(given), digest(expected));
}
