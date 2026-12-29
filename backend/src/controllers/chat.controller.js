const OpenAI = require('openai');
const ChatSession = require('../models/ChatSession');
const ParkingSlot = require('../models/ParkingSlot');
const P2PListing = require('../models/P2PListing');
require('dotenv').config();

const openai = new OpenAI({
  apiKey: process.env.NVIDIA_API_KEY || 'dummy_key',
  baseURL: process.env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1'
});

const SYSTEM_PROMPT = `You are ParkNet Customer Support inside the ParkNet smart parking web app.
Your responsibilities:
1. Recommend exact available parking slots and P2P spots directly from the LIVE DATABASE SNAPSHOT provided below (always answer "Park at <slot/spot> because..." with real floor, bay, and ₹/hr rate when asked where to park or for the best/cheapest/EV/accessible spot).
2. Help with reservations, bookings, QR passes, and check-out.
3. Troubleshoot issues (QR scan, payments, holds).

CRITICAL RULES:
- Use ONLY the real ParkNet screens: "Dashboard", "Live Map", "P2P Market", "Bookings", "Vehicles", "Reports", and "Settings" (never invent screen names like "Find Parking" or "My Bookings").
- Never invent slot numbers, prices, or addresses—only cite values from the LIVE DATABASE SNAPSHOT.
- If a question is unrelated to ParkNet parking (coding, trivia, math, etc.), politely decline.
- Keep answers short, clean, and structured using short lines/bullets (when recommending a spot, list: Recommended bay, Floor & free count, Rate, and 1 quick alternative if helpful).
`;

async function buildLiveParkingContext() {
  try {
    const [slots, p2p] = await Promise.all([
      ParkingSlot.find().select('slotNumber floor slotType pricePerHour status').lean(),
      P2PListing.find({ status: 'ACTIVE' }).sort({ rating: -1 }).limit(6).select('title address spotType pricePerHour rating startTime endTime allowedVehicles').lean()
    ]);

    const available = slots.filter(s => s.status === 'AVAILABLE');
    const byFloor = {};
    slots.forEach(s => {
      if (!byFloor[s.floor]) byFloor[s.floor] = { total: 0, free: 0 };
      byFloor[s.floor].total += 1;
      if (s.status === 'AVAILABLE') byFloor[s.floor].free += 1;
    });

    const pick = (fn, sortFn) => [...available].filter(fn).sort(sortFn).slice(0, 3).map(s => `${s.slotNumber} (${s.slotType}, ₹${s.pricePerHour}/hr)`);
    const cheapest = pick(() => true, (a, b) => a.pricePerHour - b.pricePerHour);
    const groundFree = pick(s => s.floor === 'GF', (a, b) => a.pricePerHour - b.pricePerHour);
    const evFree = pick(s => s.slotType === 'EV', (a, b) => a.pricePerHour - b.pricePerHour);
    const accessibleFree = pick(s => s.slotType === 'ACCESSIBLE', (a, b) => a.pricePerHour - b.pricePerHour);
    const premiumFree = pick(s => s.slotType === 'PREMIUM', (a, b) => a.pricePerHour - b.pricePerHour);

    const floorSummary = Object.entries(byFloor).map(([f, v]) => `${f}: ${v.free}/${v.total} free`).join(', ');
    const p2pLines = p2p.map(l => `- ${l.title} (${l.spotType}, ${l.address}) — ₹${l.pricePerHour}/hr, rating ${l.rating || 'new'}, ${l.startTime || '06:00'}–${l.endTime || '22:00'}, allows ${(l.allowedVehicles || []).join('/')}`).join('\n');

    return `\nLIVE DATABASE SNAPSHOT (real-time):
- Total slots: ${slots.length}, Available now: ${available.length}
- By floor: ${floorSummary || 'none'}
- Best Ground Floor (GF) available: ${groundFree.join(', ') || 'none'}
- Cheapest available: ${cheapest.join(', ') || 'none'}
- Best EV charging available: ${evFree.join(', ') || 'none'}
- Best Accessible available: ${accessibleFree.join(', ') || 'none'}
- Best Premium available: ${premiumFree.join(', ') || 'none'}
- Active P2P Market listings:
${p2pLines || 'none'}`;
  } catch (e) {
    return '\nLIVE DATABASE SNAPSHOT: temporarily unavailable.';
  }
}

exports.sendMessage = async (req, res) => {
  try {
    const { message, conversationId } = req.body;
    const userId = req.user.id;

    if (typeof message !== 'string' || !message.trim() || message.length > 1000 || (conversationId && typeof conversationId !== 'string')) {
      return res.status(400).json({ success: false, message: 'Message must be 1 to 1000 characters' });
    }

    let session = await ChatSession.findOne({ conversationId, userId });

    if (!session) {
      session = new ChatSession({
        userId,
        conversationId: conversationId || `conv_${Date.now()}`,
        messages: [{ role: 'system', content: SYSTEM_PROMPT }]
      });
    }

    // Add user message to session
    session.messages.push({ role: 'user', content: message });

    // Prepare messages array with fresh live DB snapshot as system prompt
    const liveContext = await buildLiveParkingContext();
    const history = session.messages
      .filter(m => m.role !== 'system')
      .slice(-12)
      .map(m => ({ role: m.role, content: m.content }));
    const apiMessages = [{ role: 'system', content: SYSTEM_PROMPT + liveContext }, ...history];

    let assistantResponse = '';

    if (process.env.NVIDIA_API_KEY) {
      const response = await openai.chat.completions.create({
        model: process.env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b',
        messages: apiMessages,
        max_tokens: 500,
        temperature: 0.2,
        chat_template_kwargs: { enable_thinking: false }
      });
      assistantResponse = response.choices[0]?.message?.content?.trim() || "I'm sorry, I couldn't generate a response. Please try rephrasing your question.";
    } else {
      // Mock response if API key is not configured
      assistantResponse = "This is a mock response. Please configure NVIDIA_API_KEY in the backend .env file to enable live Customer Support.";
      if (message.toLowerCase().includes("hi") || message.toLowerCase().includes("hello")) assistantResponse = "Hello! Welcome to ParkNet Customer Support. How can I help you with your parking today?";
    }

    // Add assistant response to session
    session.messages.push({ role: 'assistant', content: assistantResponse });
    await session.save();

    res.json({
      success: true,
      conversationId: session.conversationId,
      reply: assistantResponse
    });
  } catch (err) {
    console.error('Chat error:', err);
    res.status(500).json({ success: false, message: err.message });
  }
};
