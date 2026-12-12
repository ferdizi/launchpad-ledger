import { PROXY_BASE } from "./config.js";
import { normalizePool, summarize } from "./pipeline/stats.mjs";

const LAUNCHPAD_COLORS = {
  "pump-fun": "#e4572e",
  pumpswap: "#8c2f1b",
  "raydium-launchlab": "#1d6fb8",
  "meteora-dbc": "#1a936f",
};
const WINDOW_SHADES = { "24h": 0.45, "7d": 0.75, "30d": 1 };
const TIER_COLORS = {
  thriving: "#1a936f",
  alive: "#7fb069",
  zombie: "#e0b458",
  dead: "#4a4238",
};
const BUCKET_COLORS = ["#4a4238", "#8a7d68", "#e0b458", "#7fb069", "#1a936f", "#0f5c44"];

const $ = (id) => document.getElementById(id);
const fmtPct = (v) => (v == null ? "—" : `${v.toFixed(v < 10 ? 1 : 0)}%`);
const fmtUsd = (v) => {
  if (v == null) return "—";
  if (Math.abs(v) >= 1000) return `$${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k`;
  return `$${Math.round(v)}`;
};
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const svgEl = (tag, attrs = {}, text = null) => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text != null) node.textContent = text;
  return node;
};

function legend(container, items) {
  for (const { color, label, opacity = 1 } of items) {
    const item = el("span");
    const swatch = el("span", null, "swatch");
    swatch.style.background = color;
    swatch.style.opacity = opacity;
    item.append(swatch, document.createTextNode(label));
    container.append(item);
  }
}

function cohortOf(data, launchpad, window) {
  return data.cohorts.find((c) => c.launchpad === launchpad && c.window === window);
}
function launchpadLabel(data, id) {
  return data.launchpads.find((l) => l.id === id)?.label ?? id;
}

