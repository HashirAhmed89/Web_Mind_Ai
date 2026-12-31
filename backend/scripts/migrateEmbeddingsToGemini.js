const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const TextChunk = require('../src/models/TextChunk');
const { getEmbeddingConfig, generateEmbeddings } = require('../src/services/embeddingService');

const BATCH_SIZE = 10;
const BATCH_DELAY_MS = 500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const run = async () => {
  const dryRun = process.argv.includes('--dry-run');
  const backupDir = process.env.EMBEDDING_BACKUP_DIR || path.resolve(__dirname, '../backups');
  const config = getEmbeddingConfig();

  if (config.provider !== 'gemini') {
    throw new Error(`Expected EMBEDDING_PROVIDER=gemini, got "${config.provider}"`);
  }

  await mongoose.connect(process.env.MONGO_URI);

  try {
    // Identify all chunks not yet migrated to the active Gemini model & dimensions
    const filter = {
      $or: [
        { embeddingModel: { $ne: config.model } },
        { embeddingDimensions: { $ne: config.dimensions } },
        { embeddingStatus: { $ne: 'completed' } },
      ],
    };

    const totalAll = await TextChunk.countDocuments({});
    const targets = await TextChunk.find(filter)
      .select('+embedding')
      .sort({ website: 1, chunkNumber: 1 });

    console.log(
      JSON.stringify({
        mode: dryRun ? 'DRY_RUN' : 'LIVE_MIGRATION',
        targetModel: config.model,
        targetDimensions: config.dimensions,
        totalChunksInDb: totalAll,
        chunksToMigrate: targets.length,
        alreadyMigrated: totalAll - targets.length,
      })
    );

    if (targets.length === 0) {
      console.log('No chunks need migration. All embeddings are already on Gemini 768-d.');
      return;
    }

    if (dryRun) {
      return;
    }

    // 1. Back up ALL target embedding records BEFORE mutating MongoDB
    fs.mkdirSync(backupDir, { recursive: true });
    const backupFile = path.join(backupDir, `embeddings_backup_ollama_${Date.now()}.json`);
    const backupData = targets.map((c) => ({
      _id: String(c._id),
      website: String(c.website),
      page: String(c.page),
      chunkNumber: c.chunkNumber,
      embeddingStatus: c.embeddingStatus,
      embeddingModel: c.embeddingModel,
      embeddingDimensions: c.embeddingDimensions,
      embeddedAt: c.embeddedAt,
      embedding: c.embedding,
    }));
    fs.writeFileSync(backupFile, JSON.stringify(backupData), 'utf8');
    console.log(`BACKUP_SAVED: ${backupFile} (${backupData.length} records)`);

    // 2. Migrate in controlled batches with atomic per-chunk updates
    let migrated = 0;
    let failed = 0;
    const failedIds = [];

    for (let i = 0; i < targets.length; i += BATCH_SIZE) {
      const batch = targets.slice(i, i + BATCH_SIZE);
      const inputs = batch.map((c) => c.content);

      try {
        const result = await generateEmbeddings(inputs);
        const now = new Date();

        for (let idx = 0; idx < batch.length; idx += 1) {
          const chunk = batch[idx];
          const vector = result.embeddings[idx];
          if (!Array.isArray(vector) || vector.length !== config.dimensions || vector.some((n) => !Number.isFinite(n))) {
            failed += 1;
            failedIds.push({ id: String(chunk._id), error: 'Invalid vector dimensions' });
            continue;
          }

          await TextChunk.updateOne(
            { _id: chunk._id },
            {
              $set: {
                embedding: vector,
                embeddingStatus: 'completed',
                embeddingModel: result.model,
                embeddingDimensions: vector.length,
                embeddedAt: now,
                embeddingError: '',
              },
            }
          );
          migrated += 1;
        }
      } catch (batchErr) {
        // On batch failure, fall back to per-chunk updates so valid chunks still succeed and failed ones are identifiable
        for (const chunk of batch) {
          try {
            const single = await generateEmbeddings(chunk.content);
            const vector = single.embeddings[0];
            await TextChunk.updateOne(
              { _id: chunk._id },
              {
                $set: {
                  embedding: vector,
                  embeddingStatus: 'completed',
                  embeddingModel: single.model,
                  embeddingDimensions: vector.length,
                  embeddedAt: new Date(),
                  embeddingError: '',
                },
              }
            );
            migrated += 1;
          } catch (singleErr) {
            failed += 1;
            failedIds.push({ id: String(chunk._id), error: singleErr.message });
            await TextChunk.updateOne(
              { _id: chunk._id },
              { $set: { embeddingError: `Migration failed: ${singleErr.message}` } }
            );
          }
        }
      }

      if ((i + BATCH_SIZE) % 40 === 0 || i + BATCH_SIZE >= targets.length) {
        console.log(`PROGRESS: ${Math.min(i + BATCH_SIZE, targets.length)}/${targets.length} (migrated=${migrated}, failed=${failed})`);
      }

      if (i + BATCH_SIZE < targets.length) {
        await sleep(BATCH_DELAY_MS);
      }
    }

    // 3. Final MongoDB verification
    const finalStats = await TextChunk.aggregate([
      {
        $group: {
          _id: {
            status: '$embeddingStatus',
            model: '$embeddingModel',
            dim: '$embeddingDimensions',
          },
          count: { $sum: 1 },
        },
      },
    ]);

    console.log('MIGRATION_COMPLETE:', JSON.stringify({ migrated, failed, failedIds, finalStats }, null, 2));
    if (failed > 0) process.exitCode = 1;
  } finally {
    await mongoose.connection.close().catch(() => {});
  }
};

run().catch(async (err) => {
  console.error('MIGRATION_FATAL:', err.message);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
