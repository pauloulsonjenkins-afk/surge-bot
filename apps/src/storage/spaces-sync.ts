/**
 * Keeps the engine's SQLite file backed up in a DigitalOcean Space.
 *
 * Startup:  download the latest copy from the Space before opening the database.
 *           If the Space can't be reached (wrong key, wrong bucket, network),
 *           the service refuses to start. Starting with an empty database and
 *           then uploading it would overwrite the real backup, so a loud
 *           failure is the safe outcome. Only "this object doesn't exist yet"
 *           (the very first run) starts fresh.
 *
 * Running:  after each change, wait a few seconds for more changes, then
 *           upload a consistent snapshot. A timer retries if an upload failed.
 *           The first upload each day also writes a dated copy under daily/,
 *           so one bad overwrite can never destroy all history.
 *
 * Shutdown: DigitalOcean sends SIGTERM before replacing the container;
 *           main.ts calls flush() then, so the last changes are uploaded.
 *
 * Deploys:  during a deploy DigitalOcean runs the old and the new container
 *           side by side, for minutes, and keeps sending the website's
 *           requests to the old one until the new one is up. So the Space
 *           holds a small lease (lease.json: which container owns the backup,
 *           refreshed every minute), and the two hand over in this order
 *           (28 Nov 2026):
 *             1. The new container claims the lease as "waiting", before it
 *                restores anything (restoreAtStart).
 *             2. The old one sees that within 10 s and makes its database
 *                read-only: from then on every change is refused, the
 *                website's with a clear "try again in a minute" (http.ts).
 *             3. It uploads its last copy and lets go of Telegram, then writes
 *                its "let go" note (release.json, uploaded: true).
 *             4. Only then does the new container restore, so it starts with
 *                every change the old one took.
 *           Before 28 Nov 2026 the new container restored first, and anything
 *           written to the old one in the minutes until the new one was up
 *           was lost: five strategies archived (so off real money) at 11:50
 *           were back on it until archived again at 11:55.
 *           The old container uploads nothing once the new one has stopped
 *           waiting (restored), so it can never overwrite the new one's
 *           backup. If the new one never comes up (it crashed, or its deploy
 *           was rolled back), its lease goes stale and the old container takes
 *           the lease back and takes changes again.
 */
import { GetObjectCommand, PutObjectCommand, S3Client, S3ServiceException } from "@aws-sdk/client-s3";
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, posix } from "node:path";
import type { SpacesConfig } from "../server/server-env";
import type { EngineDb } from "./engine-db";
import { log } from "../server/log";
import { waitForHandover, type HandoverResult, type Release } from "../telegram/handover";

/** The parts of the Space the backups and the start-up use (SpacesSync; the tests give a stand-in). */
export interface BackupStore {
  readonly description: string;
  readonly liveKey: string;
  dailyKey(day: string): string;
  restoreTo(localPath: string): Promise<"restored" | "no-backup-yet">;
  upload(key: string, bytes: Buffer): Promise<void>;
  /** Uploads a file straight from disk, never holding it all in memory (SpacesSync; a stand-in may leave it out). */
  uploadFile?(key: string, path: string): Promise<void>;
  readLease(): Promise<Lease | null>;
  writeLease(owner: string, born: number, state?: LeaseState): Promise<void>;
  readRelease(): Promise<Release | null>;
  writeRelease(to: string, uploaded: boolean): Promise<void>;
}

/**
 * A file's SHA-256 as hex, read in small pieces: the file is never all in memory, and each piece is a short step for the
 * engine's thread, with alerts and bets handled in between.
 */
export function fileSha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path, { highWaterMark: 256 * 1024 })
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/** A body's SHA-256 as hex, worked out on Node's thread pool rather than the calling thread. */
export async function payloadSha256(bytes: Uint8Array): Promise<string> {
  return Buffer.from(await globalThis.crypto.subtle.digest("SHA-256", bytes)).toString("hex");
}

export class SpacesSync implements BackupStore {
  private readonly s3: S3Client;

