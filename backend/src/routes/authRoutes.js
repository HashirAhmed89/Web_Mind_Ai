const express = require('express');
const { registerUser, loginUser, getMe } = require('../controllers/authController');
const { protect } = require('../middleware/authMiddleware');
const { createRateLimiter } = require('../middleware/securityMiddleware');

const router = express.Router();

const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: 'Too many authentication attempts. Please try again later.',
});

// Public authentication routes
router.post('/register', authLimiter, registerUser);
router.post('/login', authLimiter, loginUser);

// Protected authentication route
router.get('/me', protect, getMe);

module.exports = router;
