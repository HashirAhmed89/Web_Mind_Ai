const dotenv = require('dotenv');
const mongoose = require('mongoose');

dotenv.config();

const connectDB = require('../src/config/db');
const { buildPageSplitDataset } = require('../src/services/datasetService');

const run = async () => {
  await connectDB();
  try {
    const result = await buildPageSplitDataset({ writeFiles: true });

    console.log('=== PHASE 7 DATASET SUMMARY ===');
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

    if (result.totalExamples < 300) {
      console.log(
        `\nNOTICE: Currently ${result.totalExamples} grounded examples were generated from ${result.totalPages} pages (${result.totalChunks} chunks).`
      );
      console.log(
        'To reach 300+ unique grounded examples without fabricating data, extract and process more pages (~45-50 chunks) using POST /api/websites/:id/extract and POST /api/websites/:id/process, then re-run this script.'
      );
    }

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
  console.error('Failed to build Phase 7 dataset:', err.message);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
