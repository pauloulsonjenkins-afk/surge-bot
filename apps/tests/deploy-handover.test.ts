/**
 * A deploy keeps every change made before the hand-over (spaces-sync.ts, 28 Nov 2026). DigitalOcean runs the old and
 * the new engine side by side for minutes and keeps sending the website's requests to the old one until the new one is
 * up. On 28 Nov 2026 the new one had already restored the backup when five strategies were archived (so taken off real
 * money) on the old one at 11:50: at 11:54 three of them and a Golden slice were back on real money.
 *
 * Now the new container claims the backup first and restores only once the old one has gone read-only and uploaded its
 * last copy. The old one never uploads over a new one that has already restored, and nothing starts from an empty
 * database while another container has been running.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EngineDb, isReadOnlyError } from "../src/storage/engine-db";
import { BackupScheduler, restoreAtStart, type BackupStore, type Lease, type LeaseState } from "../src/storage/spaces-sync";
import type { Release } from "../src/telegram/handover";
import { getSendingSettings, saveSendingSettings } from "../src/inplayguru/bet-feed";
import { isArchived } from "../src/server/archive";
import { createEngineHttpServer, HANDING_OVER } from "../src/server/http";

const LIVE_KEY = "engine.db";
const S1 = "Sustained Momentum";
const S2 = "Time To Fight";
const K1 = S1.toLowerCase();
const K2 = S2.toLowerCase();
const SLICE = `${K1}#f-goals01`;

/** The backup Space, shared by both containers; `as(name)` is one container's view of it, logging what it does. */
function space() {
  const objects = new Map<string, Buffer>();
  let lease: Lease | null = null;
  let release: Release | null = null;
  const events: string[] = [];
  const as = (name: string): BackupStore & { uploads: () => number } => {
    let uploads = 0;
    return {
      description: "test-space/engine.db",
      liveKey: LIVE_KEY,
      dailyKey: (day) => `daily/engine-${day}.db`,
      async restoreTo(localPath) {
        const bytes = objects.get(LIVE_KEY);
        if (!bytes) return "no-backup-yet";
        writeFileSync(localPath, bytes);
        events.push(`${name}: restored`);
        return "restored";
      },
      async upload(key, bytes) {
        objects.set(key, Buffer.from(bytes));
        if (key === LIVE_KEY) {
          uploads++;
          events.push(`${name}: uploaded`);
        }
      },
      async readLease() {
        return lease ? { ...lease } : null;
      },
      async writeLease(owner: string, born: number, state: LeaseState = "active") {
        lease = { owner, at: Date.now(), born, state };
        events.push(`${name}: lease ${state}`);
      },
      async readRelease() {
        return release ? { ...release } : null;
      },
      async writeRelease(to: string, uploaded: boolean) {
        release = { to, at: Date.now(), uploaded };
        events.push(`${name}: release to ${to} (uploaded: ${uploaded})`);
      },
      uploads: () => uploads,
    };
  };
  return {
    as,
    events,
    get lease() {
      return lease;
    },
    set lease(l: Lease | null) {
      lease = l;
    },
    live: () => objects.get(LIVE_KEY) ?? null,
  };
}

/** One engine container: start-up as in main.ts, its database, its backups and (if asked) its HTTP server. */
async function container(name: string, born: number, sp: ReturnType<typeof space>, opts: { everyMs?: number; retryMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), `handover-${name}-`));
  const dbPath = join(dir, "engine.db");
  const store = sp.as(name);
  const telegramOff: string[] = [];
  const starting = restoreAtStart({ sync: store, dbPath, me: { owner: name, born }, everyMs: opts.everyMs ?? 5 });
  const open = async () => {
    const start = await starting;
    let backups: BackupScheduler | null = null;
    const db = new EngineDb(dbPath, () => backups?.markDirty());
    backups = new BackupScheduler(
      db,
      store,
      join(dir, "snapshot-upload.db"),
      5,
      opts.retryMs ?? 60_000,
      name,
      async (to) => {
        // Letting go of Telegram takes a moment; the note must wait for it.
        await new Promise((r) => setTimeout(r, 20));
        telegramOff.push(to);
        sp.events.push(`${name}: off Telegram`);
      },
      () => sp.events.push(`${name}: took the backup back`),
      born,
      0,
      0,
      1,
    );
    return { start, db, backups, store, dbPath, telegramOff };
  };
  return { starting, open, dbPath };
}

