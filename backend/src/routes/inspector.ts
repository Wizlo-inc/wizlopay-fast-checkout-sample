// Feed for the "Inspect" drawer (public/js/inspector.js). Sandbox only by default.

import { Router } from "express";
import { inspectorEnabled, inspectorEvents } from "../inspector";

const router = Router();

router.get("/events", (req, res) => {
  if (!inspectorEnabled()) return res.json({ enabled: false, events: [] });
  const after = Number(req.query.after) || 0;
  const subscription = typeof req.query.subscription === "string" ? req.query.subscription : undefined;
  res.json({ enabled: true, events: inspectorEvents(after, subscription) });
});

export default router;