  constructor(private readonly cfg: SpacesConfig) {
    this.s3 = new S3Client({
      endpoint: cfg.endpoint,
      // DigitalOcean's own docs use "us-east-1" here and the endpoint picks the real region; another S3-style store
      // (Backblaze B2) may want its own region named in the signature (SPACES_SIGNING_REGION).
      region: cfg.signingRegion ?? "us-east-1",
      forcePathStyle: false,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
      // Newer AWS SDKs add checksum headers some S3-compatible stores reject; only send them when required.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
  }

  get description(): string {
    return `${this.cfg.bucket}/${this.cfg.objectKey}`;
  }

  /**
   * Downloads the backup to `localPath`. Throws on anything except "no backup exists yet". Written beside it first and
   * then moved into place, so a download cut short never leaves a part-file that a restart would take for the database.
   */
  async restoreTo(localPath: string): Promise<"restored" | "no-backup-yet"> {
    try {
      const res = await this.s3.send(new GetObjectCommand({ Bucket: this.cfg.bucket, Key: this.cfg.objectKey }));
      if (!res.Body) throw new Error("Space returned an empty response body");
      const bytes = await res.Body.transformToByteArray();
      if (bytes.length === 0) throw new Error("the backup in the Space is empty");
      mkdirSync(dirname(localPath), { recursive: true });
      const part = `${localPath}.download`;
      writeFileSync(part, bytes);
      renameSync(part, localPath);
      return "restored";
    } catch (err) {
      if (err instanceof S3ServiceException && err.name === "NoSuchKey") return "no-backup-yet";
      throw new Error(`Could not read the database backup from ${this.description}: ${describe(err)}`);
    }
  }

  async upload(key: string, bytes: Buffer): Promise<void> {
    // The SHA-256 the upload is signed with, worked out off the engine's thread (WebCrypto runs on Node's thread pool) and
    // given to the signer, which then uses it as it is (@smithy/signature-v4 getPayloadHash). Its own hash of the whole
    // database held the engine's thread for 0.8-1.2 s on every backup (stall tracking, 29 Nov 2026).
    await this.put(key, bytes, undefined, await payloadSha256(bytes));
  }

  /**
   * The backup, sent straight from the snapshot file (29 Nov 2026): reading the 117 MB database into memory for each upload
   * added 150-180 MB every couple of minutes, and with the hourly search on top the engine came within 100 MB of its 1 GB.
   * Its SHA-256 is read from the file in pieces first, then the file is streamed with its exact length.
   */
  async uploadFile(key: string, path: string): Promise<void> {
    const sha256 = await fileSha256(path);
    const { size } = await stat(path);
    await this.put(key, createReadStream(path, { highWaterMark: 256 * 1024 }), size, sha256);
  }

  private async put(key: string, body: Buffer | NodeJS.ReadableStream, length: number | undefined, sha256: string): Promise<void> {
    const command = new PutObjectCommand({
      Bucket: this.cfg.bucket,
      Key: key,
      Body: body as Buffer,
      ...(length !== undefined ? { ContentLength: length } : {}),
      ContentType: "application/vnd.sqlite3",
      ACL: "private",
    });
    command.middlewareStack.add(
      (next) => async (args) => {
        const request = args.request as { headers?: Record<string, string> };
        if (request.headers) request.headers["x-amz-content-sha256"] = sha256;
        return next(args);
      },
      { step: "build", name: "precomputedPayloadSha256" },
    );
    await this.s3.send(command);
  }

  private get leaseKey(): string {
    const dir = posix.dirname(this.cfg.objectKey);
    return posix.join(dir === "." ? "" : dir, "lease.json");
  }

  /** Who holds the backup lease, when they last refreshed it and when that container started; null if there is no lease yet. */
  async readLease(): Promise<Lease | null> {
    try {
      const res = await this.s3.send(new GetObjectCommand({ Bucket: this.cfg.bucket, Key: this.leaseKey }));
      const text = res.Body ? await res.Body.transformToString() : "";
      const lease = JSON.parse(text) as { owner?: unknown; at?: unknown; born?: unknown; state?: unknown };
      return typeof lease.owner === "string" && typeof lease.at === "number"
        ? {
            owner: lease.owner,
            at: lease.at,
            born: typeof lease.born === "number" ? lease.born : 0,
            state: lease.state === "waiting" || lease.state === "stopped" ? lease.state : "active",
          }
        : null;
    } catch (err) {
      if (err instanceof S3ServiceException && err.name === "NoSuchKey") return null;
      throw err;
    }
  }

  async writeLease(owner: string, born: number, state: LeaseState = "active"): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.cfg.bucket,
        Key: this.leaseKey,
        Body: JSON.stringify({ owner, at: Date.now(), born, state }),
        ContentType: "application/json",
        ACL: "private",
      }),
    );
  }

  private get releaseKey(): string {
    const dir = posix.dirname(this.cfg.objectKey);
    return posix.join(dir === "." ? "" : dir, "release.json");
  }

  /**
   * The outgoing container's note for the container `to`: it is off Telegram (telegram/handover.ts) and takes no more
   * changes, and `uploaded` says whether its last copy is in the Space.
   */
  async writeRelease(to: string, uploaded: boolean): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.cfg.bucket,
        Key: this.releaseKey,
        Body: JSON.stringify({ to, at: Date.now(), uploaded }),
        ContentType: "application/json",
        ACL: "private",
      }),
    );
  }

  async readRelease(): Promise<Release | null> {
    try {
      const res = await this.s3.send(new GetObjectCommand({ Bucket: this.cfg.bucket, Key: this.releaseKey }));
      const note = JSON.parse(res.Body ? await res.Body.transformToString() : "") as { to?: unknown; at?: unknown; uploaded?: unknown };
      return typeof note.to === "string" && typeof note.at === "number"
        ? { to: note.to, at: note.at, ...(typeof note.uploaded === "boolean" ? { uploaded: note.uploaded } : {}) }
        : null;
    } catch (err) {
      if (err instanceof S3ServiceException && err.name === "NoSuchKey") return null;
      throw err;
    }
  }

  get liveKey(): string {
    return this.cfg.objectKey;
  }

  dailyKey(day: string): string {
    const dir = posix.dirname(this.cfg.objectKey);
    const base = posix.basename(this.cfg.objectKey).replace(/\.db$/i, "");
    return posix.join(dir === "." ? "" : dir, "daily", `${base}-${day}.db`);
  }
}

