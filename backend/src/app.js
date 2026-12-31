const express = require('express');
const cors = require('cors');
const authRoutes = require('./routes/authRoutes');
const websiteRoutes = require('./routes/websiteRoutes');
const llmRoutes = require('./routes/llmRoutes');
const agentRoutes = require('./routes/agentRoutes');
const { notFound, errorHandler } = require('./middleware/errorMiddleware');
const {
  securityHeaders,
  sanitizeInput,
  createRateLimiter,
} = require('./middleware/securityMiddleware');

const app = express();

// Hide Express server fingerprint
app.disable('x-powered-by');

// Apply baseline HTTP security headers
app.use(securityHeaders);

// CORS configuration (never combine wildcard '*' with credentials: true)
const allowedOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter((origin) => origin && origin !== '*');

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no Origin header (e.g., Postman, curl, server-to-server)
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      const corsErr = new Error('CORS policy blocked this origin');
      corsErr.statusCode = 403;
      return callback(corsErr);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

// Body parsing middleware
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Reject NoSQL operator ($-keys) and prototype pollution keys
app.use(sanitizeInput);

// Baseline API rate limiting
const apiRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: 'Too many API requests, please try again later.',
});
app.use('/api', apiRateLimiter);

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.status(200).json({
    success: true,
    service: 'WebMind AI Backend',
    status: 'ok',
    timestamp: new Date().toISOString(),
  });
});

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/websites', websiteRoutes);
app.use('/api/llm', llmRoutes);
app.use('/api/agents', agentRoutes);

// 404 and centralized error handling
app.use(notFound);
app.use(errorHandler);

module.exports = app;
