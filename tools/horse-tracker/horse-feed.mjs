#!/usr/bin/env node
/**
 * The Horse tracker's daily feed, run on the owner's PC by a Claude scheduled task (see README.md beside this file).
 * It replaces GoalBrew's horse import when GoalBrew is switched off, and needs nothing but Node 18 or later.
 *
 *   node horse-feed.mjs tips
 *     Signs in to the tips site with the account in .env (beside this file) and prints today's tips as JSON:
 *     {"day":"2026-12-22","tips":[{"rank":1,"horse":"...","course":"...","raceTime":"14:05","oddsText":"5/2",
 *       "odds":3.5,"betType":"win"|"ew","ewPlaces":4|null}]}
 *     On failure it prints {"error":"..."} and exits with 1.
 *
 *   node horse-feed.mjs results <bets.json>
 *     Looks up each bet in Betfair's free starting-price files (published the morning after the races) and prints
 *     {"results":[{"id":"2026-12-21-1","result":"won"|"placed"|"lost"|"unknown","bsp":5.2,"why":"..."}]}.
 *     <bets.json> holds [{"id","day","horse","course","raceTime"}]. "unknown" means not settled yet, or the horse wasn't in
 *     the files (a non-runner, or a name spelled differently): leave those for the owner to mark.
 *
 * The password is read from .env and sent only to the tips site's own sign-in form; it is never printed.
 * The sign-in and page reading are the ones GoalBrew used (apps/src/server/daily-tips.ts), and the result matching is
 * GoalBrew's too (apps/src/server/horse-bsp.ts).
 */
import { readFileSync, existsSync } from "node:fs";
import { request as httpsRequest, Agent } from "node:https";
import { request as httpRequest } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ukDay = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(d);

function loadEnv() {
  const f = join(HERE, ".env");
  if (!existsSync(f)) return;
  for (const raw of readFileSync(f, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    const k = line.slice(0, i).trim();
    if (!(k in process.env)) process.env[k] = line.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
  }
}

// --------------------------------------------------------------------------- odds

function decOdds(t) {
  t = String(t ?? "").trim().toLowerCase();
  if (/^(evs|evens|evn|ev)$/.test(t)) return 2;
  const m = /^(\d+(?:\.\d+)?)\s*[/-]\s*(\d+(?:\.\d+)?)$/.exec(t);
  if (m && +m[2] > 0) return Math.round((1 + +m[1] / +m[2]) * 1e4) / 1e4;
  if (/^\d+(\.\d+)?$/.test(t) && +t > 1) return +t;
  return null;
}

// --------------------------------------------------------------------------- reading the tips page

const ENTITIES = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', rsquo: "'", lsquo: "'", ndash: "-", mdash: "-", "#39": "'" };
const htmlText = (s) =>
  s
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#\d+|[a-z]+);/gi, (m, e) => ENTITIES[e.toLowerCase()] ?? (e.startsWith("#") ? String.fromCharCode(Number(e.slice(1))) : m))
    .replace(/\s+/g, " ")
    .trim();

// One line per selection, e.g. "NAP- 5.13 Ayr- Horse Name- 1/1 (1.5 Points Win)" or "... (0.5 Points Each-Way) *4 Places*".
const LINE_RE = /^(?:NAP|NB|Next Best|Extra)\s*[-:]\s*(\d{1,2})[.:](\d{2})\s+([^-]+?)\s*-\s*(.+?)\s*-\s*(\d{1,3}\s*\/\s*\d{1,3}|evens|evs)\b(.*)$/i;

export function readTips(html) {
  const out = [];
  for (const m of html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)) {
    const line = LINE_RE.exec(htmlText(m[1] ?? ""));
    if (!line) continue;
    const [, h, min, course, horse, odds, rest = ""] = line;
    const hour = Number(h) < 10 ? Number(h) + 12 : Number(h);
    const ew = /each[- ]?way/i.test(rest);
    const places = /(\d+)\s*places/i.exec(rest);
    const oddsText = odds.replace(/\s+/g, "").toLowerCase().replace(/^evs$/, "evens");
    out.push({
      rank: out.length + 1,
      horse: horse.trim(),
      course: course.trim(),
      raceTime: `${String(hour).padStart(2, "0")}:${min}`,
      oddsText,
      odds: decOdds(oddsText),
      betType: ew ? "ew" : "win",
      ewPlaces: ew && places ? Number(places[1]) : null,
    });
  }
  return out.slice(0, 4);
}

