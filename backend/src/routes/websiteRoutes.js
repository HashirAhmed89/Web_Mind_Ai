const express = require('express');
const {
  createWebsite,
  getUserWebsites,
  getWebsiteById,
  deleteWebsite,
} = require('../controllers/websiteController');
const {
  extractWebsite,
  getWebsiteContent,
} = require('../controllers/extractionController');
const {
  processWebsite,
  getWebsiteChunks,
} = require('../controllers/processingController');
const {
  embedWebsite,
  getWebsiteEmbeddingStatus,
  searchWebsiteChunks,
  askWebsite,
} = require('../controllers/embeddingController');
const {
  generateWebsiteDataset,
  adaptWebsiteModel,
  evaluateWebsiteModels,
} = require('../controllers/datasetController');
const {
  startCrawl,
  getCrawlProgress,
  retryFailedPages,
  getStructuredRecords,
} = require('../controllers/crawlController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

// Protect all website management & extraction routes
router.use(protect);

router.route('/').post(createWebsite).get(getUserWebsites);
router.route('/:id').get(getWebsiteById).delete(deleteWebsite);
router.post('/:id/extract', extractWebsite);
router.get('/:id/content', getWebsiteContent);
router.post('/:id/crawl', startCrawl);
router.get('/:id/progress', getCrawlProgress);
router.post('/:id/retry-failed', retryFailedPages);
router.get('/:id/structured', getStructuredRecords);
router.post('/:id/process', processWebsite);
router.get('/:id/chunks', getWebsiteChunks);
router.post('/:id/embed', embedWebsite);
router.get('/:id/embeddings', getWebsiteEmbeddingStatus);
router.post('/:id/search', searchWebsiteChunks);
router.post('/:id/ask', askWebsite);
router.post('/:id/dataset', generateWebsiteDataset);
router.post('/:id/adapt', adaptWebsiteModel);
router.post('/:id/evaluate', evaluateWebsiteModels);

module.exports = router;
