"use strict";
/* Callsheet dashboard — plain JS, no framework, no external assets.
   Data contract: src/shared/types.ts (Snapshot). Snake_case keys are also
   tolerated defensively and normalised to camelCase. */

var SNAPSHOT_URLS = ["../data/snapshot.json", "data/snapshot.json", "/data/snapshot.json"];
var REFRESH_MS = 30000;
var PIN_KEY = "callsheet.pins.v1";
var WALLET_KEY = "callsheet.wallet.v1";

var state = {
  snapshot: null,
  fetchFailed: false,
  view: "board",            // board | log | grading | watchlist | detail
  detail: null,             // {pool, seq|null, from}
  sortKey: "score", sortDir: -1,
  logFilter: "ALL",
  logShown: 50,
  boardFilter: "ALL",
  boardShown: 40,
  expanded: {},             // seq -> true (decision log)
  funnelOpen: false,
  pins: loadPins(),
  wallet: loadWallet(),
  walletMsg: ""
};

/* ---------- helpers ---------- */
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
function isNum(n) { return typeof n === "number" && isFinite(n); }
function fmtMoney(n) {
  if (!isNum(n)) return "—";
  var a = Math.abs(n), sign = n < 0 ? "-" : "";
  if (a >= 1e9) return sign + "$" + trim(a / 1e9) + "B";
  if (a >= 1e6) return sign + "$" + trim(a / 1e6) + "M";
  if (a >= 1e3) return sign + "$" + trim(a / 1e3) + "k";
  if (a >= 1) return sign + "$" + a.toFixed(a >= 100 ? 0 : 2);
  return sign + "$" + a.toFixed(2);
}
function trim(x) { return (Math.round(x * 10) / 10).toString().replace(/\.0$/, ""); }
function fmtPrice(n) {
  if (!isNum(n)) return "—";
  if (n === 0) return "$0";
  var a = Math.abs(n);
  if (a >= 1) return "$" + n.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  if (a >= 0.001) return "$" + n.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  // tiny prices: show significant digits, e.g. $0.0000123
  return "$" + expandExp(n);
}
function expandExp(n) {
  var s = n.toPrecision(3);
  if (s.indexOf("e") === -1) return s;
  var parts = s.split("e"), coef = parts[0].replace(".", "").replace("-", "");
  var exp = parseInt(parts[1], 10);
  var zeros = Math.max(0, -exp - 1);
  return (n < 0 ? "-" : "") + "0." + new Array(zeros + 1).join("0") + coef;
}
function fmtPct(n, digits) {
  if (!isNum(n)) return "—";
  var d = digits == null ? 1 : digits;
  return (n > 0 ? "+" : "") + n.toFixed(d) + "%";
}
function pctClass(n) { return !isNum(n) ? "" : n > 0 ? "pos" : n < 0 ? "neg" : ""; }
function fmtAge(min) {
  if (!isNum(min)) return "—";
  if (min < 1) return "<1m";
  if (min < 60) return Math.round(min) + "m";
  if (min < 60 * 24) {
    var h = Math.floor(min / 60), m = Math.round(min % 60);
    return m ? h + "h " + (m < 10 ? "0" : "") + m + "m" : h + "h";
  }
  var d = Math.floor(min / 1440), hh = Math.round((min % 1440) / 60);
  return hh ? d + "d " + hh + "h" : d + "d";
}
function fmtInt(n) { return isNum(n) ? Math.round(n).toLocaleString("en-US") : "—"; }
function truncHash(h, n) {
  if (!h) return "—";
  h = String(h);
  var len = n || 12;
  return h.length > len + 4 ? h.slice(0, len) + "…" + h.slice(-4) : h;
}
function truncAddr(a) {
  if (!a) return "—";
  a = String(a);
  return a.length > 13 ? a.slice(0, 6) + "…" + a.slice(-6) : a;
}
function fmtTime(iso, tz) {
  var d = new Date(iso);
  if (isNaN(d)) return "—";
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: tz, month: "short", day: "numeric",
      hour: "2-digit", minute: "2-digit", hour12: false
    }).format(d);
  } catch (e) { return d.toISOString().slice(0, 16).replace("T", " "); }
}
function agoText(iso) {
  var t = new Date(iso).getTime();
  if (isNaN(t)) return "unknown";
  var s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return s + "s ago";
  if (s < 3600) return Math.floor(s / 60) + "m " + (s % 60) + "s ago";
  if (s < 86400) return Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "m ago";
  return Math.floor(s / 86400) + "d ago";
}
var DATA_SOURCE_LABELS = {
  "coingecko-analyst": "CoinGecko API (Analyst) + Solana RPC",
  "coingecko-demo": "CoinGecko API (Demo) + Solana RPC",
  "geckoterminal-keyless": "GeckoTerminal (keyless fallback) + Solana RPC"
};
var CALL_CLASS = { WATCH: "watch", INVESTIGATE: "investigate", AVOID: "avoid" };

function badge(call) {
  if (!call || !CALL_CLASS[call]) return '<span class="badge tracking">tracking…</span>';
  return '<span class="badge ' + CALL_CLASS[call] + '">' + esc(call) + "</span>";
}
function scoreColor(score) {
  if (!isNum(score)) return "var(--faint)";
  return score >= 65 ? "var(--green)" : score >= 45 ? "var(--amber)" : "var(--red)";
}
function scoreRing(score, large) {
  if (!isNum(score)) return '<span class="score-none" title="Not scored yet">—</span>';
  var r = large ? 40 : 19, size = large ? 92 : 46, sw = large ? 7 : 4;
  var c = 2 * Math.PI * r, frac = Math.max(0, Math.min(1, score / 100));
  return '<div class="score-ring' + (large ? " large" : "") + '" role="img" aria-label="Score ' +
    Math.round(score) + ' of 100">' +
    '<svg width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + " " + size + '">' +
    '<circle class="ring-bg" cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" fill="none" stroke-width="' + sw + '"/>' +
    '<circle class="ring-fg" cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" fill="none" stroke-width="' + sw +
    '" stroke="' + scoreColor(score) + '" stroke-dasharray="' + (c * frac).toFixed(1) + " " + c.toFixed(1) + '"/></svg>' +
    '<span class="score-val">' + Math.round(score) + "</span></div>";
}
function sparkline(history, w, h) {
  w = w || 88; h = h || 28;
  var pts = (history || []).filter(function (p) { return p && isNum(p.priceUsd); });
  if (pts.length < 2) return '<span class="faint mono" style="font-size:11px">no series yet</span>';
  var vals = pts.map(function (p) { return p.priceUsd; });
  var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
  var span = max - min || Math.abs(max) || 1;
  var coords = pts.map(function (p, i) {
    var x = (i / (pts.length - 1)) * (w - 4) + 2;
    var y = h - 3 - ((p.priceUsd - min) / span) * (h - 6);
    return x.toFixed(1) + "," + y.toFixed(1);
  }).join(" ");
  var up = vals[vals.length - 1] >= vals[0];
  var col = up ? "var(--green)" : "var(--red)";
  var last = coords.split(" ").pop().split(",");
  return '<svg class="spark" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + " " + h +
    '" role="img" aria-label="Price ' + (up ? "up" : "down") + ' since first seen">' +
    '<polyline points="' + coords + '" fill="none" stroke="' + col + '" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<circle cx="' + last[0] + '" cy="' + last[1] + '" r="2.2" fill="' + col + '"/></svg>';
}
function pinSvg(filled) {
  return '<svg width="17" height="17" viewBox="0 0 24 24" fill="' + (filled ? "currentColor" : "none") +
    '" stroke="currentColor" stroke-width="1.8" aria-hidden="true">' +
    '<path d="M12 3.2l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.5l-5.2 2.7 1-5.8L3.6 9.3l5.8-.8z" stroke-linejoin="round"/></svg>';
}
function isPinned(pool) { return state.pins.some(function (p) { return p.pool === pool; }); }
function pinBtn(entry) {
  var pinned = isPinned(entry.pool);
  return '<button type="button" class="pin-btn' + (pinned ? " pinned" : "") + '" data-pin="' + esc(entry.pool) +
    '" aria-pressed="' + pinned + '" aria-label="' + (pinned ? "Unpin " : "Pin ") + esc(entry.symbol || "token") +
    ' to watchlist" title="' + (pinned ? "Unpin from watchlist" : "Pin to watchlist") + '">' + pinSvg(pinned) + "</button>";
}