export interface BackupStatus {
  lastSuccessAt: string | null;
  lastError: string | null;
  pendingChanges: boolean;
}

/** A lease not refreshed for this long is treated as abandoned. */
const LEASE_STALE_MS = 3 * 60 * 1000;

/**
 * "active": the container holding it runs on its own database. "waiting": a new container that has claimed the backup
 * but not restored yet, waiting for the outgoing one's last copy. "stopped": the holder stopped with its last change in
 * the Space, so a new container need not wait for it. Leases from before 28 Nov 2026 have none: "active".
 */
export type LeaseState = "active" | "waiting" | "stopped";

/** The backup lease: who holds it, when they last refreshed it, and when that container started (0 = before 20 Oct 2026). */
export interface Lease {
  owner: string;
  at: number;
  born: number;
  state?: LeaseState;
}

/** Whether a lease is still being refreshed, so the container holding it is still running. */
export function leaseIsLive(lease: Lease | null, now: number): boolean {
  return lease !== null && lease.state !== "stopped" && now - lease.at < LEASE_STALE_MS;
}

/**
 * Whether this container should hand over to the lease's holder: another container, still refreshing it, that started
 * LATER than this one. Reading the lease and writing it are two steps, so an outgoing container can rewrite its own
 * lease just after the new one wrote its; before 20 Oct 2026 the new one then took that for a newer container and
 * switched its own Telegram listener off for good. Now the newest container always keeps it.
 */
export function shouldHandOver(lease: Lease | null, me: { owner: string; born: number }, now: number): boolean {
  if (!lease || lease.owner === me.owner || !leaseIsLive(lease, now)) return false;
  return lease.born > me.born || (lease.born === me.born && lease.owner > me.owner);
}

/**
 * How long a new container waits for the outgoing one's last copy before starting from the backup as it is (the outgoing
 * one was killed, or is stuck). The outgoing one normally answers within 10-30 s. Kept under LEASE_STALE_MS.
 */
export const RESTORE_WAIT_MS = 150_000;

export interface StartResult {
  /** Where the database came from: already on this container's disk, the Space, or new (the very first run). */
  from: "local" | "restored" | "first-run";
  /** Another container was running: a deploy. */
  handover: boolean;
  /** How the wait for the outgoing container's note ended; null when there was no wait. */
  waited: HandoverResult | null;
  /** The outgoing container's last copy, with every change it took, is what was restored. */
  complete: boolean;
  /**
   * When another container last refreshed the lease, if it held it without saying it had stopped (crashed, killed or
   * frozen, or still running): Telegram waits for it (telegram/handover.ts telegramStartPlan). Null when there was none,
   * it stopped cleanly, or this is the same container restarted (the old process is gone, and its connection with it).
   */
  previousAt: number | null;
}

/**
 * Start-up, before the database is opened (main.ts). During a deploy (another container holds a live lease) this one
 * claims the backup as "waiting", waits for the outgoing container's note that its last copy is uploaded, and only then
 * restores. Never starts from an empty database while another container has been running.
 */
