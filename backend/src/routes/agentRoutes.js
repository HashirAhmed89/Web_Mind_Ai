const express = require('express');
const {
  getAgentArchitecture,
  startAgentWorkflow,
  streamAgentWorkflow,
  approveAgentWorkflow,
  listAgentWorkflows,
  getAgentWorkflowById,
} = require('../controllers/agentController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(protect);

router.get('/architecture', getAgentArchitecture);
router.post('/workflows/run', startAgentWorkflow);
router.post('/workflows/stream', streamAgentWorkflow);
router.post('/workflows/:workflowId/approve', approveAgentWorkflow);
router.get('/workflows', listAgentWorkflows);
router.get('/workflows/:workflowId', getAgentWorkflowById);

module.exports = router;
