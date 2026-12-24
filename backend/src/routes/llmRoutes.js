const express = require('express');
const { getLlmStatus, chatWithLlm, askWebsiteQuestion } = require('../controllers/llmController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(protect);

router.get('/status', getLlmStatus);
router.post('/chat', chatWithLlm);
router.post('/qa', askWebsiteQuestion);

module.exports = router;
