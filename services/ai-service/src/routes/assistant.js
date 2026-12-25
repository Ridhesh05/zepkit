import { Router } from "express";
import { chatWithAssistant, resumeAssistant } from "../assistant/graph.js";

const router = Router();

router.post("/assistant/chat", async (req, res, next) => {
  try {
    const { threadId = "default", storeId = "S1", message } = req.body ?? {};
    if (!message || !String(message).trim()) {
      return res.status(400).json({ error: "message is required" });
    }
    const out = await chatWithAssistant({
      threadId: String(threadId),
      storeId: String(storeId),
      message: String(message),
    });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

router.post("/assistant/confirm", async (req, res, next) => {
  try {
    const { threadId = "default", storeId = "S1", approved } = req.body ?? {};
    const out = await resumeAssistant({
      threadId: String(threadId),
      storeId: String(storeId),
      approved: Boolean(approved),
    });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

export default router;