/* ---------- grouped bars: alive % by launchpad x window ---------- */
function renderBars(data) {
  const W = 920, H = 420, padL = 52, padR = 16, padT = 28, padB = 64;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const maxY = Math.max(
    20,
    ...data.cohorts.map((c) => c.stats.aliveCi95.highPct ?? c.stats.alivePct ?? 0),
  );
  const yMax = Math.ceil(maxY / 10) * 10;
  const y = (v) => padT + plotH - (v / yMax) * plotH;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}` });

  for (let v = 0; v <= yMax; v += 10) {
    svg.append(svgEl("line", {
      x1: padL, x2: W - padR, y1: y(v), y2: y(v),
      stroke: v === 0 ? "#17130e" : "#d8cfba", "stroke-width": v === 0 ? 2 : 1,
    }));
    svg.append(svgEl("text", { x: padL - 8, y: y(v) + 4, "text-anchor": "end", "font-size": 12 }, `${v}%`));
  }

  const groups = data.launchpads;
  const groupW = plotW / groups.length;
  const barW = Math.min(52, (groupW - 40) / data.windows.length);
  groups.forEach((lp, gi) => {
    const groupX = padL + gi * groupW;
    data.windows.forEach((win, wi) => {
      const c = cohortOf(data, lp.id, win.id);
      if (!c) return;
      const x = groupX + (groupW - barW * data.windows.length) / 2 + wi * barW;
      const alive = c.stats.alivePct ?? 0;
      svg.append(svgEl("rect", {
        x: x + 2, y: y(alive), width: barW - 4, height: Math.max(1, y(0) - y(alive)),
        fill: LAUNCHPAD_COLORS[lp.id], opacity: WINDOW_SHADES[win.id],
      }));
      // Wilson interval whisker
      const { lowPct, highPct } = c.stats.aliveCi95;
      if (lowPct != null && highPct != null) {
        const cx = x + barW / 2;
        svg.append(svgEl("line", { x1: cx, x2: cx, y1: y(lowPct), y2: y(highPct), stroke: "#17130e", "stroke-width": 1.5 }));
        for (const v of [lowPct, highPct]) {
          svg.append(svgEl("line", { x1: cx - 5, x2: cx + 5, y1: y(v), y2: y(v), stroke: "#17130e", "stroke-width": 1.5 }));
        }
      }
      svg.append(svgEl("text", {
        x: x + barW / 2, y: y(highPct ?? alive) - 6,
        "text-anchor": "middle", "font-size": 13, "font-weight": "bold",
      }, fmtPct(alive)));
      svg.append(svgEl("text", {
        x: x + barW / 2, y: H - padB + 18,
        "text-anchor": "middle", "font-size": 11, fill: "#6b6252",
      }, `n=${c.stats.n}`));
    });
    const label = svgEl("text", {
      x: groupX + groupW / 2, y: H - padB + 40,
      "text-anchor": "middle", "font-size": 14, "font-weight": "bold",
    }, lp.label);
    svg.append(label);
  });
  $("chart-bars").replaceChildren(svg);
  legend($("legend-windows"), data.windows.map((w) => ({
    color: "#17130e", opacity: WINDOW_SHADES[w.id], label: `${w.label} old`,
  })));
}

/* ---------- survival curve ---------- */
function renderCurve(data) {
  const W = 920, H = 380, padL = 52, padR = 190, padT = 24, padB = 48;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const yMax = Math.ceil(Math.max(20, ...data.cohorts.map((c) => c.stats.alivePct ?? 0)) / 10) * 10;
  const x = (i) => padL + (i / (data.windows.length - 1)) * plotW;
  const y = (v) => padT + plotH - (v / yMax) * plotH;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}` });

  for (let v = 0; v <= yMax; v += 10) {
    svg.append(svgEl("line", {
      x1: padL, x2: padL + plotW, y1: y(v), y2: y(v),
      stroke: v === 0 ? "#17130e" : "#d8cfba", "stroke-width": v === 0 ? 2 : 1,
    }));
    svg.append(svgEl("text", { x: padL - 8, y: y(v) + 4, "text-anchor": "end", "font-size": 12 }, `${v}%`));
  }
  data.windows.forEach((win, i) => {
    svg.append(svgEl("text", {
      x: x(i), y: H - padB + 24, "text-anchor": "middle", "font-size": 13,
    }, `${win.label} old`));
  });

  for (const lp of data.launchpads) {
    const points = data.windows.map((win, i) => {
      const c = cohortOf(data, lp.id, win.id);
      return { x: x(i), y: y(c?.stats.alivePct ?? 0), v: c?.stats.alivePct };
    });
    svg.append(svgEl("polyline", {
      points: points.map((p) => `${p.x},${p.y}`).join(" "),
      fill: "none", stroke: LAUNCHPAD_COLORS[lp.id], "stroke-width": 3,
    }));
    for (const p of points) {
      svg.append(svgEl("circle", { cx: p.x, cy: p.y, r: 5, fill: LAUNCHPAD_COLORS[lp.id] }));
      svg.append(svgEl("text", {
        x: p.x, y: p.y - 12, "text-anchor": "middle", "font-size": 13, "font-weight": "bold",
      }, fmtPct(p.v)));
    }
    const last = points[points.length - 1];
    svg.append(svgEl("text", {
      x: last.x + 14, y: last.y + 4, "font-size": 13, fill: LAUNCHPAD_COLORS[lp.id],
    }, lp.label));
  }
  $("chart-curve").replaceChildren(svg);
  legend($("legend-launchpads"), data.launchpads.map((lp) => ({
    color: LAUNCHPAD_COLORS[lp.id], label: lp.label,
  })));
}

