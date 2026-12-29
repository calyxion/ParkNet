const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const app = express();

// Trust proxy is required for Render (and other reverse proxies) to work with express-rate-limit
app.set('trust proxy', 1);

// Security Middleware
app.use(helmet());

// CORS Config
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:5173',
  credentials: true
}));

// Rate Limiting (Global)
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 600, // Limit each IP to 100 requests per `window` (here, per 15 minutes)
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api', limiter);

// Auth Rate Limiting (Stricter)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  message: { success: false, message: 'Too many auth attempts from this IP, please try again after 15 minutes' }
});
app.use(['/api/v1/auth/login', '/api/v1/auth/register'], authLimiter);

// Body Parser
app.use(express.json({ limit: '20kb' }));
app.use(express.urlencoded({ extended: false, limit: '20kb' }));

// Reject MongoDB operators ($ne, $gt...) and dotted keys in request bodies
const unsafe = (v) => v && typeof v === 'object' && Object.entries(v).some(([k, x]) => k.startsWith('$') || k.includes('.') || unsafe(x));
app.use((req, res, next) => unsafe(req.body) ? res.status(400).json({ success: false, message: 'Invalid input' }) : next());

// Never leak internal error text in production
app.use((req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => json(process.env.NODE_ENV === 'production' && res.statusCode === 500 ? { success: false, message: 'Server Error' } : body);
  next();
});

// Basic Health Check Route
app.get('/api/health', (req, res) => {
  const mongoose = require('mongoose');
  const dbReady = mongoose.connection.readyState === 1;
  res.status(dbReady ? 200 : 503).json({
    success: dbReady,
    status: dbReady ? 'healthy' : 'degraded',
    database: dbReady ? 'connected' : 'disconnected',
    uptimeSec: Math.floor(process.uptime()),
    timestamp: new Date().toISOString()
  });
});

// Routes will be mounted here
app.use('/api/v1/auth', require('./routes/auth.routes'));
app.use('/api/v1/parking', require('./routes/parking.routes'));
// app.use('/api/v1/slots', require('./routes/slot.routes'));
app.use('/api/v1/bookings', require('./routes/booking.routes'));
app.use('/api/v1/qr', require('./routes/qr.routes'));
app.use('/api/v1/pricing', require('./routes/pricing.routes'));
app.use('/api/v1/slots', require('./routes/slot.routes'));
app.use('/api/v1/waitlist', require('./routes/waitlist.routes'));
app.use('/api/v1/p2p', require('./routes/p2p.routes'));
app.use('/api/v1/payments', require('./routes/payment.routes'));
app.use('/api/v1/chat', require('./routes/chat.routes'));

// Global Error Handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Server Error',
    error: {}
  });
});

module.exports = app;