/* ---------- storage ---------- */
function loadPins() {
  try { var v = JSON.parse(localStorage.getItem(PIN_KEY) || "[]"); return Array.isArray(v) ? v : []; }
  catch (e) { return []; }
}
function savePins() { try { localStorage.setItem(PIN_KEY, JSON.stringify(state.pins)); } catch (e) {} }
function loadWallet() { try { return localStorage.getItem(WALLET_KEY) || ""; } catch (e) { return ""; } }
function saveWallet() {
  try {
    if (state.wallet) localStorage.setItem(WALLET_KEY, state.wallet);
    else localStorage.removeItem(WALLET_KEY);
  } catch (e) {}
}

/* ---------- snapshot loading ---------- */
function camelize(v) {
  if (Array.isArray(v)) return v.map(camelize);
  if (v && typeof v === "object") {
    var out = {};
    Object.keys(v).forEach(function (k) {
      var ck = k.replace(/_([a-z0-9])/g, function (_, c) { return c.toUpperCase(); });
      out[ck] = camelize(v[k]);
    });
    return out;
  }
  return v;
}
function fetchSnapshot() {
  var i = 0;
  function attempt() {
    if (i >= SNAPSHOT_URLS.length) return Promise.reject(new Error("no snapshot"));
    var url = SNAPSHOT_URLS[i++];
    return fetch(url, { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    }).catch(attempt);
  }
  return attempt();
}
function refresh() {
  return fetchSnapshot().then(function (raw) {
    state.snapshot = camelize(raw);
    state.fetchFailed = false;
    render(true);
  }).catch(function () {
    state.fetchFailed = true;
    render(true); // keeps last good snapshot if we have one; empty state otherwise
  });
}

/* ---------- header ---------- */
function renderHeader() {
  var snap = state.snapshot;
  document.getElementById("mock-banner").hidden = !(snap && snap.mock);
  document.getElementById("data-source").textContent = snap
    ? (DATA_SOURCE_LABELS[snap.dataSource] || snap.dataSource || "—") : "—";
  var agentLine = document.getElementById("agent-line");
  if (snap && snap.agent) {
    agentLine.hidden = false;
    document.getElementById("agent-info").textContent =
      "v" + (snap.agent.version || "?") + " · " + fmtInt(snap.agent.polls) + " polls";
  } else agentLine.hidden = true;
  var headLine = document.getElementById("log-head-line");
  if (headLine) {
    var latest = calls()[0];
    if (snap && latest && latest.hash) {
      headLine.hidden = false;
      document.getElementById("log-head").textContent =
        "#" + fmtInt(latest.seq) + " · " + truncHash(latest.hash, 10);
      document.getElementById("log-head").title = latest.hash;
    } else headLine.hidden = true;
  }
  updateAge();
  document.querySelectorAll(".tab").forEach(function (t) {
    var active = t.dataset.view === state.view ||
      (state.view === "detail" && t.dataset.view === (state.detail && state.detail.from === "log" ? "log" : "board"));
    t.setAttribute("aria-selected", active ? "true" : "false");
  });
}
function updateAge() {
  var el = document.getElementById("snapshot-age");
  var snap = state.snapshot;
  if (!snap) {
    el.textContent = state.fetchFailed ? "no snapshot yet" : "loading…";
    el.className = state.fetchFailed ? "fetch-error" : "";
    return;
  }
  var ageMs = Date.now() - new Date(snap.generatedAt).getTime();
  el.textContent = "updated " + agoText(snap.generatedAt) +
    (state.fetchFailed ? " · refresh failed, showing last good snapshot" : "");
  el.className = ageMs > 5 * 60 * 1000 ? "stale" : "";
  el.title = snap.generatedAt || "";
}

/* ---------- lookups ---------- */
function calls() { return (state.snapshot && state.snapshot.calls) || []; }
function board() { return (state.snapshot && state.snapshot.board) || []; }
function latestCallForPool(pool) {
  var list = calls().filter(function (c) { return c.pool === pool; });
  return list.length ? list[0] : null; // calls are newest first
}
function boardForPool(pool) {
  var list = board().filter(function (b) { return b.pool === pool; });
  return list.length ? list[0] : null;
}
function latestOutcome(call) {
  var rs = (call && call.rechecks) || [];
  if (!rs.length) return null;
  return rs.slice().sort(function (a, b) { return (b.horizonH || 0) - (a.horizonH || 0); })[0];
}
function outcomeText(call) {
  var r = latestOutcome(call);
  if (!r) return "awaiting +1h recheck";
  var change = isNum(r.priceChangePctFromCall)
    ? '<span class="' + pctClass(r.priceChangePctFromCall) + '">' + fmtPct(r.priceChangePctFromCall) + "</span>"
    : "price unknown";
  return "+" + r.horizonH + "h: " + change + " · " + (r.alive ? "alive" : '<span class="neg">dead</span>');
}

