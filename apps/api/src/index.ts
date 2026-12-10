import { createApp } from './app.js';
import { getEnv } from './config/env.js';
import { disconnectPrisma } from './db/prisma.js';
import { logger } from './lib/logger.js';
import { ensurePrivateBucketExists } from './services/storage.js';

async function bootstrap() {
  const env = getEnv();

  try {
    await ensurePrivateBucketExists();
    logger.info({ bucket: env.S3_BUCKET }, 'Private S3-compatible bucket verified');
  } catch (err) {
    logger.warn({ err }, 'Could not verify S3 bucket at startup (will retry on storage access)');
  }

  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'TrustVault API server listening');
  });

  const shutdown = async () => {
    logger.info('Shutting down TrustVault API server...');
    server.close(async () => {
      await disconnectPrisma();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap().catch((err) => {
  logger.error({ err }, 'Fatal startup error');
  process.exit(1);
});
