import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { Decision, Recheck } from "../shared/types.js";

// Append-only, hash-chained decision log. Each entry carries the SHA-256 of the
// previous entry, so editing history breaks the chain and `verify-log` catches it.

export const GENESIS_HASH = "0".repeat(64);

function canonical(entry: Omit<Decision, "hash">): string {
  // Stable key order: JSON.stringify with sorted keys, recursively.
  const sort = (v: any): any =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])]))
        : v;
  return JSON.stringify(sort(entry));
}

export function hashEntry(entry: Omit<Decision, "hash">): string {
  return createHash("sha256").update(entry.prevHash + canonical(entry)).digest("hex");
}

export function readDecisions(path: string): Decision[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Decision);
}

export function readRechecks(path: string): Recheck[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Recheck);
}

export class DecisionLog {
  private path: string;
  private lastHash: string;
  private nextSeq: number;

  constructor(path: string) {
    this.path = path;
    const existing = readDecisions(path);
    const check = verifyChain(existing);
    if (!check.ok) throw new Error(`decision log chain broken at seq ${check.atSeq}: ${check.why}`);
    this.lastHash = existing.length ? existing[existing.length - 1].hash : GENESIS_HASH;
    this.nextSeq = existing.length ? existing[existing.length - 1].seq + 1 : 1;
  }

  append(entry: Omit<Decision, "seq" | "prevHash" | "hash">): Decision {
    const withChain: Omit<Decision, "hash"> = {
      ...entry,
      seq: this.nextSeq,
      prevHash: this.lastHash,
    };
    const full: Decision = { ...withChain, hash: hashEntry(withChain) };
    appendFileSync(this.path, JSON.stringify(full) + "\n");
    this.lastHash = full.hash;
    this.nextSeq++;
    return full;
  }
}

export function appendRecheck(path: string, recheck: Recheck): void {
  appendFileSync(path, JSON.stringify(recheck) + "\n");
}

export function verifyChain(entries: Decision[]): { ok: true } | { ok: false; atSeq: number; why: string } {
  let prev = GENESIS_HASH;
  let lastTs = "";
  for (const e of entries) {
    if (e.prevHash !== prev) return { ok: false, atSeq: e.seq, why: "prevHash does not match previous entry hash" };
    const { hash, ...rest } = e;
    if (hashEntry(rest) !== hash) return { ok: false, atSeq: e.seq, why: "entry hash mismatch (content edited?)" };
    if (e.ts < lastTs) return { ok: false, atSeq: e.seq, why: "timestamps out of order" };
    prev = hash;
    lastTs = e.ts;
  }
  return { ok: true };
}
