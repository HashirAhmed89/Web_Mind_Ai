const dotenv = require('dotenv');
const mongoose = require('mongoose');

dotenv.config();

const connectDB = require('../src/config/db');
const Website = require('../src/models/Website');
const { extractWebsiteContent } = require('../src/services/extractionService');
const { processWebsiteContent } = require('../src/services/textProcessingService');
const { buildPageSplitDataset } = require('../src/services/datasetService');

const run = async () => {
  await connectDB();

  try {
    const website = await Website.findOne({ normalizedUrl: /books\.toscrape\.com/i });
    if (!website) {
      throw new Error('Books to Scrape website not found in MongoDB.');
    }

    console.log(`Found website: ${website.url} (${website._id})`);
    console.log('Step 1: Extracting up to 20 pages using Phase 3 extractionService...');
    const extractResult = await extractWebsiteContent(website._id, { maxPages: 20 });
    console.log(`Extracted ${extractResult.pages.length} pages.`);

    console.log('Step 2: Processing chunks using Phase 4 textProcessingService...');
    const processResult = await processWebsiteContent(website._id);
    console.log(`Processed ${processResult.chunks.length} chunks.`);

    console.log('Step 3: Building and validating Phase 7 dataset...');
    const result = await buildPageSplitDataset({ writeFiles: true });

    console.log('\n=== PHASE 7 DATASET SUMMARY ===');
    console.log('Total Chunks:', result.totalChunks);
    console.log('Total Source Pages:', result.totalPages);
    console.log('Total Examples:', result.totalExamples);
    console.log('Training Count:', result.trainCount);
    console.log('Validation Count:', result.validationCount);
    console.log('Test Count:', result.testCount);
    console.log('Category Counts:', JSON.stringify(result.categoryCounts, null, 2));
    console.log('Page Split Counts:', JSON.stringify(result.validation.pageCounts, null, 2));
    console.log('Validation Passed:', result.validation.valid);
    if (!result.validation.valid) {
      console.log('Validation Errors:', result.validation.errors);
    }
    console.log('Exported Files:', result.files);

    const pool = [...result.trainItems, ...result.valItems, ...result.testItems];
    const shuffled = pool.sort(() => Math.random() - 0.5).slice(0, 20);
    console.log('\n=== 20 RANDOM COMPLETE SAMPLES ===');
    shuffled.forEach((item, idx) => {
      console.log(
        JSON.stringify(
          {
            sample: idx + 1,
            category: item.category,
            sourceUrl: item.source.pageUrl,
            userPrompt: item.messages[1].content,
            assistantAnswer: item.messages[2].content,
          },
          null,
          2
        )
      );
    });
  } finally {
    await mongoose.connection.close();
  }
};

run().catch(async (err) => {
  console.error('Failed:', err);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
