import { getDb, logger } from "@zepkit/common";

const TTL_MS = 60_000;
let cachedStats = { ts: 0, global: new Map(), byQuery: new Map(), maxGlobal: 1 };
let inflight = null;

/**
 * Load aggregated click/add popularity from MongoDB `events` (cached 60s).
 * `add` events carry 3x the weight of `click` events.
 */
async function getPopularityStats() {
  const now = Date.now();
  if (now - cachedStats.ts < TTL_MS) return cachedStats;
  if (inflight) return inflight;

  inflight = (async () => {
    try {
      const db = await Promise.race([
        getDb(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("mongo timeout")), 1500)),
      ]);
      const rows = await db
        .collection("events")
        .aggregate([
          { $match: { productId: { $exists: true, $ne: null }, type: { $in: ["click", "add"] } } },
          {
            $group: {
              _id: { productId: "$productId", query: { $toLower: { $ifNull: ["$query", ""] } } },
              score: { $sum: { $cond: [{ $eq: ["$type", "add"] }, 3, 1] } },
            },
          },
        ])
        .toArray();

      const global = new Map();
      const byQuery = new Map();
      let maxGlobal = 1;

      for (const r of rows) {
        const pid = String(r._id.productId);
        const q = r._id.query;
        const g = (global.get(pid) || 0) + r.score;
        global.set(pid, g);
        if (g > maxGlobal) maxGlobal = g;
        if (q) byQuery.set(`${q}|${pid}`, (byQuery.get(`${q}|${pid}`) || 0) + r.score);
      }

      cachedStats = { ts: Date.now(), global, byQuery, maxGlobal };
    } catch (err) {
      logger.debug("reranker stats load failed", err.message);
      cachedStats = { ...cachedStats, ts: Date.now() };
    } finally {
      inflight = null;
    }
    return cachedStats;
  })();

  return inflight;
}

/**
 * Stage 2 Reranker: re-scores Stage 1 TypeSense candidates using:
 *   1. Stage 1 hybrid rank (BM25 + bge-m3 vector position)
 *   2. In-stock availability boost (pushes out-of-stock items down)
 *   3. Exact token match boost on title/category
 *   4. Learning-to-Rank (LTR) popularity from MongoDB click/add events
 */
export async function rerankResults(results, cleanQ, statsOverride) {
  if (!results || results.length <= 1) return results;

  const stats = statsOverride ?? (await getPopularityStats());
  const qNorm = (cleanQ || "").toLowerCase().trim();
  const tokens = qNorm.split(/\s+/).filter((t) => t.length >= 2);
  const logMax = Math.log1p(stats.maxGlobal);

  const scored = results.map((item, idx) => {
    const baseScore = 1 / (1 + idx);
    const stockScore = item.inStock ? 0.35 : -0.5;

    const titleLower = (item.title || "").toLowerCase();
    const catLower = (item.category || "").toLowerCase();
    const tokenHits = tokens.filter((t) => titleLower.includes(t) || catLower.includes(t)).length;
    const tokenBoost = tokens.length ? 0.15 * (tokenHits / tokens.length) : 0;

    const gPop = stats.global.get(String(item.id)) || 0;
    const qPop = qNorm ? stats.byQuery.get(`${qNorm}|${item.id}`) || 0 : 0;
    const ltrScore = 0.2 * (Math.log1p(gPop) / logMax) + 0.25 * Math.min(1, Math.log1p(qPop) / Math.log1p(10));

    return {
      item,
      idx,
      score: baseScore + stockScore + tokenBoost + ltrScore,
    };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.map((s) => s.item);
}