/* ---------- board ---------- */
var GATE_LABELS = {
  survival: ["Survival", "pool younger than 3 min"],
  quote: ["Quote sanity", "quote token is not SOL / USDC"],
  liquidity: ["Liquidity", "reserve under $5k (or bonding-curve fallback unmet)"],
  breadth: ["Breadth", "fewer than 25 unique traders in 1h"],
  activity: ["Activity", "volume / trade count below floor"],
  expired: ["Expired", "never passed every gate within 60 min"]
};
function funnelHtml() {
  var f = state.snapshot.funnel || {};
  var gated = f.gatedOut || {};
  var gatedTotal = Object.keys(gated).reduce(function (s, k) { return s + (gated[k] || 0); }, 0);
  var html = '<section aria-label="Triage funnel"><div class="funnel">' +
    funnelCell(f.seen, "Launches seen", "cumulative since start") +
    '<div class="funnel-arrow" aria-hidden="true">→</div>' +
    funnelCell(f.tracked, "Currently tracked", "in the funnel right now") +
    '<div class="funnel-arrow" aria-hidden="true">→</div>' +
    '<div class="funnel-cell gated"><div class="funnel-num">' + fmtInt(gatedTotal) + '</div>' +
    '<div class="funnel-label">Gated out</div><div class="funnel-note">cumulative · failed a gate</div>' +
    '<button type="button" class="funnel-toggle" data-action="funnel" aria-expanded="' + state.funnelOpen + '">' +
    (state.funnelOpen ? "hide reasons ▴" : "why? per-reason ▾") + "</button></div>" +
    '<div class="funnel-arrow" aria-hidden="true">→</div>' +
    '<div class="funnel-cell called"><div class="funnel-num">' + fmtInt(f.called) + '</div>' +
    '<div class="funnel-label">Called</div><div class="funnel-note">cumulative · one call each</div></div>' +
    "</div>";
  if (state.funnelOpen) {
    var keys = Object.keys(GATE_LABELS).concat(
      Object.keys(gated).filter(function (k) { return !GATE_LABELS[k]; }));
    html += '<div class="gate-breakdown"><div class="gate-grid">' + keys.map(function (k) {
      var meta = GATE_LABELS[k] || [k, ""];
      return '<div class="gate-item"><span class="g-label">' + esc(meta[0]) +
        (meta[1] ? ' <span class="faint">— ' + esc(meta[1]) + "</span>" : "") +
        '</span><span class="g-count">' + fmtInt(gated[k] || 0) + "</span></div>";
    }).join("") +
    '<p class="gate-desc">No cherry-picking: every pool that passes all gates gets exactly one call, ' +
    "and everything filtered out is counted here with its reason.</p></div></div>";
  }
  html += '<p class="funnel-foot">Seen, gated-out and called are cumulative since the agent started; ' +
    "currently tracked is a live count, so the four numbers are not meant to add up. " +
    "The board below shows the top " + fmtInt(board().length) + " tracked pools by score.</p>";
  return html + "</section>";
}
function funnelCell(n, label, note) {
  return '<div class="funnel-cell"><div class="funnel-num">' + fmtInt(n) + '</div>' +
    '<div class="funnel-label">' + esc(label) + '</div><div class="funnel-note">' + esc(note) + "</div></div>";
}

var SORTS = {
  score: { label: "Score", get: function (b) { return isNum(b.score) ? b.score : -1; } },
  reserve: { label: "Reserve", get: function (b) { return isNum(b.reserveUsd) ? b.reserveUsd : -1; } },
  volume: { label: "Volume 1h", get: function (b) { return b.volumeH1 || 0; } },
  age: { label: "Age", get: function (b) { return b.ageMin || 0; } },
  traders: { label: "Traders 1h", get: function (b) { return b.uniqueTradersH1 || 0; } }
};

