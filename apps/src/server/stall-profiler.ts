/**
 * What holds the engine's one thread when it stalls. loop-delay.ts says how long the thread was held; this says by what.
 *
 * V8's sampling profiler runs inside the engine (no port is opened) at 100 samples a second and is restarted every
 * minute. Each stretch in which the thread was busy without a break for STALL_MS or more is kept with the engine
 * functions that ran through it: the outermost (the job: a timer, a page request, an alert) and the innermost (where the
 * time went). The last STALLS_KEPT are on the health page as "stalls", newest first, so they can be read without the
 * DigitalOcean logs. STALL_PROFILER=off switches it off.
 *
 * Time with no engine function on the thread is named by the package it was in ("step in better-sqlite3"), else the part
 * of Node ("processImmediate in Node timers"). A package working in small steps (better-sqlite3 copying the backup,
 * 100 pages at a time) shows as one long stretch, because the thread never goes idle between steps, though alerts and
 * page requests are still handled in between: loop-delay.ts says whether anything had to wait.
 */
import { Session } from "node:inspector";
import { log } from "./log";

/** A busy stretch this long or longer is kept. */
export const STALL_MS = 1000;
const STALLS_KEPT = 20;
/** Microseconds between samples: 100 a second, plenty to name a stall of a second or more. */
const SAMPLE_US = 10_000;
const TOP = 3;

interface CallFrame {
  functionName: string;
  url: string;
  lineNumber: number;
}
interface ProfileNode {
  id: number;
  callFrame: CallFrame;
  children?: number[];
}
/** The shape V8's Profiler.stop returns (the parts used here). Times are in microseconds. */
export interface Profile {
  nodes: ProfileNode[];
  startTime: number;
  endTime: number;
  samples: number[];
  timeDeltas: number[];
}

export interface Stall {
  /** When the busy stretch ended (wall clock, to within a few ms) and how long it lasted. */
  at: string;
  ms: number;
  /** The outermost engine functions on the thread through it, most time first: which job it was. */
  jobs: Array<{ fn: string; ms: number }>;
  /** The innermost engine functions (or the garbage collector), most time first: where the time went. */
  hotspots: Array<{ fn: string; ms: number }>;
}

/** Engine code, not Node's own or a package's. The built engine runs from dist/src. */
const isEngine = (f: CallFrame) => f.url.includes("/src/") && !f.url.includes("node_modules");
const label = (f: CallFrame) => `${f.functionName || "(anonymous)"} ${f.url.slice(f.url.lastIndexOf("/src/") + 5)}:${f.lineNumber + 1}`;
/** A package's frame named by its package, e.g. "step in better-sqlite3"; null for anything else. */
function packageLabel(f: CallFrame): string | null {
  const url = f.url.replace(/\\/g, "/");
  const at = url.lastIndexOf("/node_modules/");
  if (at < 0) return null;
  const [scope, name] = url.slice(at + 14).split("/");
  return `${f.functionName || "(anonymous)"} in ${scope?.startsWith("@") ? `${scope}/${name}` : scope}`;
}
/** Node's own frame named by its module, e.g. "processImmediate in Node timers"; null for anything else. */
function nodeLabel(f: CallFrame): string | null {
  if (!f.url.startsWith("node:")) return null;
  return `${f.functionName || "(anonymous)"} in Node ${f.url.slice(5).replace(/^internal\//, "")}`;
}
const top = (m: Map<string, number>) =>
  [...m.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP)
    .map(([fn, us]) => ({ fn, ms: Math.round(us / 1000) }));

/**
 * The busy stretches of STALL_MS or more in one profile, oldest first. `wallEndMs` is Date.now() when the profile was
 * stopped, to turn the profile's own clock into wall-clock times. Pure.
 */