class Session {
  cookies = new Map();
  constructor(ignoreCertErrors) {
    this.agent = new Agent({ rejectUnauthorized: !ignoreCertErrors, keepAlive: false });
  }
  send(url, method, form) {
    const body = form ? new URLSearchParams(form).toString() : undefined;
    const headers = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "en-GB,en;q=0.9",
    };
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (body) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      headers["Content-Length"] = String(Buffer.byteLength(body));
    }
    const secure = url.protocol === "https:";
    return new Promise((resolve, reject) => {
      const req = (secure ? httpsRequest : httpRequest)(url, { method, headers, ...(secure ? { agent: this.agent } : {}), timeout: 30_000 }, (res) => {
        for (const c of res.headers["set-cookie"] ?? []) {
          const [pair] = c.split(";");
          const eq = pair.indexOf("=");
          if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
        }
        const chunks = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, location: res.headers.location ?? null, body: Buffer.concat(chunks).toString("utf8") }));
      });
      req.on("timeout", () => req.destroy(new Error("the site took too long to answer")));
      req.on("error", reject);
      if (body) req.write(body);
      req.end();
    });
  }
  async go(url, method = "GET", form) {
    let u = new URL(url);
    let r = await this.send(u, method, form);
    for (let i = 0; i < 5 && r.status >= 300 && r.status < 400 && r.location; i++) {
      u = new URL(r.location, u);
      r = await this.send(u, "GET");
    }
    return { ...r, url: u.toString() };
  }
}

async function fetchTips() {
  const loginUrl = process.env.TIPS_LOGIN_URL?.trim();
  const pageUrl = process.env.TIPS_PAGE_URL?.trim();
  const email = process.env.TIPS_EMAIL?.trim();
  const password = process.env.TIPS_PASSWORD ?? "";
  if (!loginUrl || !pageUrl || !email || !password) throw new Error("The tips account isn't set up: TIPS_LOGIN_URL, TIPS_PAGE_URL, TIPS_EMAIL and TIPS_PASSWORD go in tools/horse-tracker/.env.");
  const s = new Session(["1", "yes", "true"].includes((process.env.TIPS_IGNORE_CERT_ERRORS ?? "").trim().toLowerCase()));
  let page;
  try {
    page = await s.go(loginUrl);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/certificate|CERT_/i.test(msg)) throw new Error("The tips site's security certificate is broken (TIPS_IGNORE_CERT_ERRORS=yes in .env carries on anyway).");
    throw new Error(`Couldn't open the sign-in page: ${msg}`);
  }
  const token = /name="__RequestVerificationToken"[^>]*value="([^"]+)"/i.exec(page.body)?.[1];
  if (!token) throw new Error("The sign-in page has changed (no sign-in form found).");
  const after = await s.go(page.url, "POST", { Email: email, Password: password, __RequestVerificationToken: token, RememberMe: "false" });
  if (/type="password"/i.test(after.body) && /name="__RequestVerificationToken"/i.test(after.body)) throw new Error("Sign-in failed: the email or password was refused.");
  const tips = await s.go(pageUrl);
  if (/type="password"/i.test(tips.body)) throw new Error("Signed in, but the tips page asked to sign in again.");
  const found = readTips(tips.body);
  if (found.length === 0) throw new Error("No tips found on the tips page: they may not be up yet, or the page layout changed.");
  return found;
}

// --------------------------------------------------------------------------- results from Betfair's starting-price files

const BASE = "https://promo.betfair.com/betfairsp/prices/";

function fields(line) {
  const out = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; } else cur += c;
  }
  out.push(cur);
  return out;
}

export function parseBsp(csv) {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim());
  const head = fields(lines[0] ?? "").map((h) => h.trim().toLowerCase());
  const idx = ["menu_hint", "event_dt", "event_name", "selection_name", "win_lose", "bsp"].map((n) => head.indexOf(n));
  if (idx.some((i) => i < 0)) return [];
  const [iMenu, iAt, iRace, iHorse, iWin, iBsp] = idx;
  return lines.slice(1).map((line) => {
    const f = fields(line);
    const bsp = Number(f[iBsp]);
    return { menu: (f[iMenu] ?? "").trim(), at: (f[iAt] ?? "").trim(), race: (f[iRace] ?? "").trim(), horse: (f[iHorse] ?? "").trim(), won: f[iWin]?.trim() === "1", bsp: Number.isFinite(bsp) && bsp > 1 ? bsp : null };
  });
}

const norm = (s) => String(s ?? "").toLowerCase().replace(/&/g, " and ").replace(/\(.*?\)/g, "").replace(/^\d+\.\s*/, "").replace(/[^a-z0-9]/g, "");

function sameTime(raceTime, at) {
  const m = raceTime?.match(/(\d{1,2})[:.](\d{2})/);
  const t = at.match(/(\d{1,2}):(\d{2})$/);
  if (!m || !t) return null;
  const h = Number(m[1]);
  return [h, h + 12].map((x) => x % 24).includes(Number(t[1])) && m[2] === t[2];
}