function proofStripHtml() {
  var g = (state.snapshot && state.snapshot.grading) || {};
  var buckets = [g.watch, g.investigate, g.avoid].filter(Boolean);
  var graded = buckets.reduce(function (s, b) { return s + (b.graded24h || 0); }, 0);
  var totalCalls = (state.snapshot.funnel && state.snapshot.funnel.called) || 0;
  if (!graded || !totalCalls) return "";
  var weighted = function (key) {
    var n = 0, d = 0;
    buckets.forEach(function (b) {
      if (isNum(b[key]) && b.graded24h) { n += b[key] * b.graded24h; d += b.graded24h; }
    });
    return d ? n / d : null;
  };
  var alive = weighted("alive24hPct"), dead = weighted("deadOrDown50Pct");
  var avoid = g.avoid || {};
  var cell = function (num, label, cls) {
    return '<div class="proof-cell"><div class="proof-num ' + (cls || "") + '">' + num +
      '</div><div class="proof-label">' + label + "</div></div>";
  };
  return '<section class="proof" aria-label="Track record so far">' +
    '<div class="proof-head"><span class="eyebrow">The record so far — losses included</span>' +
    '<button type="button" class="proof-link" data-goto="grading">full self-grading →</button></div>' +
    '<div class="proof-grid">' +
    cell(fmtInt(totalCalls), "hash-chained calls, timestamped when made") +
    cell(fmtInt(graded), "calls graded at +24h (n shown everywhere)") +
    cell(isNum(alive) ? alive.toFixed(1) + "%" : "—", "still alive at 24h — the rest died", "neg") +
    cell(isNum(dead) ? dead.toFixed(1) + "%" : "—", "dead or down ≥50% at 24h", "neg") +
    cell(isNum(avoid.moonedPct) ? avoid.moonedPct.toFixed(1) + "%" : "—",
      "of AVOID calls mooned anyway — published as misses (n=" + fmtInt(avoid.graded24h || 0) + ")", "pos") +
    "</div></section>";
}
function boardView() {
  var allRows = board();
  var boardCounts = { ALL: allRows.length, WATCH: 0, INVESTIGATE: 0, AVOID: 0, TRACKING: 0 };
  allRows.forEach(function (b) {
    if (b.call && boardCounts[b.call] != null) boardCounts[b.call]++;
    else boardCounts.TRACKING++;
  });
  var rows = allRows.filter(function (b) {
    return state.boardFilter === "ALL" ||
      (state.boardFilter === "TRACKING" ? !b.call : b.call === state.boardFilter);
  }).sort(function (a, b) {
    return (SORTS[state.sortKey].get(a) - SORTS[state.sortKey].get(b)) * state.sortDir;
  });
  var totalRows = rows.length;
  rows = rows.slice(0, state.boardShown);
  var head = function (key, label, cls) {
    var sorted = state.sortKey === key;
    return '<button type="button" class="' + (cls || "") + (sorted ? " sorted" : "") + '" data-sort="' + key +
      '" aria-label="Sort by ' + label + '">' + label + (sorted ? (state.sortDir === -1 ? " ↓" : " ↑") : "") + "</button>";
  };
  var html = '<div class="view-head"><h2 class="view-title">Launch board</h2></div>' +
    '<p class="view-sub">The highest-scored Solana pools the agent is tracking, with the call it made on each. ' +
    "A call is only made once a launch passes every funnel gate — until then it shows as tracking. " +
    "The full record, including every loser, is in the decision log and self-grading tabs.</p>" +
    proofStripHtml() +
    funnelHtml() +
    '<div class="toolbar"><div class="chips" role="group" aria-label="Filter board by call type">' +
    ["ALL", "WATCH", "INVESTIGATE", "AVOID", "TRACKING"].map(function (f) {
      return '<button type="button" class="chip" data-board-filter="' + f + '" aria-pressed="' +
        (state.boardFilter === f) + '">' + (f === "ALL" ? "All" : f === "TRACKING" ? "Tracking" : f) +
        '<span class="count">' + boardCounts[f] + "</span></button>";
    }).join("") + "</div>" +
    '<label class="sort-ctl">Sort <select id="sort-select" aria-label="Sort board by">' +
    Object.keys(SORTS).map(function (k) {
      return '<option value="' + k + '"' + (state.sortKey === k ? " selected" : "") + ">" + SORTS[k].label + "</option>";
    }).join("") + '</select><button type="button" class="sort-dir" data-action="sort-dir" aria-label="Toggle sort direction">' +
    (state.sortDir === -1 ? "desc ↓" : "asc ↑") + "</button></label></div>";

  if (!rows.length) {
    return html + '<div class="empty-state"><h2>' +
      (allRows.length ? "No " + esc(state.boardFilter) + " pools in the top " + allRows.length
                      : "Nothing on the board yet") + "</h2>" +
      "<p>" + (allRows.length
        ? "The board shows the top-scored tracked pools; none of them is " + esc(state.boardFilter) +
          " right now. The decision log holds every call ever made."
        : "The agent has not tracked any launches in this snapshot. New pools appear here as it polls; " +
          "calls appear only after a launch passes every gate.") + "</p></div>";
  }
  html += '<div class="board" role="table" aria-label="Tracked launches"><div class="board-head" role="row">' +
    '<span class="h-static">Token</span><span class="h-static">DEX</span>' +
    head("age", "Age") + head("score", "Score") + '<span class="h-static">Call</span>' +
    head("reserve", "Reserve") + '<span class="h-static col-fdv">FDV</span>' +
    head("volume", "Vol 1h") + head("traders", "Traders") +
    '<span class="h-static col-price">Price</span><span class="h-static">Since seen</span><span></span></div>';
  html += rows.map(function (b) {
    return '<div class="board-row" role="row" tabindex="0" data-open-pool="' + esc(b.pool) +
      '" aria-label="Open ' + esc(b.symbol || "token") + ' detail">' +
      '<div class="token-cell"><div class="token-sym">' + esc(b.symbol || "?") + '</div>' +
      '<div class="token-name">' + esc(b.name || "") + "</div></div>" +
      '<div class="dex-cell"><span class="dex-tag">' + esc(b.dex || "—") + "</span></div>" +
      '<div class="age-cell num">' + fmtAge(b.ageMin) + "</div>" +
      '<div class="score-cell">' + scoreRing(b.score) + "</div>" +
      '<div class="call-cell">' + badge(b.call) + "</div>" +
      '<div class="reserve-cell num">' + fmtMoney(b.reserveUsd) + "</div>" +
      '<div class="col-fdv num">' + fmtMoney(b.fdvUsd) + "</div>" +
      '<div class="volume-cell num">' + fmtMoney(b.volumeH1) + "</div>" +
      '<div class="traders-cell num">' + fmtInt(b.uniqueTradersH1) + "</div>" +
      '<div class="col-price num">' + fmtPrice(b.priceUsd) + "</div>" +
      '<div class="spark-cell">' + sparkline(b.priceHistory) + "</div>" +
      '<div class="mobile-stats">' +
      '<span><span class="cell-label">Age</span>' + fmtAge(b.ageMin) + "</span>" +
      '<span><span class="cell-label">Reserve</span>' + fmtMoney(b.reserveUsd) + "</span>" +
      '<span><span class="cell-label">Vol 1h</span>' + fmtMoney(b.volumeH1) + "</span>" +
      '<span><span class="cell-label">Traders</span>' + fmtInt(b.uniqueTradersH1) + "</span>" +
      '<span><span class="cell-label">Price</span>' + fmtPrice(b.priceUsd) + "</span>" +
      '<span class="dex-tag">' + esc(b.dex || "—") + "</span></div>" +
      '<div class="pin-cell">' + pinBtn(b) + "</div></div>";
  }).join("");
  html += "</div>";
  if (totalRows > rows.length) {
    html += '<div class="show-more"><span class="muted">Showing ' + rows.length + " of " + totalRows +
      ' pools</span><button type="button" class="btn secondary" data-action="board-more">Show more</button></div>';
  }
  return html;
}

