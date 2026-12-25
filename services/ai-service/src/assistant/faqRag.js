import fs from "node:fs";
import { embed } from "../lib/ollama.js";

const POLICIES = JSON.parse(fs.readFileSync(new URL("../kb/policies.json", import.meta.url), "utf8"));
let embeddedPolicies = null;

export function cosineSim(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom ? dot / denom : 0;
}

async function getEmbeddedPolicies() {
  if (embeddedPolicies) return embeddedPolicies;
  const vecs = await Promise.all(POLICIES.map((p) => embed(`${p.title}. ${p.content}`)));
  embeddedPolicies = POLICIES.map((p, i) => ({ ...p, vec: vecs[i] }));
  return embeddedPolicies;
}

/**
 * Retrieve top-K policy chunks via bge-m3 cosine similarity.
 * Falls back to keyword overlap if Ollama embed is temporarily unreachable.
 */
export async function retrievePolicyDocs(question, topK = 2) {
  try {
    const [docs, qVec] = await Promise.all([getEmbeddedPolicies(), embed(question)]);
    return docs
      .map((d) => ({ id: d.id, title: d.title, content: d.content, score: +cosineSim(qVec, d.vec).toFixed(4) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  } catch {
    const words = question.toLowerCase().split(/\s+/).filter((w) => w.length >= 3);
    return POLICIES
      .map((d) => {
        const hay = `${d.title} ${d.content}`.toLowerCase();
        const hits = words.filter((w) => hay.includes(w)).length;
        return { id: d.id, title: d.title, content: d.content, score: hits };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  }
}
