import { secretMatches } from "./secret-key";

/**
 * The read-only key the AI agents use (ops/agents, .claude/agents): Ops Watch, the Strategy Auditor and the Skeptic read
 * figures with it instead of signing in. It opens only the GET routes under /api/agent; nothing that changes a setting,
 * a stake, Live/Sim or a bet accepts it. Set AGENT_READ_KEY on the website component in DigitalOcean (Encrypted, 24+
 * characters); change it to revoke every agent at once, or remove it to switch the agent routes off.
 */
export const AGENT_KEY_HEADER = "x-agent-key";
const MIN_LENGTH = 24;

export function agentKeyValid(provided: string | null | undefined, configured = process.env.AGENT_READ_KEY): boolean {
  return secretMatches(provided, configured, MIN_LENGTH);
}

/**
 * The `since` an agent view counts from (/api/agent/strategies, /api/agent/league-returns): a date or date-time as a
 * full ISO string. Missing, empty or not a date counts from the start.
 */
export function agentSince(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
