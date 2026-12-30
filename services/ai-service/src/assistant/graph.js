import { StateGraph, MessagesAnnotation, MemorySaver } from "@langchain/langgraph";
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
2. Use faq_rag for return, refund, delivery ETA, cancellation, or payment policy questions. Answer strictly from the retrieved policy text—never invent rules or exceptions.
3. Never invent product prices, stock, or policies. If a tool returns no match, say so honestly.`;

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

const workflow = new StateGraph(MessagesAnnotation)
  .addNode("agent", agentNode)
  .addNode("tools", new ToolNode(ASSISTANT_TOOLS))
  .addEdge("__start__", "agent")
  .addConditionalEdges("agent", shouldContinue, { tools: "tools", __end__: "__end__" })
  .addEdge("tools", "agent");

export const assistantGraph = workflow.compile({ checkpointer });
export const studioGraph = workflow.compile();

export async function chatWithAssistant({ threadId, storeId = "S1", message }) {
  const runCfg = { configurable: { thread_id: threadId, storeId }, recursionLimit: 8 };
  const result = await assistantGraph.invoke({ messages: [new HumanMessage(message)] }, runCfg);
  const msgs = result?.messages || [];

  const toolCalls = [];
  for (const m of msgs) {
    if (Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) toolCalls.push(tc.name);
    }
  }

  const lastMsg = msgs[msgs.length - 1];
  const reply = typeof lastMsg?.content === "string" ? lastMsg.content : JSON.stringify(lastMsg?.content || "");
  return {
    threadId,
    storeId,
    status: "done",
    reply,
    toolsUsed: [...new Set(toolCalls)],
  };
}