export async function restoreAtStart(opts: {
  sync: BackupStore;
  dbPath: string;
  me: { owner: string; born: number };
  maxWaitMs?: number;
  everyMs?: number;
  /** How often the waiting lease is refreshed, so the outgoing container never takes it for abandoned. */
  refreshMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<StartResult> {
  const { sync, dbPath, me } = opts;
  const now = opts.now ?? Date.now;
  const maxWaitMs = opts.maxWaitMs ?? RESTORE_WAIT_MS;
  const refreshMs = opts.refreshMs ?? 30_000;
  const previous = await sync.readLease().catch((err: unknown) => {
    log.warn(`Could not read the backup lease (${describe(err)}); starting as if no other container were running.`);
    return null;
  });
  const handover = leaseIsLive(previous, now()) && previous!.owner !== me.owner;
  const previousAt = previous !== null && previous.owner !== me.owner && previous.state !== "stopped" ? previous.at : null;
  if (previousAt !== null && !handover)
    log.warn(`The previous container stopped refreshing the backup lease ${Math.round((now() - previousAt) / 1000)} s ago without stopping cleanly (crashed, killed or frozen).`);

  if (existsSync(dbPath)) {
    log.info("Local database already present (same container restarted); keeping it.");
    await sync.writeLease(me.owner, me.born);
    return { from: "local", handover, waited: null, complete: true, previousAt: null };
  }

  let waited: HandoverResult | null = null;
  let complete = true;
  if (handover) {
    // The outgoing container sees this within about 10 s, takes no more changes, uploads its last copy and says so.
    await sync.writeLease(me.owner, me.born, "waiting");
    log.info(`A deploy: waiting for the outgoing container's last copy before restoring (at most ${Math.round(maxWaitMs / 1000)} s).`);
    const seen: { note: Release | null } = { note: null };
    let refreshedAt = now();
    const waitFrom = now();
    waited = await waitForHandover({
      me: me.owner,
      maxMs: maxWaitMs,
      everyMs: opts.everyMs,
      now: opts.now,
      sleep: opts.sleep,
      readRelease: async () => {
        if (now() - refreshedAt >= refreshMs) {
          refreshedAt = now();
          await sync.writeLease(me.owner, me.born, "waiting").catch(() => {});
        }
        seen.note = await sync.readRelease();
        return seen.note;
      },
    });
    complete = waited === "released" && seen.note?.uploaded === true;
    const secs = Math.round((now() - waitFrom) / 1000);
    if (complete) log.info(`The outgoing container uploaded its last copy and let go after ${secs} s: restoring it.`);
    else if (waited === "released" && seen.note?.uploaded === false)
      log.error(`The outgoing container let go but could not upload its last copy: changes made to it since its previous backup are missing.`);
    else if (waited === "released") log.warn(`The outgoing container (an older build) let go without a last copy: changes made to it since its previous backup may be missing.`);
    else log.error(`No word from the outgoing container after ${secs} s: restoring the backup as it is; changes made to it since its previous backup may be missing.`);
  }

  // From here this container owns the backup: an outgoing container still finishing uploads nothing over it.
  await sync.writeLease(me.owner, me.born);
  const restored = await sync.restoreTo(dbPath);
  if (restored === "no-backup-yet") {
    if (handover) throw new Error(`Another container is running but ${sync.description} holds no backup: refusing to start from an empty database.`);
    log.info(`No backup at ${sync.description} yet; starting a new database (normal on the very first run).`);
    return { from: "first-run", handover, waited, complete, previousAt };
  }
  log.info(`Restored database from ${sync.description}.`);
  return { from: "restored", handover, waited, complete, previousAt };
}

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class BackupScheduler {
  private dirty = false;
  private owner = true;
  private debounce: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> | null = null;
  /** Set while handing over to a newer container (handOver). */
  private handingOver: Promise<void> | null = null;
  private lastDailyCopy: string | null = null;
  private status: BackupStatus = { lastSuccessAt: null, lastError: null, pendingChanges: false };
  /** When the last upload started (ms), for MIN_GAP_MS. */
  private lastStart = 0;

  constructor(
    private readonly db: EngineDb,
    private readonly sync: BackupStore,
    private readonly snapshotPath: string,
    private readonly debounceMs = 5_000,
    private readonly retryMs = 60_000,
    /** This container's id for the backup lease. */
    private readonly instanceId: string = "single",
    /**
     * Called once when a newer container takes over the backup (a deploy), with that container's lease id: let go of
     * Telegram. The "let go" note is written once this has finished and the last copy is uploaded.
     */
    private readonly onLostOwnership: (newOwner: string) => void | Promise<void> = () => {},
    /** Called when this container takes the backup back after handing it over (the newer one stopped refreshing it). */
    private readonly onRegainedOwnership: () => void = () => {},
    /** When this container started: the newest container keeps the lease (shouldHandOver). */
    private readonly born: number = Date.now(),
    /**
     * The shortest time between two uploads while changes keep coming. Every upload snapshots, reads and checksums the whole
     * database (65 MB on 7 Nov 2026) on the engine's thread; with a new alert or result every few seconds on a matchday it
     * ran up to 8 times in 3 minutes. At most once every 2 minutes now; stopping (flush) still uploads the last changes.
     */
    private readonly minGapMs = 120_000,
    /** How often to look for a newer container between the minute ticks (0 = don't). */
    private readonly watchMs = 0,
    /** The wait before trying the hand-over's last upload again (doubles each time; tests shorten it). */
    private readonly handoverRetryMs = 2_000,
  ) {}

  private watchTimer: NodeJS.Timeout | null = null;

  private get me(): { owner: string; born: number } {
    return { owner: this.instanceId, born: this.born };
  }

  /** How long until an upload may start: the debounce, or what's left of the minimum gap since the last one. */
  private waitMs(): number {
    return Math.max(this.debounceMs, this.lastStart + this.minGapMs - Date.now());
  }

  /** Checks the lease before an upload. Returns true if this container may upload. */
  private async holdLease(): Promise<boolean> {
    const lease = await this.sync.readLease();
    if (shouldHandOver(lease, this.me, Date.now())) {
      // Not awaited: an upload in flight calls this, and the hand-over waits for that upload to finish first.
      this.startHandOver(lease!.owner);
      return false;
    }
    if (this.handingOver) return false;
    if (!this.owner) {
      log.warn("The backup lease was abandoned by the newer container; this container is taking it back and takes changes again.");
      this.owner = true;
      this.db.setReadOnly(false);
      this.onRegainedOwnership();
    }
    await this.sync.writeLease(this.instanceId, this.born);
    return true;
  }

  /**
   * Looks for a newer container now: every 10 s (watchMs), so a deploy's hand-over starts within seconds instead of at
   * the next minute's tick, and on stopping. Only reads the lease; the minute tick still refreshes it and takes it back
   * if it is abandoned. Resolves once any hand-over this starts has finished.
   */
  async checkForNewer(): Promise<void> {
    if (this.owner) {
      const lease = await this.sync.readLease();
      if (this.owner && shouldHandOver(lease, this.me, Date.now())) this.startHandOver(lease!.owner);
    }
    if (this.handingOver) await this.handingOver;
  }

  private startHandOver(newOwner: string): void {
    if (!this.owner) return;
    this.owner = false;
    log.warn("A newer container holds the backup lease: this container takes no more changes, uploads its last copy and hands over.");
    this.handingOver = this.handOver(newOwner).finally(() => {
      this.handingOver = null;
    });
  }

  /**
   * A deploy's hand-over, in this order: no more changes (the database is read-only), let go of Telegram while the last
   * copy is uploaded, then the note that tells the new container it may restore. Never throws.
   */
  private async handOver(newOwner: string): Promise<void> {
    try {
      this.db.setReadOnly(true);
    } catch (err) {
      log.error(`Could not make the database read-only for the hand-over: ${describe(err)}`);
    }
    if (this.debounce) clearTimeout(this.debounce);
    const lettingGo = (async () => this.onLostOwnership(newOwner))().catch((err: unknown) => log.warn(`Letting go for the newer container failed: ${describe(err)}`));
    if (this.inFlight) await this.inFlight;
    const uploaded = await this.lastUpload(newOwner);
    await lettingGo;
    for (let attempt = 1; ; attempt++) {
      try {
        await this.sync.writeRelease(newOwner, uploaded);
        log.info(`Told the newer container it may start${uploaded ? " (last copy uploaded)" : " (without this container's last copy)"}.`);
        return;
      } catch (err) {
        if (attempt >= 3) {
          log.warn(`Couldn't tell the newer container this one has let go (it will wait the full time): ${describe(err)}`);
          return;
        }
        await sleepMs(this.handoverRetryMs * attempt);
      }
    }
  }

  /**
   * The hand-over's last upload, with every change this container took. Only while the new container is still waiting
   * for it: once it has restored, an upload from here would overwrite its backup with this older copy.
   */
  private async lastUpload(newOwner: string): Promise<boolean> {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const lease = await this.sync.readLease();
        if (!lease || lease.owner !== newOwner || lease.state !== "waiting") {
          log.error(`The newer container stopped waiting before this one's last copy was uploaded, so it is not: changes made here since ${this.status.lastSuccessAt ?? "start-up"} are not in its database.`);
          return false;
        }
        await this.snapshotAndUpload();
        this.dirty = false;
        return true;
      } catch (err) {
        this.status.lastError = describe(err);
        log.error(`The last backup before the hand-over failed (try ${attempt} of 3): ${describe(err)}`);
        if (attempt < 3) await sleepMs(this.handoverRetryMs * attempt);
      }
    }
    return false;
  }

  start(): void {
    if (this.watchMs > 0) {
      this.watchTimer = setInterval(() => void this.checkForNewer().catch(() => {}), this.watchMs);
      this.watchTimer.unref?.();
    }
    this.retryTimer = setInterval(() => {
      // Refreshes the lease every tick even with nothing to upload, so it never looks abandoned.
      if (this.dirty && this.waitMs() <= this.debounceMs) void this.runUpload();
      else void this.holdLease().catch((err) => log.error(`Could not refresh the backup lease: ${describe(err)}`));
    }, this.retryMs);
  }

  markDirty(): void {
    this.dirty = true;
    if (!this.owner) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.runUpload(), this.waitMs());
  }

  getStatus(): BackupStatus {
    return { ...this.status, pendingChanges: this.dirty };
  }

  /**
   * Uploads any outstanding changes and waits for it to finish. Call on shutdown. A newer container waiting for this
   * one's last copy gets it (the hand-over); with nobody waiting, the lease is left "stopped", so the next container
   * starts at once instead of waiting for a note from this one.
   */
  async flush(): Promise<void> {
    if (this.debounce) clearTimeout(this.debounce);
    if (this.retryTimer) clearInterval(this.retryTimer);
    if (this.watchTimer) clearInterval(this.watchTimer);
    if (this.inFlight) await this.inFlight;
    if (this.owner) {
      if (this.dirty) await this.runUpload();
      await this.checkForNewer().catch((err: unknown) => log.warn(`Could not look for a newer container on stopping: ${describe(err)}`));
    }
    if (this.handingOver) await this.handingOver;
    if (this.owner && !this.dirty) {
      await this.sync.writeLease(this.instanceId, this.born, "stopped").catch((err: unknown) => log.warn(`Could not mark the backup lease stopped: ${describe(err)}`));
    }
  }

  private runUpload(): Promise<void> {
    // One upload at a time; a change during an upload leaves `dirty` set,
    // so the debounce or retry timer picks it up afterwards.
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.uploadOnce().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async uploadOnce(): Promise<void> {
    this.dirty = false;
    this.lastStart = Date.now();
    try {
      if (!(await this.holdLease())) return;
      await this.snapshotAndUpload();
    } catch (err) {
      this.dirty = true; // try again on the next timer tick
      this.status.lastError = describe(err);
      log.error(`Backup to ${this.sync.description} failed; will retry. ${describe(err)}`);
    }
  }

  private async snapshotAndUpload(): Promise<void> {
    try {
      mkdirSync(dirname(this.snapshotPath), { recursive: true });
      if (existsSync(this.snapshotPath)) rmSync(this.snapshotPath);
      await this.db.snapshotTo(this.snapshotPath);
      // Sent straight from the file where the store can (SpacesSync.uploadFile), never all in memory; a stand-in without it
      // gets the bytes, read off the engine's thread.
      const send = async (key: string) => {
        if (this.sync.uploadFile) await this.sync.uploadFile(key, this.snapshotPath);
        else await this.sync.upload(key, await readFile(this.snapshotPath));
      };
      await send(this.sync.liveKey);

      const today = new Date().toISOString().slice(0, 10);
      if (this.lastDailyCopy !== today) {
        await send(this.sync.dailyKey(today));
        this.lastDailyCopy = today;
      }

      this.status.lastSuccessAt = new Date().toISOString();
      this.status.lastError = null;
      const { size } = await stat(this.snapshotPath);
      log.info(`Database backed up to ${this.sync.description} (${size} bytes).`);
    } finally {
      if (existsSync(this.snapshotPath)) rmSync(this.snapshotPath);
    }
  }
}

function describe(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}
