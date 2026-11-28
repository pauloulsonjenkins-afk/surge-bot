/**
 * When a new container may connect to Telegram (telegram/handover.ts telegramStartPlan): never alongside a previous one
 * that may still hold the session. 28 Nov 2026: a frozen container's lease looked abandoned after 3 minutes, a
 * replacement connected, and Telegram cancelled the login for good (AUTH_KEY_DUPLICATED).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { SILENT_LEASE_MS, telegramStartPlan } from "../src/telegram/handover";

const NOW = Date.parse("2026-11-28T21:42:00.000Z");
const WAIT = 90_000;
const min = 60_000;

test("no other container, or one that stopped cleanly: connect at once", () => {
  assert.deepEqual(telegramStartPlan({ handover: false, waited: null, previousAt: null }, NOW, WAIT), { connectInMs: 0 });
});

test("the outgoing container's note was read before restoring: connect after a short pause", () => {
  assert.deepEqual(telegramStartPlan({ handover: true, waited: "released", previousAt: NOW - min }, NOW, WAIT), { connectInMs: 2_000 });
});

test("a previous container that stopped refreshing without stopping (crashed, killed or frozen): wait for its note until it has been silent long enough", () => {
  // Silent for 3.5 minutes (taken for abandoned before): wait the rest of SILENT_LEASE_MS for its note.
  const plan = telegramStartPlan({ handover: false, waited: null, previousAt: NOW - 3.5 * min }, NOW, WAIT);
  assert.deepEqual(plan, { waitForNoteMs: SILENT_LEASE_MS - 3.5 * min });
  // Silent for longer than that already: it can't still be holding the session, so connect.
  assert.deepEqual(telegramStartPlan({ handover: false, waited: null, previousAt: NOW - SILENT_LEASE_MS - 1 }, NOW, WAIT), { connectInMs: 0 });
});

test("a deploy where the outgoing container never answered: wait on until it has been silent long enough, not at once", () => {
  // Its lease was fresh when this one started, and the restore waited 150 s for a note that never came.
  const plan = telegramStartPlan({ handover: true, waited: "timed out", previousAt: NOW - 3 * min }, NOW, WAIT);
  assert.deepEqual(plan, { waitForNoteMs: SILENT_LEASE_MS - 3 * min });
});

test("the same container restarted mid-deploy (its database still on disk): wait for the note as before", () => {
  assert.deepEqual(telegramStartPlan({ handover: true, waited: null, previousAt: null }, NOW, WAIT), { waitForNoteMs: WAIT });
});