/* ---------- token detail ---------- */
function authorityFlag(revoked, liveLabel) {
  if (revoked === true) return '<span class="flag-ok">revoked ✓</span>';
  if (revoked === false) return '<span class="flag-live">' + esc(liveLabel || "LIVE") + " ⚠</span>";
  return '<span class="flag-unk">unknown</span>';
}
function termsHtml(call) {
  var terms = call.terms || [];
  if (!terms.length) return '<p class="muted">No scoring terms recorded for this call.</p>';
  var html = terms.map(function (t) {
    var v = isNum(t.value) ? Math.max(0, Math.min(1, t.value)) : 0;
    var cls = t.unknown ? "unknown" : v >= 0.65 ? "high" : v >= 0.4 ? "mid" : "low";
    return '<div class="term"><div class="term-top"><span class="term-label">' + esc(t.label || t.key) +
      (t.unknown ? '<span class="unknown-tag">unknown · neutral 0.5</span>' : "") + "</span>" +
      '<span class="term-points">' + (isNum(t.points) ? t.points.toFixed(1) : "—") +
      ' <span class="of">/ ' + esc(t.weight) + " pts</span></span></div>" +
      '<div class="term-bar"><i class="' + cls + '" style="width:' + (v * 100).toFixed(1) + '%"></i></div>' +
      '<div class="term-meta"><span>Input: ' + esc(t.input || "—") +
      ' &nbsp;·&nbsp; value ' + (isNum(t.value) ? t.value.toFixed(2) : "—") + " × weight " + esc(t.weight) + "</span>" +
      (t.formula ? '<span class="formula">' + esc(t.formula) + "</span>" : "") + "</div></div>";
  }).join("");
  html += '<div class="score-total"><span>Total score</span><span><span class="big">' +
    (isNum(call.score) ? Math.round(call.score) : "—") + '</span> <span class="faint">/ 100</span></span></div>';
  return html;
}
function rechecksHtml(call) {
  var byH = {};
  (call.rechecks || []).forEach(function (r) { byH[r.horizonH] = r; });
  return '<div class="recheck-grid">' + [1, 6, 24].map(function (h) {
    var r = byH[h];
    if (!r) return '<div class="recheck pending"><div class="horizon">+' + h + 'h recheck</div>' +
      '<div class="change">pending</div><div class="state">not due / not recorded yet</div></div>';
    return '<div class="recheck"><div class="horizon">+' + h + 'h recheck</div>' +
      '<div class="change ' + pctClass(r.priceChangePctFromCall) + '">' + fmtPct(r.priceChangePctFromCall) + "</div>" +
      '<div class="state">' + (r.alive ? '<span class="pos">alive</span>' : '<span class="neg">dead</span>') +
      " · price " + fmtPrice(r.priceUsd) + " · reserve " + fmtMoney(r.reserveUsd) + "</div></div>";
  }).join("") + "</div>";
}
function detailView() {
  var d = state.detail || {};
  var call = d.seq != null
    ? calls().filter(function (c) { return c.seq === d.seq; })[0] || null
    : latestCallForPool(d.pool);
  var b = boardForPool(d.pool || (call && call.pool));
  var back = '<button type="button" class="back-btn" data-action="back">← Back to ' +
    (d.from === "log" ? "decision log" : d.from === "watchlist" ? "watchlist" : "board") + "</button>";
  if (!call && !b) {
    return back + '<div class="empty-state"><h2>Not in the current snapshot</h2>' +
      "<p>This token is no longer on the board and has no logged call in the latest snapshot. " +
      "Nothing is shown rather than stale figures presented as current.</p></div>";
  }
  var symbol = (call && call.symbol) || b.symbol || "?";
  var name = (call && call.name) || b.name || "";
  var dex = (call && call.dex) || b.dex || "—";
  var pool = (call && call.pool) || b.pool;
  var token = (call && call.token) || b.token;
  var score = call ? call.score : b.score;
  var callType = call ? call.call : b.call;
  var pinEntry = { pool: pool, token: token, symbol: symbol, name: name, dex: dex };

  var html = back + '<div class="detail-head">' + scoreRing(score, true) +
    '<div><h2 class="detail-title">' + esc(symbol) + '</h2><div class="detail-name">' + esc(name) + "</div>" +
    '<div class="detail-badges">' + badge(callType) + '<span class="dex-tag">' + esc(dex) + "</span>" +
    (call ? '<span class="seq-tag">call #' + esc(call.seq) + " · " + fmtTime(call.ts, "Asia/Tokyo") +
      ' JST · ' + fmtTime(call.ts, "UTC") + " UTC</span>" : '<span class="seq-tag">no call logged yet</span>') +
    pinBtn(pinEntry) + "</div></div>" +
    (b && b.priceHistory && b.priceHistory.length > 1
      ? '<div style="margin-left:auto;text-align:right"><div class="eyebrow">Price since first seen</div>' +
        sparkline(b.priceHistory, 220, 56) + "</div>" : "") +
    "</div>";

  var inputs = call ? (call.inputs || {}) : {};
  var price = call ? inputs.priceUsd : b.priceUsd;
  var reserve = call ? inputs.reserveUsd : b.reserveUsd;
  var fdv = call ? inputs.fdvUsd : b.fdvUsd;
  var vol = call ? inputs.volumeH1 : b.volumeH1;
  var traders = call ? inputs.uniqueTradersH1 : b.uniqueTradersH1;
  var age = call ? inputs.poolAgeMin : b.ageMin;
  var enr = inputs.enrichment || null;

  var left = "";
  if (call) {
    left += '<section class="panel"><h3>Scoring arithmetic — every term</h3>' + termsHtml(call) + "</section>";
    if ((call.overrides || []).length) {
      left += '<section class="panel"><h3>Hard-avoid overrides fired</h3><ul class="override-list">' +
        call.overrides.map(function (o) { return "<li>" + esc(o) + "</li>"; }).join("") + "</ul></section>";
    }
    left += '<section class="panel"><h3>Why this call</h3>' +
      ((call.reasons || []).length
        ? '<ul class="reason-list">' + call.reasons.map(function (r) { return "<li>" + esc(r) + "</li>"; }).join("") + "</ul>"
        : '<p class="muted">No reasons recorded.</p>') + "</section>";
    left += '<section class="panel"><h3>Recheck outcomes — graded against the call price</h3>' +
      rechecksHtml(call) + "</section>";
  } else {
    left += '<section class="panel"><h3>Still tracking — no call yet</h3>' +
      '<p class="muted" style="margin:0">This launch has not passed every funnel gate, so the agent has made ' +
      "no call on it. When (and only when) it passes, the full scoring arithmetic — every term, weight, " +
      "input figure and formula — is published here and hash-chained into the decision log.</p></section>";
  }

  var right = '<section class="panel"><h3>' + (call ? "Inputs at call time" : "Latest inputs") + "</h3>" +
    kv("Price", fmtPrice(price)) + kv("Reserve (liquidity)", isNum(reserve) ? fmtMoney(reserve) : "— (bonding curve / unreported)") +
    kv("FDV", fmtMoney(fdv)) + kv("Volume 1h", fmtMoney(vol)) +
    kv("Unique traders 1h", fmtInt(traders)) + kv("Pool age" + (call ? " at call" : ""), fmtAge(age)) + "</section>";

  right += '<section class="panel"><h3>On-chain checks</h3>';
  if (enr) {
    right += kv("Mint authority", authorityFlag(enr.mintAuthorityRevoked, "LIVE — supply can inflate")) +
      kv("Freeze authority", authorityFlag(enr.freezeAuthorityRevoked, "LIVE — wallets can be frozen")) +
      kv("Top-10 holder share", isNum(enr.top10SharePct) ? enr.top10SharePct.toFixed(1) + "%" : "unknown") +
      kv("Holders", isNum(enr.holderCount) ? fmtInt(enr.holderCount) : "unknown") +
      kv("GT trust score", isNum(enr.gtScore) ? Math.round(enr.gtScore) + " / 100" : "unknown") +
      kv("Honeypot", enr.isHoneypot === true ? '<span class="flag-live">YES ⚠</span>'
        : enr.isHoneypot === false ? '<span class="flag-ok">no</span>' : '<span class="flag-unk">unknown</span>');
    if ((enr.notes || []).length) {
      right += '<ul class="reason-list" style="margin-top:10px">' +
        enr.notes.map(function (n) { return "<li>" + esc(n) + "</li>"; }).join("") + "</ul>";
    }
  } else {
    right += '<p class="muted" style="margin:0">Authority, holder-concentration and trust checks run on ' +
      "funnel survivors at call time; none have been published for this token yet.</p>";
  }
  right += "</section>";

  if (call) {
    right += '<section class="panel"><h3>Hash chain</h3><div class="hash-block">' +
      '<span class="h-label">This entry · sha-256</span>' + esc(call.hash || "—") +
      '<span class="h-label">Previous entry</span>' + esc(call.prevHash || "—") +
      '</div><p class="muted" style="font-size:12.5px;margin:12px 0 0">Each entry hashes the previous one, ' +
      "so editing or backdating a call breaks the chain detectably.</p></section>";
  }
  right += '<section class="panel"><h3>Addresses &amp; links</h3>' +
    '<div class="addr">pool&nbsp;&nbsp;' + esc(pool || "—") + "<br>token&nbsp;" + esc(token || "—") + "</div>" +
    '<div class="ext-links">' +
    (pool ? '<a class="ext-link" target="_blank" rel="noopener noreferrer" href="https://www.geckoterminal.com/solana/pools/' +
      encodeURIComponent(pool) + '">GeckoTerminal ↗</a>' : "") +
    (token ? '<a class="ext-link" target="_blank" rel="noopener noreferrer" href="https://solscan.io/token/' +
      encodeURIComponent(token) + '">Solscan ↗</a>' : "") +
    "</div></section>";

  return html + '<div class="detail-grid"><div class="detail-col">' + left +
    '</div><div class="detail-col">' + right + "</div></div>";
}
function kv(k, v) {
  return '<div class="kv"><span class="k">' + esc(k) + '</span><span class="v">' + v + "</span></div>";
}