/* ---------- tier stacked bars (7d) ---------- */
function renderTiers(data) {
  const W = 920, rowH = 54, padL = 230, padR = 70, padT = 10;
  const H = padT + data.launchpads.length * rowH + 10;
  const plotW = W - padL - padR;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}` });
  data.launchpads.forEach((lp, i) => {
    const c = cohortOf(data, lp.id, "7d");
    if (!c) return;
    const yTop = padT + i * rowH;
    svg.append(svgEl("text", {
      x: padL - 12, y: yTop + 28, "text-anchor": "end", "font-size": 13, "font-weight": "bold",
    }, lp.label));
    let xCursor = padL;
    for (const tier of ["thriving", "alive", "zombie", "dead"]) {
      const pct = c.stats.tiers[tier].pct ?? 0;
      const w = (pct / 100) * plotW;
      if (w > 0) {
        svg.append(svgEl("rect", {
          x: xCursor, y: yTop + 6, width: w, height: 34, fill: TIER_COLORS[tier],
        }));
        if (w > 44) {
          svg.append(svgEl("text", {
            x: xCursor + w / 2, y: yTop + 28, "text-anchor": "middle",
            "font-size": 12, fill: tier === "zombie" ? "#17130e" : "#f7f2e7",
          }, fmtPct(pct)));
        }
      }
      xCursor += w;
    }
    svg.append(svgEl("text", {
      x: xCursor + 8, y: yTop + 28, "font-size": 11, fill: "#6b6252",
    }, `n=${c.stats.n}`));
  });
  $("chart-tiers").replaceChildren(svg);
  legend($("legend-tiers"), Object.entries(TIER_COLORS).map(([tier, color]) => ({
    color, label: tier[0].toUpperCase() + tier.slice(1),
  })));
}

/* ---------- table, buckets, survivors ---------- */
function renderTable(data) {
  const tbody = $("cohort-table").querySelector("tbody");
  for (const win of data.windows) {
    data.launchpads.forEach((lp, i) => {
      const c = cohortOf(data, lp.id, win.id);
      if (!c) return;
      const tr = el("tr", null, i === 0 ? "window-start" : null);
      const ageCell = el("td", `${win.label} (${c.ageLabel})`);
      if (c.widened) ageCell.append(el("span", " widened", "widened"));
      const size = c.cohortSizeEstimate ?? {};
      const sizeText = size.exact != null
        ? `${size.exact} (all)`
        : size.between
          ? `${size.between[0]}–${size.between[1]}`
          : size.atLeast != null
            ? `≥${size.atLeast}`
            : "—";
      const cells = [
        el("td", lp.label),
        ageCell,
        el("td", String(c.stats.n), "num"),
        el("td", sizeText, "num"),
        el("td", fmtPct(c.stats.alivePct), "num"),
        el("td", `${fmtPct(c.stats.aliveCi95.lowPct)}–${fmtPct(c.stats.aliveCi95.highPct)}`, "num"),
        el("td", fmtPct(c.stats.reserveOnlyPct), "num"),
        el("td", fmtPct(c.stats.anyTradePct), "num"),
        el("td", fmtUsd(c.stats.medianReserveUsd), "num"),
        el("td", fmtUsd(c.stats.medianVolumeH24Usd), "num"),
      ];
      tr.append(...cells);
      tbody.append(tr);
    });
  }
}

function renderBucketsAndSurvivors(data) {
  const bucketsBox = $("buckets");
  for (const lp of data.launchpads) {
    const c = cohortOf(data, lp.id, "7d");
    if (!c) continue;
    const row = el("div", null, "bucket-row");
    row.append(el("span", lp.label));
    const bar = el("div", null, "bucket-bar");
    c.stats.buckets.forEach((b, i) => {
      const seg = el("div", null, "bucket-seg");
      seg.style.width = `${b.pct ?? 0}%`;
      seg.style.background = BUCKET_COLORS[i];
      seg.title = `${b.label}: ${b.count} pools (${fmtPct(b.pct)})`;
      bar.append(seg);
    });
    row.append(bar);
    bucketsBox.append(row);
  }
  const bucketLegend = el("div", null, "legend");
  legend(bucketLegend, ["$0", "$0–100", "$100–1k", "$1k–10k", "$10k–100k", "$100k+"]
    .map((label, i) => ({ color: BUCKET_COLORS[i], label: `reserve ${label}` })));
  bucketsBox.append(bucketLegend);

  const survivorsBox = $("top-survivors");
  for (const lp of data.launchpads) {
    const c = cohortOf(data, lp.id, "7d");
    if (!c) continue;
    const card = el("div", null, "survivor-card");
    card.append(el("h4", `${lp.label} — deepest pools`));
    const list = el("ol");
    for (const s of c.stats.topSurvivors) {
      const item = el("li");
      item.append(
        el("strong", s.name),
        document.createTextNode(` — ${fmtUsd(s.reserveUsd)} reserve, ${fmtUsd(s.volumeH24Usd)} 24h vol`),
      );
      if (s.address) item.append(el("div", s.address, "addr mono"));
      list.append(item);
    }
    card.append(list);
    survivorsBox.append(card);
  }
}

/* ---------- headline, key numbers, share, methodology ---------- */
function renderLead(data) {
  const overall7 = data.overall.find((o) => o.window === "7d");
  const overall30 = data.overall.find((o) => o.window === "30d");
  const pump7 = cohortOf(data, "pump-fun", "7d");
  const swap7 = cohortOf(data, "pumpswap", "7d");
  const dead7 = Math.round(100 - (overall7?.stats.alivePct ?? 0));

  const headline = $("headline");
  headline.replaceChildren(
    document.createTextNode("Only "),
    el("span", fmtPct(overall7?.stats.alivePct), "big"),
    document.createTextNode(" of launchpad tokens are still alive after a week"),
  );
  $("standfirst").textContent =
    `Across ${overall7?.stats.n ?? 0} sampled pools created about 7 days ago on ` +
    `Pump.fun, PumpSwap, Raydium LaunchLab and Meteora DBC, only ` +
    `${fmtPct(overall7?.stats.alivePct)} still hold at least $1,000 of liquidity ` +
    `and trade like it. The rest are zombies or gone. Dead pools are included ` +
    `in the denominator — that is the point.`;

  const fetched = new Date(data.fetchedAt);
  $("dateline").textContent =
    `Sampled ${fetched.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;

  const cards = [
    [fmtPct(overall7?.stats.alivePct), `alive after ~7 days, all launchpads sampled (n=${overall7?.stats.n})`],
    [fmtPct(pump7?.stats.alivePct), `Pump.fun bonding-curve pools alive at 7 days (n=${pump7?.stats.n})`],
    [fmtPct(swap7?.stats.alivePct), `PumpSwap graduated pools alive 7 days after graduation (n=${swap7?.stats.n})`],
    [fmtPct(overall30?.stats.alivePct), `alive after ~30 days (n=${overall30?.stats.n}; older cohorts may be index-pruned — see caveats)`],
  ];
  const box = $("key-numbers");
  for (const [value, label] of cards) {
    const card = el("div", null, "key-number");
    card.append(el("div", value, "value"), el("div", label, "label"));
    box.append(card);
  }

  const lines = data.launchpads.map((lp) => {
    const c = cohortOf(data, lp.id, "7d");
    return `• ${lp.label}: ${fmtPct(c?.stats.alivePct)} alive at 7 days (n=${c?.stats.n}, window ${c?.ageLabel})`;
  });
  $("share-text").value =
    `Only ${fmtPct(overall7?.stats.alivePct)} of Solana launchpad tokens are still alive after a week (${dead7}% dead or zombie).\n` +
    lines.join("\n") +
    `\nAlive = ≥$1k reserve + ≥$100 24h volume + ≥10 trades/24h. ` +
    `Sampled ${fetched.toISOString().slice(0, 10)}, dead pools included. ` +
    `Data by CoinGecko. The Launchpad Ledger: ${location.href}`;
}

