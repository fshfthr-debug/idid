'use strict';

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { createS3Storage, normaliseS3Config } = require('../storage');

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const sourcePath = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'output_hh.tif'));
const objectKey = 'basemaps/terrain/addis_ababa_cop30.tif';

async function main() {
  const config = normaliseS3Config({
    ...process.env,
    S3_BUCKET: process.env.S3_BUCKET || 'sitetrackerprofinale'
  });
  if (!config.usable) {
    throw new Error(`Supabase S3 credentials are incomplete: ${config.problems.join(' ')}`);
  }

  const stats = await fs.promises.stat(sourcePath);
  if (!stats.isFile() || stats.size === 0) throw new Error(`DEM file is empty or not a file: ${sourcePath}`);

  const storage = createS3Storage({ config });
  await storage.putFromTemp(sourcePath, objectKey, { contentType: 'image/tiff' });
  console.log(`Uploaded ${stats.size} bytes to s3://${config.bucket}/${objectKey}`);
}

main().catch((error) => {
  console.error(`Addis baseline upload failed: ${error.message}`);
  process.exitCode = 1;
});