async function until(what: string, ok: () => boolean, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** The old container's HTTP server, as the website reaches it. */
async function serve(db: EngineDb, backups: BackupScheduler) {
  const key = "test-key-0123456789abcdef0123456789abcdef";
  const before = process.env.ADMIN_INTERNAL_KEY;
  process.env.ADMIN_INTERNAL_KEY = key;
  const server = createEngineHttpServer({} as never, db, backups);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  const call = async (path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const close = async () => {
    await new Promise((ok) => server.close(ok));
    if (before === undefined) delete process.env.ADMIN_INTERNAL_KEY;
    else process.env.ADMIN_INTERNAL_KEY = before;
  };
  return { call, close };
}

const onRealMoney = (db: EngineDb) => {
  const s = getSendingSettings(db);
  return { [K1]: s.strategies[K1] === true, [K2]: s.strategies[K2] === true, slice: s.segmentBets[SLICE]?.live === true };
};

test("28 Nov 2026 again: a strategy archived on the old container during a deploy is archived on the new one", async () => {
  const sp = space();

  // Before the deploy: the old container runs with two strategies and a Golden slice on real money, backed up.
  const old = await (await container("old", 1_000, sp)).open();
  assert.equal(old.start.from, "first-run");
  saveSendingSettings(old.db, { enabled: true, strategies: { [K1]: true, [K2]: true }, stakes: { [K1]: 1, [K2]: 1 }, segmentBets: { [SLICE]: { live: true, stakePct: 1 } } });
  await until("the old container's first backup", () => old.store.uploads() > 0 && !old.backups.getStatus().pendingChanges);
  const site = await serve(old.db, old.backups);

  try {
    // The deploy: the new container starts, claims the backup and waits for the old one's last copy.
    const fresh = await container("new", 2_000, sp);
    await until("the new container's claim", () => sp.lease?.owner === "new" && sp.lease.state === "waiting");
    assert.equal(existsSync(fresh.dbPath), false, "nothing restored yet");

    // 11:50: the website still reaches the old container, and the owner archives a strategy there.
    const archived = await site.call("/internal/archive", { label: S1, archived: true });
    assert.equal(archived.status, 200);
    assert.deepEqual(archived.body.switchedOff, [K1, SLICE], "archiving takes it and its slice off real money");

    // Within 10 s the old container sees the new one: read-only, last copy uploaded, off Telegram, then the note.
    await old.backups.checkForNewer();
    assert.equal(old.db.readOnly, true);
    assert.deepEqual(old.telegramOff, ["new"]);
    const ev = sp.events;
    const lastUpload = ev.lastIndexOf("old: uploaded");
    assert.ok(lastUpload > ev.indexOf("new: lease waiting"), "a last copy uploaded after the new container claimed the backup");
    assert.ok(ev.indexOf("old: off Telegram") < ev.indexOf("old: release to new (uploaded: true)"), "the note only once Telegram is let go");
    assert.ok(lastUpload < ev.indexOf("old: release to new (uploaded: true)"), "the note only once the last copy is up");

    // A change asked of the old container after that is refused, plainly, and changes nothing.
    const refused = await site.call("/internal/archive", { label: S2, archived: true });
    assert.equal(refused.status, 503);
    assert.equal(refused.body.message, HANDING_OVER.message);
    assert.equal(onRealMoney(old.db)[K2], true, "the refused archive changed nothing");
    assert.throws(() => old.db.setSetting("anything", "x"), (err) => isReadOnlyError(err), "every other write is refused too");
    assert.equal((await site.call("/internal/archive?keys=1")).status, 200, "pages still load from the old container");

    // The new container restores the old one's last copy: the archive made in the overlap is there.
    const neu = await fresh.open();
    const { previousAt: oldAt, ...neuStart } = neu.start;
    assert.deepEqual(neuStart, { from: "restored", handover: true, waited: "released", complete: true });
    assert.equal(typeof oldAt, "number", "the old container's last refresh is known");
    assert.ok(ev.indexOf("new: restored") > ev.indexOf("old: release to new (uploaded: true)"), "restored only after the note");
    assert.equal(isArchived(neu.db, S1), true, "archived on the new container");
    assert.deepEqual(onRealMoney(neu.db), { [K1]: false, [K2]: true, slice: false }, "off real money on the new container, slice too");
    assert.equal(sp.lease?.owner, "new");
    assert.equal(sp.lease?.state, "active");

    // The old container never overwrites the new one's backup: not on its next tick, not on stopping (SIGTERM).
    neu.db.setSetting("written on the new container", "1");
    await until("the new container's backup", () => neu.store.uploads() > 0 && !neu.backups.getStatus().pendingChanges);
    const newCopy = sp.live();
    const oldUploads = old.store.uploads();
    await old.backups.flush();
    assert.equal(old.store.uploads(), oldUploads, "the old container uploaded nothing more");
    assert.equal(sp.live(), newCopy, "the Space still holds the new container's copy");
    await neu.backups.flush();
    neu.db.close();
  } finally {
    await site.close();
    old.db.close();
  }
});

test("the old container never answers (killed): the new one starts from the backup as it is, and a late upload can't overwrite it", async () => {
  const sp = space();
  const old = await (await container("old", 1_000, sp)).open();
  saveSendingSettings(old.db, { enabled: true, strategies: { [K1]: true } });
  await until("the old container's backup", () => old.store.uploads() > 0 && !old.backups.getStatus().pendingChanges);
  const backedUp = sp.live();

  // A clock the test moves: the full wait without really waiting.
  let t = Date.now();
  const leases: string[] = [];
  const store = sp.as("new");
  const writeLease = store.writeLease.bind(store);
  store.writeLease = async (owner, born, state) => {
    leases.push(state ?? "active");
    await writeLease(owner, born, state);
  };
  const dir = mkdtempSync(join(tmpdir(), "handover-killed-"));
  const start = await restoreAtStart({
    sync: store,
    dbPath: join(dir, "engine.db"),
    me: { owner: "new", born: 2_000 },
    now: () => t,
    sleep: async (ms) => void (t += ms),
  });
  const { previousAt, ...rest } = start;
  assert.deepEqual(rest, { from: "restored", handover: true, waited: "timed out", complete: false });
  assert.equal(typeof previousAt, "number", "Telegram then waits until the old container has been silent long enough");
  assert.ok(leases.filter((s) => s === "waiting").length >= 5, "the waiting lease is refreshed, so it never looks abandoned");
  assert.equal(leases.at(-1), "active", "this container owns the backup before it restores");

  // The old container comes to life late: it lets go, but uploads nothing over the new container's backup.
  const uploads = old.store.uploads();
  old.db.setSetting("written late on the old container", "1");
  await old.backups.checkForNewer();
  assert.equal(old.store.uploads(), uploads);
  assert.equal(sp.live(), backedUp);
  assert.equal(old.db.readOnly, true, "and it takes no more changes");
  await old.backups.flush();
  old.db.close();
});

test("never from an empty database: another container running but no backup in the Space", async () => {
  const sp = space();
  sp.lease = { owner: "old", at: Date.now(), born: 1_000, state: "active" };
  const store = sp.as("new");
  // The old container lets go at once, but there is nothing to restore.
  await store.writeRelease("new", true);
  const dbPath = join(mkdtempSync(join(tmpdir(), "handover-empty-")), "engine.db");
  await assert.rejects(restoreAtStart({ sync: store, dbPath, me: { owner: "new", born: 2_000 }, everyMs: 5 }), /refusing to start from an empty database/);
  assert.equal(existsSync(dbPath), false);
});

test("a container that stopped with its last change in the Space: the next one starts at once, with that change", async () => {
  const sp = space();
  const old = await (await container("old", 1_000, sp)).open();
  old.db.setSetting("last change", "kept");
  await old.backups.flush();
  assert.equal(sp.lease?.state, "stopped");
  old.db.close();

  let slept = 0;
  const dbPath = join(mkdtempSync(join(tmpdir(), "handover-stopped-")), "engine.db");
  const start = await restoreAtStart({ sync: sp.as("new"), dbPath, me: { owner: "new", born: 2_000 }, sleep: async (ms) => void (slept += ms) });
  assert.deepEqual(start, { from: "restored", handover: false, waited: null, complete: true, previousAt: null });
  assert.equal(slept, 0, "no wait");
  const db = new EngineDb(dbPath, () => {});
  assert.equal(db.getSetting("last change"), "kept");
  db.close();
});

test("the new container goes away before it is up (deploy rolled back): the old one takes the backup back and takes changes again", async () => {
  const sp = space();
  const old = await (await container("old", 1_000, sp, { retryMs: 10 })).open();
  old.db.setSetting("before", "1");
  await until("the old container's backup", () => old.store.uploads() > 0 && !old.backups.getStatus().pendingChanges);
  sp.lease = { owner: "new", at: Date.now(), born: 2_000, state: "waiting" };
  await old.backups.checkForNewer();
  assert.equal(old.db.readOnly, true);

  old.backups.start();
  // The new container's lease is no longer refreshed.
  sp.lease = { owner: "new", at: Date.now() - 4 * 60_000, born: 2_000, state: "waiting" };
  await until("the old container takes the backup back", () => !old.db.readOnly);
  assert.ok(sp.events.includes("old: took the backup back"));
  old.db.setSetting("after", "1");
  await old.backups.flush();
  assert.equal(sp.lease?.owner, "old");
  // The Space has the change made after taking it back.
  const check = join(mkdtempSync(join(tmpdir(), "handover-back-")), "engine.db");
  writeFileSync(check, sp.live()!);
  const db = new EngineDb(check, () => {});
  assert.equal(db.getSetting("after"), "1");
  db.close();
  old.db.close();
  assert.ok(readFileSync(check).length > 0);
});