/* ---------- decision log ---------- */
function logView() {
  var all = calls();
  var totalCalled = (state.snapshot.funnel && state.snapshot.funnel.called) || all.length;
  var counts = { ALL: all.length, WATCH: 0, INVESTIGATE: 0, AVOID: 0 };
  all.forEach(function (c) { if (counts[c.call] != null) counts[c.call]++; });
  var html = '<div class="view-head"><h2 class="view-title">Decision log</h2></div>' +
    '<p class="view-sub">Append-only and hash-chained: every call is timestamped when made, with its ' +
    "scoring arithmetic. Entries are never edited — outcomes are appended as rechecks. " +
    (totalCalled > all.length
      ? "This page shows the latest " + fmtInt(all.length) + " of " + fmtInt(totalCalled) +
        " calls; the complete log is <code>data/decisions.jsonl</code> in the repo, verifiable with " +
        "<code>npm run verify-log</code>."
      : "") + "</p>" +
    '<div class="toolbar"><div class="chips" role="group" aria-label="Filter by call type">' +
    ["ALL", "WATCH", "INVESTIGATE", "AVOID"].map(function (f) {
      return '<button type="button" class="chip" data-filter="' + f + '" aria-pressed="' +
        (state.logFilter === f) + '">' + (f === "ALL" ? "All calls" : f) +
        '<span class="count">' + counts[f] + "</span></button>";
    }).join("") + '</div><span class="eyebrow">newest first</span></div>';

  var filtered = all.filter(function (c) { return state.logFilter === "ALL" || c.call === state.logFilter; });
  var rows = filtered.slice(0, state.logShown);
  if (!all.length) {
    return html + '<div class="empty-state"><h2>No calls yet</h2>' +
      "<p>No calls yet — the agent only logs a call when a launch passes every funnel gate. " +
      "The funnel counters on the board show what it has seen and filtered out in the meantime.</p></div>";
  }
  if (!filtered.length) {
    return html + '<div class="empty-state"><h2>No ' + esc(state.logFilter) + " calls in the latest " +
      fmtInt(all.length) + "</h2>" +
      "<p>The agent has made " + all.length + " call" + (all.length === 1 ? "" : "s") +
      " calls in this window, none of them " + esc(state.logFilter) +
      ". Older calls are in the full log file.</p></div>";
  }
  html += '<div class="log-list">' + rows.map(function (c) {
    var open = !!state.expanded[c.seq];
    var price = c.inputs ? c.inputs.priceUsd : null;
    var row = '<div class="log-entry' + (open ? " open" : "") + '">' +
      '<button type="button" class="log-row" data-expand="' + esc(c.seq) + '" aria-expanded="' + open + '">' +
      '<span class="log-time">' + fmtTime(c.ts, "Asia/Tokyo") + ' <span class="tz">JST</span><br>' +
      fmtTime(c.ts, "UTC") + ' <span class="tz">UTC</span></span>' +
      '<span class="log-sym">' + esc(c.symbol || "?") + '<span class="dex-tag">' + esc(c.dex || "—") + "</span>" +
      '<br><span class="seq-tag">#' + esc(c.seq) + " · " + esc(c.name || "") + "</span></span>" +
      '<span class="log-badge">' + badge(c.call) + "</span>" +
      '<span class="log-score num" style="color:' + scoreColor(c.score) + ';font-weight:700;font-size:17px">' +
      (isNum(c.score) ? Math.round(c.score) : "—") + "</span>" +
      '<span class="log-price num muted">' + fmtPrice(price) + '<br><span class="faint" style="font-size:11px">at call</span></span>' +
      '<span class="log-outcome">' + outcomeText(c) + "</span>" +
      '<span class="log-chev" aria-hidden="true">›</span></button>';
    if (open) {
      row += '<div class="log-detail"><div class="log-detail-grid"><div>' +
        '<div class="eyebrow" style="margin-bottom:8px">Scoring terms</div>' +
        '<table class="mini-terms">' + (c.terms || []).map(function (t) {
          return "<tr><td>" + esc(t.label || t.key) +
            (t.unknown ? '<span class="unknown-tag">unknown</span>' : "") +
            '<span class="t-input">' + esc(t.input || "") + "</span></td><td>" +
            (isNum(t.points) ? t.points.toFixed(1) : "—") + " / " + esc(t.weight) + "</td></tr>";
        }).join("") + "</table>" +
        ((c.overrides || []).length
          ? '<ul class="override-list" style="margin-top:12px">' +
            c.overrides.map(function (o) { return "<li>" + esc(o) + "</li>"; }).join("") + "</ul>" : "") +
        '</div><div><div class="eyebrow" style="margin-bottom:8px">Reasons</div>' +
        ((c.reasons || []).length
          ? '<ul class="reason-list">' + c.reasons.map(function (r) { return "<li>" + esc(r) + "</li>"; }).join("") + "</ul>"
          : '<p class="muted">No reasons recorded.</p>') +
        '<div class="eyebrow" style="margin:16px 0 6px">Hash chain</div>' +
        '<div class="hash-block">hash&nbsp;&nbsp;' + esc(truncHash(c.hash, 16)) +
        "<br>prev&nbsp;&nbsp;" + esc(truncHash(c.prevHash, 16)) + "</div>" +
        '<div class="ext-links"><button type="button" class="ext-link" data-open-seq="' + esc(c.seq) +
        '" data-open-pool="' + esc(c.pool) + '">Full detail →</button></div>' +
        "</div></div></div>";
    }
    return row + "</div>";
  }).join("") + "</div>";
  if (filtered.length > rows.length) {
    html += '<div class="show-more"><span class="muted">Showing ' + rows.length + " of " +
      filtered.length + ' calls in this window</span>' +
      '<button type="button" class="btn secondary" data-action="log-more">Show 100 more</button></div>';
  }
  return html;
}

