import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readDecisions, verifyChain } from "./log.js";

// Recompute the decision-log hash chain. Exit 1 if history was edited.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const entries = readDecisions(join(ROOT, "data", "decisions.jsonl"));
const result = verifyChain(entries);
if (result.ok) {
  console.log(`decision log OK: ${entries.length} entries, hash chain intact`);
} else {
  console.error(`decision log BROKEN at seq ${result.atSeq}: ${result.why}`);
  process.exit(1);
}
