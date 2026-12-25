import { tool } from "@langchain/core/tools";
import { interrupt } from "@langchain/langgraph";
import { z } from "zod";
import { config, getDb } from "@zepkit/common";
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

export const getOrderStatusTool = tool(
  async ({ orderId }) => {
    const db = await getDb();
    const id = orderId.trim().toUpperCase();
    const order = await db.collection("orders").findOne({ _id: id });
    if (!order) {
      return JSON.stringify({
        found: false,
        message: `Order ${id} not found. Sample seeded order IDs: ORD-1001, ORD-1002, ORD-1003.`,
      });
    }
    return JSON.stringify({
      found: true,
      orderId: order._id,
      storeId: order.storeId,
      status: order.status,
      etaMinutes: order.etaMinutes,
      total: order.total,
      items: order.items,
      rider: order.rider,
    });
  },
  {
    name: "get_order_status",
    description: "Check live order status and delivery ETA from MongoDB using the order ID (e.g. ORD-1001).",
    schema: z.object({
      orderId: z.string().describe("Order ID such as ORD-1001"),
    }),
  },
);

export const addToCartTool = tool(
  async ({ productId, title, price, qty }) => {
    const decision = interrupt({
      type: "confirm_add_to_cart",
      productId,
      title,
      price,
      qty,
      message: `Confirm adding ${qty}x ${title} (₹${price * qty}) to your cart?`,
    });

    if (decision?.approved) {
      return JSON.stringify({ added: true, productId, title, price, qty });
    }
    return JSON.stringify({ added: false, cancelled: true, reason: "User declined cart addition." });
  },
  {
    name: "add_to_cart",
    description:
      "Add a product to the user's cart after confirming with the user. Always call search_products first to get the exact productId, title, and price.",
    schema: z.object({
      productId: z.string().describe("Exact product ID from search_products"),
      title: z.string().describe("Exact product title"),
      price: z.number().describe("Unit price in INR"),
      qty: z.number().int().min(1).default(1).describe("Quantity to add"),
    }),
  },
);

export const ASSISTANT_TOOLS = [searchProductsTool, faqRagTool, getOrderStatusTool, addToCartTool];