export function findStalls(profile: Profile, wallEndMs: number, minMs = STALL_MS): Stall[] {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map<number, number>();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  // Each node's job and hotspot, worked out once: its outermost and innermost engine frame; without one, its package's
  // frames, then Node's own; and for V8's own entries ("(garbage collector)", "(program)") that name.
  const frames = new Map<number, { outer: string; inner: string }>();
  const framesOf = (id: number) => {
    const hit = frames.get(id);
    if (hit) return hit;
    const outer: Record<"engine" | "pkg" | "node", string | null> = { engine: null, pkg: null, node: null };
    const inner: Record<"engine" | "pkg" | "node", string | null> = { engine: null, pkg: null, node: null };
    for (let at: number | undefined = id; at !== undefined; at = parent.get(at)) {
      const f = byId.get(at)?.callFrame;
      if (!f) continue;
      const [kind, name] = isEngine(f) ? (["engine", label(f)] as const) : ([packageLabel(f) ? "pkg" : "node", packageLabel(f) ?? nodeLabel(f)] as const);
      if (!name) continue;
      inner[kind] ??= name;
      outer[kind] = name;
    }
    const leaf = byId.get(id)?.callFrame.functionName ?? "";
    const v8 = leaf.startsWith("(") ? leaf : null;
    const out = {
      outer: outer.engine ?? outer.pkg ?? outer.node ?? v8 ?? "(outside engine code)",
      inner: inner.engine ?? v8 ?? inner.pkg ?? inner.node ?? "(outside engine code)",
    };
    frames.set(id, out);
    return out;
  };

  const stalls: Stall[] = [];
  let run: { us: number; jobs: Map<string, number>; spots: Map<string, number> } | null = null;
  let t = profile.startTime;
  const close = () => {
    if (run && run.us >= minMs * 1000) {
      stalls.push({
        at: new Date(wallEndMs - (profile.endTime - t) / 1000).toISOString(),
        ms: Math.round(run.us / 1000),
        jobs: top(run.jobs),
        hotspots: top(run.spots),
      });
    }
    run = null;
  };
  for (let i = 0; i < profile.samples.length; i++) {
    const id = profile.samples[i]!;
    const dt = profile.timeDeltas[i] ?? 0;
    const name = byId.get(id)?.callFrame.functionName;
    if (name === "(idle)") {
      close();
      t += dt;
      continue;
    }
    t += dt;
    run ??= { us: 0, jobs: new Map(), spots: new Map() };
    run.us += dt;
    const { outer: job, inner: spot } = framesOf(id);
    run.jobs.set(job, (run.jobs.get(job) ?? 0) + dt);
    run.spots.set(spot, (run.spots.get(spot) ?? 0) + dt);
  }
  close();
  return stalls;
}

let stalls: Stall[] = [];
let started = false;

/** The last stalls found, newest first. */
export function recentStalls(): Stall[] {
  return stalls;
}

/** Starts the profiler (once). Never throws: if it can't start, the engine runs as before and says so in the log. */
export function startStallProfiler(everyMs = 60_000): void {
  if (started || process.env.STALL_PROFILER === "off") return;
  started = true;
  const session = new Session();
  session.connect();
  const post = <T = unknown>(method: string, params: object = {}) =>
    new Promise<T>((resolve, reject) => session.post(method, params, (err, res) => (err ? reject(err) : resolve(res as T))));
  const begin = async () => {
    await post("Profiler.enable");
    await post("Profiler.setSamplingInterval", { interval: SAMPLE_US });
    await post("Profiler.start");
  };
  void begin()
    .then(() => {
      const timer = setInterval(() => {
        void (async () => {
          try {
            const { profile } = await post<{ profile: Profile }>("Profiler.stop");
            const wallEnd = Date.now();
            await post("Profiler.start");
            const found = findStalls(profile, wallEnd);
            if (found.length === 0) return;
            stalls = [...found.reverse(), ...stalls].slice(0, STALLS_KEPT);
            for (const s of found) log.warn(`Engine thread busy ${s.ms} ms without a break: ${s.jobs.map((j) => `${j.fn} ${j.ms} ms`).join(", ")} (time spent in ${s.hotspots.map((h) => `${h.fn} ${h.ms} ms`).join(", ")}).`);
          } catch (err) {
            log.warn(`Stall profiler: ${err instanceof Error ? err.message : String(err)}`);
          }
        })();
      }, everyMs);
      timer.unref?.();
      log.info("Stall profiler on: busy stretches of a second or more are named on the health page.");
    })
    .catch((err: unknown) => log.warn(`Stall profiler could not start, so stalls stay unnamed: ${err instanceof Error ? err.message : String(err)}`));
}
