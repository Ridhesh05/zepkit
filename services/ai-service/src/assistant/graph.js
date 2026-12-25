import { StateGraph, MessagesAnnotation, MemorySaver, Command } from "@langchain/langgraph";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { ChatOllama } from "@langchain/ollama";
import { SystemMessage, HumanMessage } from "@langchain/core/messages";
import { config } from "@zepkit/common";
import { ASSISTANT_TOOLS } from "./tools.js";

const ASSISTANT_MODEL = process.env.ASSISTANT_MODEL || "qwen2.5:7b";

const SYSTEM_PROMPT = `You are ZepKit's AI Shopping Assistant for a 10-minute Indian quick-commerce grocery app.
You understand English, Hindi, and Hinglish naturally. Reply concisely in the user's language/style.

Rules:
1. Use search_products whenever the user asks for groceries, prices, or availability. If they ask for multiple items (e.g. "aloo aur atta"), call search_products for each item.
2. Use faq_rag for return, refund, delivery ETA, cancellation, or payment policy questions. Answer strictly from the retrieved policy text.
3. Use get_order_status for order tracking questions (e.g. ORD-1001).
4. Before calling add_to_cart, ALWAYS make sure you have the exact productId, title, and price from search_products.
5. Never invent product prices, stock, or order statuses.`;

function buildModel() {
  return new ChatOllama({
    model: ASSISTANT_MODEL,
    baseUrl: config.ollama.baseUrl,
    temperature: 0.1,
  }).bindTools(ASSISTANT_TOOLS);
}

async function agentNode(state) {
  const model = buildModel();
  const response = await model.invoke([new SystemMessage(SYSTEM_PROMPT), ...state.messages]);
  return { messages: [response] };
}

function shouldContinue(state) {
  const last = state.messages[state.messages.length - 1];
  return last?.tool_calls?.length ? "tools" : "__end__";
}

const checkpointer = new MemorySaver();

export const assistantGraph = new StateGraph(MessagesAnnotation)
  .addNode("agent", agentNode)
  .addNode("tools", new ToolNode(ASSISTANT_TOOLS))
  .addEdge("__start__", "agent")
  .addConditionalEdges("agent", shouldContinue, { tools: "tools", __end__: "__end__" })
  .addEdge("tools", "agent")
  .compile({ checkpointer });

function extractSummary(result, stateSnap) {
  const msgs = result?.messages || [];
  const toolCalls = [];
  const cartAdds = [];

  for (const m of msgs) {
    if (Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) toolCalls.push(tc.name);
    }
    if (m.getType?.() === "tool" && m.name === "add_to_cart") {
      try {
        const parsed = JSON.parse(m.content);
        if (parsed.added) cartAdds.push(parsed);
      } catch {
        /* ignore */
      }
    }
  }

  const interruptVal = stateSnap?.tasks?.[0]?.interrupts?.[0]?.value ?? null;
  if (interruptVal) {
    return {
      status: "interrupted",
      interrupt: interruptVal,
      toolsUsed: [...new Set(toolCalls)],
    };
  }

  const lastMsg = msgs[msgs.length - 1];
  const reply = typeof lastMsg?.content === "string" ? lastMsg.content : JSON.stringify(lastMsg?.content || "");
  return {
    status: "done",
    reply,
    toolsUsed: [...new Set(toolCalls)],
    cartAdds,
  };
}

export async function chatWithAssistant({ threadId, storeId = "S1", message }) {
  const runCfg = { configurable: { thread_id: threadId, storeId } };
  const result = await assistantGraph.invoke({ messages: [new HumanMessage(message)] }, runCfg);
  const snap = await assistantGraph.getState(runCfg);
  return { threadId, storeId, ...extractSummary(result, snap) };
}

export async function resumeAssistant({ threadId, storeId = "S1", approved }) {
  const runCfg = { configurable: { thread_id: threadId, storeId } };
  const result = await assistantGraph.invoke(new Command({ resume: { approved: !!approved } }), runCfg);
  const snap = await assistantGraph.getState(runCfg);
  return { threadId, storeId, ...extractSummary(result, snap) };
}