/* ---------- self-grading ---------- */
function gradeCard(key, title, bucket) {
  var b = bucket || {};
  var graded = b.graded24h || 0;
  var metric = function (label, val, cls) {
    return '<div class="metric"><div class="m-label">' + esc(label) + '</div>' +
      (isNum(val)
        ? '<div class="m-value ' + (cls || "") + '">' + val.toFixed(1) + "%</div>"
        : '<div class="m-value none">not enough graded calls yet</div>') + "</div>";
  };
  var median = function (label, val) {
    return '<div><div class="m-label">' + esc(label) + "</div>" +
      (isNum(val)
        ? '<div class="m-value ' + pctClass(val) + '">' + fmtPct(val) + "</div>"
        : '<div class="m-value none">not graded yet</div>') + "</div>";
  };
  var moonLabel = key === "avoid"
    ? "Misses — mooned anyway (≥ +200% at 24h)"
    : "Mooned (≥ +200% at 24h)";
  return '<section class="grade-card ' + key + '"><div class="grade-head">' + badge(title) +
    '<span class="grade-sample">' + fmtInt(b.calls || 0) + " calls · n=" + fmtInt(graded) + " graded @24h</span></div>" +
    metric("Alive at 24h (reserve ≥ $500, not down ≥90%)", b.alive24hPct) +
    metric(key === "avoid" ? "Correct avoids — dead or down ≥50% at 24h" : "Dead or down ≥50% at 24h",
      b.deadOrDown50Pct) +
    metric(moonLabel, b.moonedPct) +
    '<div class="median-row">' + median("Median price +1h", b.medianChange1hPct) +
    median("Median +6h", b.medianChange6hPct) + median("Median +24h", b.medianChange24hPct) + "</div>" +
    '<p class="median-note">Nominal price only — a drained pool can quote a high price nobody can exit at. ' +
    "That is why “alive” above, not price, is the headline.</p>" +
    (graded > 0 && graded < 30
      ? '<p class="small-n">Small sample (n=' + fmtInt(graded) + ') — read as anecdote, not track record.</p>' : "") +
    (graded === 0
      ? '<p class="faint" style="font-size:12.5px;margin:10px 0 0">Percentages appear only once calls have ' +
        "actually reached their 24h recheck — a 0% here would be a measurement that was never made.</p>" : "") +
    "</section>";
}
function gradingView() {
  var g = (state.snapshot && state.snapshot.grading) || {};
  return '<div class="view-head"><h2 class="view-title">Self-grading</h2></div>' +
    '<p class="view-sub">How the agent&rsquo;s own calls actually turned out, by call type. ' +
    "Sample sizes are always shown; misses are shown, not hidden.</p>" +
    '<section class="panel paradox"><h3>Why can the median price be up while almost everything is dead?</h3>' +
    "<p>Because in the long tail, liquidity usually leaves before price admits it. A pool can be drained to " +
    "a few cents of reserve while its last quoted price is still above the call price — a number nobody " +
    "can actually sell at. Callsheet grades that as <strong>dead</strong>, not as a win: alive at 24h " +
    "requires at least $500 of reserve left and a price not down 90% or more. The medians below are " +
    "published anyway, labelled nominal, so nothing is hidden — but survival is the honest headline.</p></section>" +
    '<div class="grade-grid">' +
    gradeCard("watch", "WATCH", g.watch) +
    gradeCard("investigate", "INVESTIGATE", g.investigate) +
    gradeCard("avoid", "AVOID", g.avoid) +
    "</div>" +
    '<section class="panel methodology"><h3>Methodology — survivorship-aware grading</h3>' +
    "<p>Every call is rechecked at +1h, +6h and +24h against the exact price recorded when the call was made. " +
    "A token counts as <strong>dead</strong> if its reserve falls under $500, its price is down 90% or more from " +
    "the call price, or its pool disappears.</p>" +
    "<p><strong>Dead and rugged tokens stay in the stats.</strong> Nothing is dropped for dying, delisting, or " +
    "becoming unpriceable — that is precisely the outcome the grading exists to count. Medians are used instead " +
    "of means so one moonshot cannot launder a bucket of losers, and AVOID calls that mooned anyway are " +
    "published as misses.</p>" +
    "<p>Percentages are only shown for buckets with calls that have reached their 24h recheck, and every " +
    "bucket carries its n. Small samples are flagged as anecdotes, not track record.</p></section>";
}

/* ---------- watchlist ---------- */
function watchlistView() {
  var hasWallet = !!(window.solana || (window.phantom && window.phantom.solana));
  var html = '<div class="view-head"><h2 class="view-title">Watchlist</h2></div>' +
    '<p class="view-sub">Pin tokens from the board and see the agent&rsquo;s call on each — or the honest ' +
    "answer that it never called them.</p>" +
    '<section class="panel wallet-panel"><div><h3>Solana wallet (read-only)</h3>' +
    (state.wallet
      ? '<p>Connected as</p><p class="wallet-addr" style="margin-top:6px">' + esc(state.wallet) + "</p>" +
        '<p style="margin-top:8px">Read-only: Callsheet requested your public key only — no signatures, ' +
        "no transactions, nothing to approve. Pins are stored in this browser.</p>"
      : "<p>Connect a Solana wallet to identify your watchlist. The connection is read-only: " +
        "Callsheet asks for your public key only and will never request a signature or transaction.</p>" +
        (hasWallet ? "" : '<p style="margin-top:8px">No Solana wallet was detected in this browser ' +
          "(e.g. Phantom). You can still paste a public address manually below — pinning works either way.</p>")) +
    '</div><div class="wallet-actions">' +
    (state.wallet
      ? '<button type="button" class="btn secondary" data-action="wallet-disconnect">Disconnect wallet</button>'
      : '<button type="button" class="btn" data-action="wallet-connect">Connect Solana wallet</button>' +
        '<div class="manual-row"><input id="manual-addr" type="text" placeholder="…or paste a Solana address" ' +
        'aria-label="Solana address" autocomplete="off" spellcheck="false">' +
        '<button type="button" class="btn secondary" data-action="wallet-manual">Use address</button></div>') +
    '<div class="wallet-msg" role="status">' + esc(state.walletMsg) + "</div></div></section>";

  if (!state.pins.length) {
    return html + '<div class="empty-state"><h2>No pinned tokens yet</h2>' +
      "<p>Tap the star on any board row or token detail page to pin it here. " +
      "Pinned tokens show the agent&rsquo;s call, score and latest outcome when it has one.</p></div>";
  }
  html += '<div class="log-list">' + state.pins.map(function (p) {
    var call = latestCallForPool(p.pool);
    var b = boardForPool(p.pool);
    var known = !!(call || b);
    var score = call ? call.score : b ? b.score : null;
    var outcome = call ? outcomeText(call)
      : b ? '<span class="muted">on the board, still tracking — no call yet</span>'
      : '<span class="muted">not called by the agent</span>';
    return '<div class="watch-row' + (known ? " clickable" : "") + '"' +
      (known ? ' data-open-pool="' + esc(p.pool) + '" tabindex="0" role="button" aria-label="Open ' +
        esc(p.symbol || "token") + ' detail"' : "") + ">" +
      '<div class="token-cell"><div class="token-sym">' + esc(p.symbol || "?") + '</div>' +
      '<div class="token-name">' + esc(p.name || "") +
      (p.dex ? ' · <span class="dex-tag">' + esc(p.dex) + "</span>" : "") + "</div></div>" +
      '<div class="watch-badge">' + (call ? badge(call.call) : badge(null)) + "</div>" +
      '<div class="watch-score">' + scoreRing(score) + "</div>" +
      '<div class="watch-outcome log-outcome">' + outcome +
      (call ? '<br><span class="faint">called ' + fmtTime(call.ts, "Asia/Tokyo") + " JST · #" + esc(call.seq) + "</span>" : "") +
      "</div>" +
      '<div class="pin-cell">' + pinBtn(p) + "</div></div>";
  }).join("") + "</div>";
  return html;
}

