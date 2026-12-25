import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePrice } from "../services/api-gateway/src/services/searchService.js";
import { rerankResults } from "../services/api-gateway/src/services/reranker.js";
import { ruleOnly, isBlocked } from "../services/ai-service/src/tagEngine.js";
import { cosineSim, retrievePolicyDocs } from "../services/ai-service/src/assistant/faqRag.js";
import { ASSISTANT_TOOLS } from "../services/ai-service/src/assistant/tools.js";

test("parsePrice extracts Hinglish and English price constraints", () => {
  assert.deepEqual(parsePrice("amul doodh 60 se kam"), { max: 60, min: null, q: "amul doodh" });
  assert.deepEqual(parsePrice("milk under 40"), { max: 40, min: null, q: "milk" });
  assert.deepEqual(parsePrice("rice above 150"), { max: null, min: 150, q: "rice" });
  assert.deepEqual(parsePrice("fresh aloo"), { max: null, min: null, q: "fresh aloo" });
});

test("rerankResults pushes in-stock items above out-of-stock items", async () => {
  const input = [
    { id: "1", title: "Amul Milk 500ml", category: "milk", inStock: false, price: 29 },
    { id: "2", title: "Mother Dairy Milk 500ml", category: "milk", inStock: true, price: 28 },
  ];
  const mockStats = { global: new Map(), byQuery: new Map(), maxGlobal: 1 };
  const out = await rerankResults(input, "milk", mockStats);
  assert.equal(out[0].id, "2");
  assert.equal(out[1].id, "1");
});

test("tagEngine generates native Bengali/Tamil tags and blocks unsafe terms", () => {
  const salt = ruleOnly("Tata Salt 1kg");
  assert.equal(salt.category, "salt");
  assert.ok(salt.flat.includes("নুন"), "salt tags should include Bengali নুন");

  const milk = ruleOnly("Amul Milk 500ml");
  assert.equal(milk.category, "milk");
  assert.ok(milk.flat.includes("பால்"), "milk tags should include Tamil பால்");

  const rice = ruleOnly("India Gate Basmati Rice 1kg");
  assert.equal(rice.category, "rice");
  assert.ok(rice.flat.includes("அரிசி"), "rice tags should include Tamil அரிசி");

  assert.equal(isBlocked("beef"), true);
  assert.equal(isBlocked("paneer"), false);
});

test("faqRag cosineSim and policy retrieval work accurately", async () => {
  assert.equal(cosineSim([1, 0], [1, 0]), 1);
  assert.equal(cosineSim([1, 0], [0, 1]), 0);
  const docs = await retrievePolicyDocs("return policy damaged milk", 2);
  assert.equal(docs.length, 2);
  assert.equal(docs[0].id, "return-policy");
});

test("assistant exposes all 4 LangGraph tools", () => {
  const names = ASSISTANT_TOOLS.map((t) => t.name).sort();
  assert.deepEqual(names, ["add_to_cart", "faq_rag", "get_order_status", "search_products"]);
});
