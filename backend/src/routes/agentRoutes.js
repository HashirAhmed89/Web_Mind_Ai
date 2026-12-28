const express = require('express');
const {
  getAgentArchitecture,
  startAgentWorkflow,
  approveAgentWorkflow,
  listAgentWorkflows,
  getAgentWorkflowById,
} = require('../controllers/agentController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(protect);

router.get('/architecture', getAgentArchitecture);
router.post('/workflows/run', startAgentWorkflow);
router.post('/workflows/:workflowId/approve', approveAgentWorkflow);
router.get('/workflows', listAgentWorkflows);
router.get('/workflows/:workflowId', getAgentWorkflowById);

module.exports = router;
