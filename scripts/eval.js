#!/usr/bin/env node
/**
 * Cross-lingual search evaluation harness for ZepKit.
 * Sweeps TypeSense hybrid `alpha` (0.0 = pure BM25, 1.0 = pure vector) and reports
 * Recall@1, Recall@K (default 5), MRR, and per-language/bucket breakdown.
 *
 * Usage:
 *   node scripts/eval.js
 *   STORE=S1 ALPHAS=0.2,0.3,0.5,0.7 K=5 node scripts/eval.js
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { config } from "@zepkit/common";

const __dirname = dirname(fileURLToPath(import.meta.url));
const API = process.env.API_URL || `http://localhost:${config.ports.api}`;
const STORE = process.env.STORE || "S1";
const K = Number(process.env.K || 5);
const ALPHAS = (process.env.ALPHAS || "0.0,0.3,0.5,0.7,1.0")
  .split(",")
  .map((s) => Number(s.trim()))
  .filter((n) => !Number.isNaN(n));

const queries = JSON.parse(readFileSync(join(__dirname, "eval-queries.json"), "utf8"));

function isMatch(item, spec) {
  const cats = Array.isArray(spec.expectedCategory) ? spec.expectedCategory : [spec.expectedCategory];
  if (!cats.includes(item.category)) return false;
  if (spec.titleContains && !item.title.toLowerCase().includes(spec.titleContains.toLowerCase())) return false;
  if (spec.maxPrice != null && item.price > spec.maxPrice) return false;
  return true;
}

async function runQuery(q, alpha, rerank = true) {
  const url = `${API}/search?q=${encodeURIComponent(q)}&store=${encodeURIComponent(STORE)}&alpha=${alpha}&rerank=${rerank}`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const t0 = Date.now();
      const res = await fetch(url, { headers: { Connection: "close" } });
      const ms = Date.now() - t0;
      if (!res.ok) throw new Error(`HTTP ${res.status} for "${q}"`);
      const data = await res.json();
      return { results: data.results || [], ms };
    } catch (err) {
      if (attempt === 2) throw new Error(`Failed on q="${q}" (alpha=${alpha}, rerank=${rerank}): ${err.cause?.message || err.message}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

async function evalAlpha(alpha, rerank = true) {
  let hits1 = 0;
  let hitsK = 0;
  let rrSum = 0;
  let totalMs = 0;
  const byBucket = {};
  const misses = [];

  for (const spec of queries) {
    const { results, ms } = await runQuery(spec.q, alpha, rerank);
    totalMs += ms;

    const rankIdx = results.findIndex((item) => isMatch(item, spec));
    const rank = rankIdx >= 0 ? rankIdx + 1 : null;

    if (rank === 1) hits1++;
    if (rank !== null && rank <= K) hitsK++;
    const rr = rank !== null ? 1 / rank : 0;
    rrSum += rr;

    const b = (byBucket[spec.bucket] ??= { total: 0, hitsK: 0, rrSum: 0 });
    b.total++;
    if (rank !== null && rank <= K) b.hitsK++;
    b.rrSum += rr;

    if (rank === null || rank > K) {
      misses.push({
        q: spec.q,
        bucket: spec.bucket,
        expected: spec.expectedCategory,
        rank: rank ?? "not found",
        top3: results.slice(0, 3).map((r) => `${r.title} (${r.category}, ₹${r.price})`),
      });
    }
  }

  const n = queries.length;
  return {
    alpha,
    recall1: hits1 / n,
    recallK: hitsK / n,
    mrr: rrSum / n,
    avgMs: Math.round(totalMs / n),
    byBucket,
    misses,
  };
}

const pct = (v) => `${(v * 100).toFixed(1)}%`;

(async () => {
  console.log(`\nZepKit Cross-Lingual Eval | store=${STORE} | queries=${queries.length} | K=${K}`);
  console.log(`API: ${API}\n`);

  const runs = [];
  for (const alpha of ALPHAS) {
    runs.push(await evalAlpha(alpha));
  }

  console.log("=== Alpha Sweep ===");
  console.table(
    runs.map((r) => ({
      alpha: r.alpha.toFixed(1),
      "Recall@1": pct(r.recall1),
      [`Recall@${K}`]: pct(r.recallK),
      MRR: r.mrr.toFixed(3),
      "Avg ms": r.avgMs,
    })),
  );

  const best = [...runs].sort((a, b) => b.mrr - a.mrr || b.recallK - a.recallK)[0];
  console.log(`\nBest alpha: ${best.alpha.toFixed(1)} (MRR ${best.mrr.toFixed(3)}, Recall@${K} ${pct(best.recallK)})`);

  const baseline = await evalAlpha(best.alpha, false);
  console.log(`\n=== Stage 1 Only vs Stage 2 Reranked (alpha=${best.alpha.toFixed(1)}) ===`);
  console.table([
    { stage: "Stage 1 (TypeSense only)", "Recall@1": pct(baseline.recall1), [`Recall@${K}`]: pct(baseline.recallK), MRR: baseline.mrr.toFixed(3), "Avg ms": baseline.avgMs },
    { stage: "Stage 1 + Stage 2 Rerank", "Recall@1": pct(best.recall1), [`Recall@${K}`]: pct(best.recallK), MRR: best.mrr.toFixed(3), "Avg ms": best.avgMs },
  ]);

  console.log(`\n=== Per-Bucket Breakdown (alpha=${best.alpha.toFixed(1)}) ===`);
  console.table(
    Object.entries(best.byBucket).map(([bucket, s]) => ({
      bucket,
      queries: s.total,
      [`Recall@${K}`]: pct(s.hitsK / s.total),
      MRR: (s.rrSum / s.total).toFixed(3),
    })),
  );

  if (best.misses.length > 0) {
    console.log(`\n=== Missed / Below Top-${K} (${best.misses.length} total, showing up to 10) ===`);
    for (const m of best.misses.slice(0, 10)) {
      console.log(`- [${m.bucket}] "${m.q}" (expected: ${m.expected}, rank: ${m.rank})`);
      console.log(`    top3: ${m.top3.join(" | ") || "(none)"}`);
    }
  } else {
    console.log(`\nAll ${queries.length} queries matched within Top-${K}!`);
  }
})();
