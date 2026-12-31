const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const app = require('./app');
const connectDB = require('./config/db');
const { validateLlmConfig } = require('./services/llmService');
const { recoverInterruptedJobs } = require('./services/crawlJobService');

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  try {
    await connectDB();
    await recoverInterruptedJobs();
    const llmValidation = validateLlmConfig();
    if (!llmValidation.valid) {
      llmValidation.warnings.forEach((warning) => {
        console.warn(`[ConfigWarning] ${warning}`);
      });
    } else {
      console.log(`[LLM] Active provider: ${llmValidation.provider} (model: ${llmValidation.model})`);
    }
    app.listen(PORT, () => {
      console.log(`WebMind AI server running in ${process.env.NODE_ENV || 'development'} mode on port ${PORT}`);
    });
  } catch (error) {
    console.error(`Failed to start server: ${error.message}`);
    process.exit(1);
  }
};

startServer();
