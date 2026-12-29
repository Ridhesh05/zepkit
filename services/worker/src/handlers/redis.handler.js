import { getRedis } from "@zepkit/common";

// Warm the hot cache: per-store stock/price (read via MGET in enrichHits).
export async function writeRedis(p) {
  const inv = p.inventory ?? [];
  if (inv.length === 0) return;
  const redis = getRedis();
  const pipe = redis.pipeline();
  for (const i of inv) {
    pipe.set(`store:${i.storeId}:product:${p._id}`, JSON.stringify({ stock: i.stock, price: i.price }));
  }
  await pipe.exec();
}

export async function deleteRedis(id, storeIds = []) {
  const redis = getRedis();
  const keys = storeIds.map((s) => `store:${s}:product:${id}`);
  if (keys.length) await redis.del(...keys);
}
