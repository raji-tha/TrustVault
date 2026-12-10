import fs from 'node:fs';
import path from 'node:path';
import S3rver from 's3rver';

const dataDir = path.resolve(process.cwd(), '../../.local-s3');
fs.mkdirSync(dataDir, { recursive: true });

const port = Number(process.env.S3_LOCAL_PORT || 4568);
const bucket = process.env.S3_BUCKET || 'trustvault-private';

const instance = new S3rver({
  port,
  address: '127.0.0.1',
  silent: false,
  directory: dataDir,
  configureBuckets: [{ name: bucket, configs: [] }],
});

instance
  .run()
  .then(() => {
    console.log(`Local S3-compatible private storage listening on http://127.0.0.1:${port} (bucket: ${bucket})`);
  })
  .catch((err: unknown) => {
    console.error('Failed to start local S3 server:', err);
    process.exit(1);
  });