/* ---------- render ---------- */
function render(preserveScroll) {
  renderHeader();
  var app = document.getElementById("app");
  var y = window.scrollY;
  if (!state.snapshot) {
    app.innerHTML = state.fetchFailed
      ? '<div class="empty-state"><h2>No snapshot yet</h2>' +
        "<p>No snapshot yet — start the agent with <code>npm start</code> and it will publish " +
        "<code>data/snapshot.json</code> for this dashboard. This page retries every 30 seconds. " +
        "Until then there is honestly nothing to show: no placeholder calls, no sample data.</p></div>"
      : '<div class="empty-state"><h2>Loading snapshot…</h2><p>Fetching the agent&rsquo;s latest published snapshot.</p></div>';
  } else if (state.view === "board") app.innerHTML = boardView();
  else if (state.view === "log") app.innerHTML = logView();
  else if (state.view === "grading") app.innerHTML = gradingView();
  else if (state.view === "watchlist") app.innerHTML = watchlistView();
  else if (state.view === "detail") app.innerHTML = detailView();
  if (preserveScroll) window.scrollTo(0, y);
}
function go(view) {
  state.view = view;
  render(false);
  window.scrollTo(0, 0);
}
function openDetail(pool, seq, from) {
  state.detail = { pool: pool, seq: seq != null ? seq : null, from: from || state.view };
  state.view = "detail";
  render(false);
  window.scrollTo(0, 0);
}
function togglePin(pool) {
  if (isPinned(pool)) {
    state.pins = state.pins.filter(function (p) { return p.pool !== pool; });
  } else {
    var b = boardForPool(pool), c = latestCallForPool(pool);
    var src = b || c;
    if (!src) return;
    state.pins.push({
      pool: pool, token: src.token || "", symbol: src.symbol || "?",
      name: src.name || "", dex: src.dex || "", pinnedAt: new Date().toISOString()
    });
  }
  savePins();
  render(true);
}

/* ---------- wallet ---------- */
function solanaProvider() {
  if (window.phantom && window.phantom.solana) return window.phantom.solana;
  return window.solana || null;
}
function connectWallet() {
  var provider = solanaProvider();
  if (!provider || typeof provider.connect !== "function") {
    state.walletMsg = "No Solana wallet detected — paste a public address instead.";
    render(true);
    return;
  }
  state.walletMsg = "Waiting for wallet approval (public key only)…";
  render(true);
  // Read-only connect: public key only. No signMessage / signTransaction, ever.
  provider.connect().then(function (resp) {
    var pk = (resp && resp.publicKey) || provider.publicKey;
    if (!pk) throw new Error("no public key returned");
    state.wallet = pk.toString();
    state.walletMsg = "";
    saveWallet();
    render(true);
  }).catch(function () {
    state.walletMsg = "Connection declined or failed — nothing was signed, and pinning still works.";
    render(true);
  });
}

/* ---------- events ---------- */
document.addEventListener("click", function (e) {
  var pin = e.target.closest("[data-pin]");
  if (pin) { e.stopPropagation(); togglePin(pin.dataset.pin); return; }

  var tab = e.target.closest(".tab");
  if (tab) { go(tab.dataset.view); return; }

  var sortBtn = e.target.closest("[data-sort]");
  if (sortBtn) {
    if (state.sortKey === sortBtn.dataset.sort) state.sortDir *= -1;
    else { state.sortKey = sortBtn.dataset.sort; state.sortDir = -1; }
    render(true); return;
  }
  var filter = e.target.closest("[data-filter]");
  if (filter) { state.logFilter = filter.dataset.filter; state.logShown = 50; render(true); return; }
  var boardFilter = e.target.closest("[data-board-filter]");
  if (boardFilter) { state.boardFilter = boardFilter.dataset.boardFilter; state.boardShown = 40; render(true); return; }
  var gotoBtn = e.target.closest("[data-goto]");
  if (gotoBtn) { go(gotoBtn.dataset.goto); return; }

  var expand = e.target.closest("[data-expand]");
  if (expand) {
    var seq = expand.dataset.expand;
    state.expanded[seq] = !state.expanded[seq];
    render(true); return;
  }
  var action = e.target.closest("[data-action]");
  if (action) {
    var a = action.dataset.action;
    if (a === "funnel") { state.funnelOpen = !state.funnelOpen; render(true); }
    else if (a === "log-more") { state.logShown += 100; render(true); }
    else if (a === "board-more") { state.boardShown += 40; render(true); }
    else if (a === "sort-dir") { state.sortDir *= -1; render(true); }
    else if (a === "back") go(state.detail && state.detail.from ? state.detail.from : "board");
    else if (a === "wallet-connect") connectWallet();
    else if (a === "wallet-disconnect") {
      var provider = solanaProvider();
      if (provider && typeof provider.disconnect === "function") {
        try { provider.disconnect(); } catch (err) {}
      }
      state.wallet = ""; state.walletMsg = ""; saveWallet(); render(true);
    } else if (a === "wallet-manual") {
      var input = document.getElementById("manual-addr");
      var addr = input ? input.value.trim() : "";
      if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) {
        state.wallet = addr; state.walletMsg = ""; saveWallet();
      } else {
        state.walletMsg = "That does not look like a Solana address (32–44 base58 characters).";
      }
      render(true);
    }
    return;
  }
  var seqBtn = e.target.closest("[data-open-seq]");
  if (seqBtn) {
    openDetail(seqBtn.dataset.openPool, Number(seqBtn.dataset.openSeq), "log");
    return;
  }
  var row = e.target.closest("[data-open-pool]");
  if (row) openDetail(row.dataset.openPool, null, state.view);
});
document.addEventListener("keydown", function (e) {
  if ((e.key === "Enter" || e.key === " ") && e.target.matches &&
      e.target.matches("[data-open-pool]") && !e.target.closest("button")) {
    e.preventDefault();
    openDetail(e.target.dataset.openPool, null, state.view);
  }
  if (e.key === "Enter" && e.target.id === "manual-addr") {
    var btn = document.querySelector('[data-action="wallet-manual"]');
    if (btn) btn.click();
  }
});
document.addEventListener("change", function (e) {
  if (e.target.id === "sort-select") {
    state.sortKey = e.target.value;
    render(true);
  }
});

/* ---------- init ---------- */
render(false);
refresh();
setInterval(refresh, REFRESH_MS);
setInterval(updateAge, 1000);
