import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Tiny static server for local judging/demo: serves dashboard/ and data/.
// The API key never reaches the browser; the dashboard only reads snapshots.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = parseInt(process.env.PORT ?? "4173", 10);
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
};

createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    if (path === "/" || path === "/dashboard" || path === "/dashboard/") {
      // Redirect (not rewrite) so the dashboard's relative asset and
      // ../data/snapshot.json paths resolve correctly.
      res.writeHead(302, { location: "/dashboard/index.html" });
      res.end();
      return;
    }
    const file = normalize(join(ROOT, path));
    if (!file.startsWith(ROOT) || file.includes("/.env")) throw new Error("forbidden");
    const body = await readFile(file);
    res.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  }
}).listen(PORT, process.env.HOST ?? "127.0.0.1", () =>
  console.log(`Callsheet dashboard at http://localhost:${PORT}`));
