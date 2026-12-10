import crypto from 'node:crypto';
import type { Readable } from 'node:stream';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getEnv } from '../config/env.js';

let s3ClientInstance: S3Client | null = null;

export function getS3Client(): S3Client {
  if (!s3ClientInstance) {
    const env = getEnv();
    s3ClientInstance = new S3Client({
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT || undefined,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
      credentials: {
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      },
    });
  }
  return s3ClientInstance;
}

export function resetS3Client(): void {
  s3ClientInstance = null;
}

export function generatePrivateStorageKey(ownerId: string, extension: string): string {
  const randomId = crypto.randomUUID();
  const safeExt = extension.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
  return `vault/${ownerId}/${randomId}.${safeExt}`;
}

export async function ensurePrivateBucketExists(): Promise<void> {
  const env = getEnv();
  const client = getS3Client();
  try {
    await client.send(new HeadBucketCommand({ Bucket: env.S3_BUCKET }));
  } catch {
    await client.send(new CreateBucketCommand({ Bucket: env.S3_BUCKET }));
  }
}

/**
 * Optional antivirus hook point.
 * In production, integrate ClamAV (clamscan/clamd) or AWS S3 malware scanning here
 * before persisting objects to private storage.
 */
export async function scanBufferForMalware(_buffer: Buffer): Promise<{ clean: boolean; reason?: string }> {
  return { clean: true };
}

export async function putPrivateObject(params: {
  key: string;
  body: Buffer;
  contentType: string;
}): Promise<void> {
  const env = getEnv();
  const client = getS3Client();
  await client.send(
    new PutObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: params.key,
      Body: params.body,
      ContentType: params.contentType,
      // Explicitly keep objects private; bucket also enforces block public access.
      ACL: 'private',
    }),
  );
}

export async function getPrivateObjectStream(key: string): Promise<{
  stream: Readable;
  contentLength?: number;
}> {
  const env = getEnv();
  const client = getS3Client();
  const res = await client.send(
    new GetObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: key,
    }),
  );
  if (!res.Body) {
    throw new Error('Object body missing from storage');
  }
  return {
    stream: res.Body as Readable,
    contentLength: res.ContentLength,
  };
}

export async function deletePrivateObject(key: string): Promise<void> {
  const env = getEnv();
  const client = getS3Client();
  await client.send(
    new DeleteObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: key,
    }),
  );
}
