const express = require('express');
const rateLimit = require('express-rate-limit');
const { interpret, providerConfig } = require('../services/assistantService');

const router = express.Router();

// The AI key is paid for (or quota limited) by the app owner, so cap usage.
const perClient = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  message: { success: false, message: 'Too many AI requests. Please wait a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

let day = '';
let usedToday = 0;
function takeDailyQuota() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) {
    day = today;
    usedToday = 0;
  }
  const limit = Number(process.env.AI_DAILY_LIMIT) || 500;
  if (usedToday >= limit) return false;
  usedToday += 1;
  return true;
}

router.get('/status', (req, res) => res.json({ success: true, configured: Boolean(providerConfig()) }));

router.post('/', perClient, async (req, res) => {
  const { message, history, context } = req.body || {};
  if (typeof message !== 'string' || !message.trim() || message.length > 400) {
    return res.status(400).json({ success: false, message: 'Send a message of up to 400 characters.' });
  }
  const config = providerConfig();
  if (!config) return res.json({ success: true, configured: false });
  if (!takeDailyQuota()) {
    return res.status(429).json({ success: false, message: 'The daily AI limit has been reached.' });
  }
  try {
    const result = await interpret({ message, history, context }, config);
    return res.json({ success: true, configured: true, ...result });
  } catch (err) {
    // Log the status only: provider errors can echo request details.
    console.warn('[assistant] AI request failed:', err.response?.status || err.message);
    return res.status(502).json({ success: false, message: 'The AI service is unavailable right now.' });
  }
});

module.exports = router;