function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** The runner a bet is: by name, then course and race time to tell two of one name apart; a small spelling slip only at the tipped course. */
export function findRunner(rows, tip) {
  let same = rows.filter((r) => norm(r.horse) === norm(tip.horse));
  if (same.length === 0 && tip.course && norm(tip.horse).length >= 6) {
    const near = rows.filter((r) => norm(r.menu).startsWith(norm(tip.course)) && editDistance(norm(r.horse), norm(tip.horse)) <= 2);
    same = near.length === 1 ? near : [];
  }
  if (same.length <= 1) return same[0] ?? null;
  const byCourse = tip.course ? same.filter((r) => norm(r.menu).startsWith(norm(tip.course))) : same;
  const pool = byCourse.length > 0 ? byCourse : same;
  const byTime = pool.filter((r) => sameTime(tip.raceTime, r.at) === true);
  return (byTime.length > 0 ? byTime : pool)[0] ?? null;
}

/** A file is named for the day AFTER its races, because it is published the morning after. */
const fileDate = (day) => {
  const next = new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return `${next.slice(8, 10)}${next.slice(5, 7)}${next.slice(0, 4)}`;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A file's text; null when Betfair says it isn't there (404); throws when Betfair stays busy (429) after a few tries. */
async function getText(url) {
  for (let attempt = 1; ; attempt++) {
    await sleep(1500);
    let res;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      if (attempt >= 4) throw new Error(`couldn't reach Betfair (${err instanceof Error ? err.message : err})`);
      await sleep(5000 * attempt);
      continue;
    }
    if (res.ok) return await res.text();
    if (res.status === 404 || res.status === 403) return null;
    if (attempt >= 4) throw new Error(`Betfair's site was busy (${res.status})`);
    await sleep(10_000 * attempt);
  }
}

async function results(bets) {
  const out = [];
  const today = ukDay();
  for (const day of [...new Set(bets.map((b) => b.day))].sort()) {
    const mine = bets.filter((b) => b.day === day);
    if (day >= today) {
      for (const b of mine) out.push({ id: b.id, result: "unknown", bsp: null, why: "races not finished: Betfair's files come out the morning after" });
      continue;
    }
    let ukWin, ireWin, ukPlace, irePlace;
    try {
      const get = async (region, kind) => {
        const t = await getText(`${BASE}dwbfprices${region}${kind}${fileDate(day)}.csv`);
        return t === null ? null : parseBsp(t);
      };
      [ukWin, ireWin, ukPlace, irePlace] = [await get("uk", "win"), await get("ire", "win"), await get("uk", "place"), await get("ire", "place")];
    } catch (err) {
      for (const b of mine) out.push({ id: b.id, result: "unknown", bsp: null, why: err instanceof Error ? err.message : String(err) });
      continue;
    }
    if (ukWin === null) {
      for (const b of mine) out.push({ id: b.id, result: "unknown", bsp: null, why: "Betfair hasn't published that day's file yet" });
      continue;
    }
    const win = [...ukWin, ...(ireWin ?? [])];
    const place = [...(ukPlace ?? []), ...(irePlace ?? [])];
    for (const b of mine) {
      const w = findRunner(win, b);
      if (!w) {
        out.push({ id: b.id, result: "unknown", bsp: null, why: "not in Betfair's files: a non-runner, or the name is spelled differently" });
        continue;
      }
      if (w.won) {
        out.push({ id: b.id, result: "won", bsp: w.bsp, why: `${w.horse}, ${w.menu} ${w.at.slice(-5)}` });
        continue;
      }
      // Lost the win market: placed or lost depends on the place market. Without one there's no telling, so leave it.
      const p = findRunner(place, b);
      if (!p) {
        out.push({ id: b.id, result: "unknown", bsp: w.bsp, why: `${w.horse}, ${w.menu} ${w.at.slice(-5)}: didn't win, and no place market to tell placed from lost` });
        continue;
      }
      out.push({ id: b.id, result: p.won ? "placed" : "lost", bsp: w.bsp, why: `${w.horse}, ${w.menu} ${w.at.slice(-5)}, ${p.won ? "placed" : "unplaced"}` });
    }
  }
  return out;
}

// --------------------------------------------------------------------------- command line

async function main() {
  loadEnv();
  const [cmd, file] = process.argv.slice(2);
  if (cmd === "tips") {
    console.log(JSON.stringify({ day: ukDay(), tips: await fetchTips() }));
  } else if (cmd === "results") {
    if (!file) throw new Error("Give the bets file: node horse-feed.mjs results bets.json");
    const bets = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    console.log(JSON.stringify({ results: await results(Array.isArray(bets) ? bets : bets.bets ?? []) }));
  } else {
    throw new Error("Use: node horse-feed.mjs tips | results <bets.json>");
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.log(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    process.exit(1);
  });
}
