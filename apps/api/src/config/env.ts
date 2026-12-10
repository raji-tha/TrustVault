import { config as loadDotenv } from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadDotenv({ path: path.resolve(__dirname, '../../.env') });
loadDotenv({ path: path.resolve(__dirname, '../../../../.env') });

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    APP_ORIGIN: z.string().min(1).default('http://localhost:5173'),
    TRUST_PROXY: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    DATABASE_URL: z.string().min(1),
    MIGRATE_DATABASE_URL: z.string().optional(),
    SESSION_SECRET: z.string().min(32),
    AUDIT_EXTERNAL_ANCHOR_SECRET: z.string().min(32),
    S3_ENDPOINT: z.string().optional(),
    S3_REGION: z.string().min(1).default('us-east-1'),
    S3_BUCKET: z.string().min(1),
    S3_ACCESS_KEY_ID: z.string().min(1),
    S3_SECRET_ACCESS_KEY: z.string().min(1),
    S3_FORCE_PATH_STYLE: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    PAYMENT_MODE: z.enum(['stripe', 'razorpay', 'local_sandbox']).default('local_sandbox'),
    STRIPE_SECRET_KEY: z.string().optional(),
    STRIPE_WEBHOOK_SECRET: z.string().optional(),
    RAZORPAY_KEY_ID: z.string().optional(),
    RAZORPAY_KEY_SECRET: z.string().optional(),
    RAZORPAY_WEBHOOK_SECRET: z.string().default('dev_webhook_secret_change_in_prod_32chars'),
    SEED_ADMIN_EMAIL: z.string().email().optional(),
    SEED_ADMIN_PASSWORD: z.string().min(8).optional(),
    SEED_ADMIN_NAME: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.NODE_ENV === 'production') {
      if (val.PAYMENT_MODE === 'local_sandbox') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['PAYMENT_MODE'],
          message: 'local_sandbox payment mode is forbidden in production',
        });
      }
      if (
        val.PAYMENT_MODE === 'stripe' &&
        (!val.STRIPE_SECRET_KEY || !val.STRIPE_WEBHOOK_SECRET)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['STRIPE_SECRET_KEY'],
          message: 'STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are required in stripe mode',
        });
      }
      if (
        val.PAYMENT_MODE === 'razorpay' &&
        (!val.RAZORPAY_KEY_ID || !val.RAZORPAY_KEY_SECRET || !val.RAZORPAY_WEBHOOK_SECRET)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['RAZORPAY_KEY_ID'],
          message: 'Razorpay credentials are required in razorpay mode',
        });
      }
    }
  });

export type AppEnv = z.infer<typeof EnvSchema>;

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    const parsed = EnvSchema.safeParse(process.env);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      throw new Error(`Invalid environment configuration: ${issues}`);
    }
    cachedEnv = parsed.data;
  }
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}

export function getAllowedOrigins(): string[] {
  return getEnv()
    .APP_ORIGIN.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
