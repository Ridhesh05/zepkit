import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { config } from "@zepkit/common";
import { retrievePolicyDocs } from "./faqRag.js";

const API_URL = process.env.API_GATEWAY_URL || `http://localhost:${config.ports.api}`;

export const searchProductsTool = tool(
  async ({ query, maxPrice }, runtime) => {
    const storeId = runtime?.configurable?.storeId || "S1";
    const q = maxPrice ? `${query} under ${maxPrice}` : query;
    const url = `${API_URL}/search?q=${encodeURIComponent(q)}&store=${encodeURIComponent(storeId)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return JSON.stringify({ error: `Search failed (${res.status})` });
    const data = await res.json();
    const items = (data.results || []).slice(0, 5).map((p) => ({
      id: p.id,
      title: p.title,
      category: p.category,
      price: p.price,
      inStock: p.inStock,
    }));
    return JSON.stringify({ storeId, query: q, count: items.length, items });
  },
  {
    name: "search_products",
    description:
      "Search grocery products at the user's dark store using ZepKit hybrid search (supports Hindi, Hinglish, English, and price constraints).",
    schema: z.object({
      query: z.string().describe("Product search query, e.g. 'aloo', 'Aashirvaad atta', 'amul doodh'"),
      maxPrice: z.number().optional().describe("Optional maximum price in INR"),
    }),
  },
);

export const faqRagTool = tool(
  async ({ question }) => {
    const docs = await retrievePolicyDocs(question, 2);
    return JSON.stringify({
      policies: docs.map((d) => ({ title: d.title, content: d.content, score: d.score })),
    });
  },
  {
    name: "faq_rag",
    description:
      "Answer customer questions about ZepKit return policy, refund timeline, delivery ETA/fees, cancellation rules, payment methods, or missing/wrong items.",
    schema: z.object({
      question: z.string().describe("The customer's policy or FAQ question"),
    }),
  },
);

export const ASSISTANT_TOOLS = [searchProductsTool, faqRagTool];