function renderMethodology(data) {
  const box = $("methodology-body");
  box.append(el("p", data.methodology.aliveDefinition));
  box.append(el("p", data.methodology.sampling));
  const list = el("ul");
  for (const caveat of data.methodology.caveats) list.append(el("li", caveat));
  box.append(list);
  const notes = el("ul");
  for (const lp of data.launchpads) {
    const item = el("li");
    item.append(el("strong", `${lp.label}: `), document.createTextNode(lp.note));
    notes.append(item);
  }
  box.append(el("p", "Per-launchpad notes:"), notes);
}

/* ---------- live refresh ---------- */
function setupLive(data) {
  const proxyInput = $("proxy-base");
  const keyInput = $("own-key");
  proxyInput.value = localStorage.getItem("ledger.proxyBase") || PROXY_BASE || "";
  keyInput.value = localStorage.getItem("ledger.cgKey") || "";

  $("clear-key").addEventListener("click", () => {
    localStorage.removeItem("ledger.proxyBase");
    localStorage.removeItem("ledger.cgKey");
    proxyInput.value = PROXY_BASE || "";
    keyInput.value = "";
    $("live-status").textContent = "Saved key/proxy forgotten.";
  });

  // A preconfigured proxy (config.js) means live is the default: run the
  // refresh once on load. The labelled snapshot above stays as fallback.
  if (proxyInput.value.trim()) {
    $("live-status").textContent = "Live proxy configured — fetching a fresh sample…";
    setTimeout(() => $("refresh-live").click(), 0);
  }

  $("refresh-live").addEventListener("click", async () => {
    const proxy = proxyInput.value.trim().replace(/\/$/, "");
    const key = keyInput.value.trim();
    const status = $("live-status");
    const results = $("live-results");
    if (!proxy && !key) {
      status.textContent = "Add a proxy base URL or your own CoinGecko key first.";
      return;
    }
    if (proxy) localStorage.setItem("ledger.proxyBase", proxy);
    if (key) localStorage.setItem("ledger.cgKey", key);
    const button = $("refresh-live");
    button.disabled = true;
    results.replaceChildren();
    try {
      const rows = [];
      for (const lp of data.launchpads) {
        status.textContent = `Fetching ${lp.label}…`;
        const pools = [];
        for (const page of [1, 10]) {
          const path =
            `onchain/pools/megafilter?networks=solana&dexes=${lp.id}` +
            `&pool_created_hour_min=168&pool_created_hour_max=192` +
            `&sort=pool_created_at_desc&page=${page}`;
          const res = proxy
            ? await fetch(`${proxy}/cg/${path}`)
            : await fetch(`https://pro-api.coingecko.com/api/v3/${path}`, {
                headers: { "x-cg-pro-api-key": key },
              });
          if (res.status === 429) throw new Error("CoinGecko rate limit (429). Wait and try again; no retries were made.");
          if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${lp.label} page ${page}`);
          const json = await res.json();
          pools.push(...(json.data ?? []).map(normalizePool));
        }
        const deduped = [...new Map(pools.map((p) => [p.address ?? p.name, p])).values()];
        rows.push({ label: lp.label, stats: summarize(deduped) });
      }
      const table = el("table");
      const head = el("tr");
      for (const h of ["Launchpad (live, 7–8 days old)", "n", "Alive %", "Reserve-only %", "Median reserve"]) {
        head.append(el("th", h));
      }
      table.append(head);
      for (const row of rows) {
        const tr = el("tr");
        tr.append(
          el("td", row.label),
          el("td", String(row.stats.n), "num"),
          el("td", fmtPct(row.stats.alivePct), "num"),
          el("td", fmtPct(row.stats.reserveOnlyPct), "num"),
          el("td", fmtUsd(row.stats.medianReserveUsd), "num"),
        );
        table.append(tr);
      }
      const wrap = el("div", null, "table-wrap");
      wrap.append(table);
      results.append(
        el("p", `Live sample fetched ${new Date().toLocaleTimeString()} — smaller than the snapshot, pages 1 and 10 only. Data by CoinGecko.`),
        wrap,
      );
      status.textContent = "Done.";
    } catch (err) {
      status.textContent = `Live refresh failed: ${err.message}`;
    } finally {
      button.disabled = false;
    }
  });
}

async function main() {
  let data;
  try {
    const res = await fetch("data/survival.json");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch (err) {
    $("headline").textContent = "Dataset failed to load";
    $("standfirst").textContent =
      `Could not load data/survival.json (${err.message}). ` +
      `Run node pipeline/sample.mjs to generate it, then serve this folder over HTTP.`;
    return;
  }
  renderLead(data);
  renderBars(data);
  renderCurve(data);
  renderTiers(data);
  renderTable(data);
  renderBucketsAndSurvivors(data);
  renderMethodology(data);
  setupLive(data);

  $("copy-share").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("share-text").value);
      $("copy-status").textContent = "Copied.";
    } catch {
      $("share-text").select();
      $("copy-status").textContent = "Select and copy manually.";
    }
  });
}

main();
