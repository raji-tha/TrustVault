import 'dotenv/config';
import { PrismaClient, PlanCode, Role } from '@prisma/client';
import { hashPassword } from '../src/lib/crypto.js';

const prisma = new PrismaClient({
  datasources: {
    db: {
      url: process.env.MIGRATE_DATABASE_URL || process.env.DATABASE_URL,
    },
  },
});

export async function seedDatabase(client: PrismaClient = prisma): Promise<void> {
  const plans = [
    {
      code: PlanCode.FREE,
      name: 'Free Vault',
      description: 'Essential private document storage and direct sharing for individuals.',
      priceInrPaise: 0,
      currency: 'INR',
      billingPeriodDays: 30,
      maxStorageBytes: BigInt(50 * 1024 * 1024), // 50 MB
      maxFileSizeBytes: BigInt(10 * 1024 * 1024), // 10 MB
      features: [
        '50 MB private encrypted storage',
        '10 MB max file size',
        'VIEW & DOWNLOAD access controls',
        'Instant permission revocation',
        'Personal audit trail',
      ],
    },
    {
      code: PlanCode.PRO,
      name: 'Pro Security',
      description: 'Expanded vault capacity, expiring share links, and full audit verification.',
      priceInrPaise: 49900, // ₹499.00
      currency: 'INR',
      billingPeriodDays: 30,
      maxStorageBytes: BigInt(1024 * 1024 * 1024), // 1 GB
      maxFileSizeBytes: BigInt(25 * 1024 * 1024), // 25 MB
      features: [
        '1 GB private encrypted storage',
        '25 MB max file size',
        'Expiring share permissions',
        'Full tamper-evident audit chain export',
        'Priority task & expiry alerts',
      ],
    },
    {
      code: PlanCode.BUSINESS,
      name: 'Business Governance',
      description: 'Enterprise-grade storage, team governance, and admin compliance oversight.',
      priceInrPaise: 149900, // ₹1,499.00
      currency: 'INR',
      billingPeriodDays: 30,
      maxStorageBytes: BigInt(10 * 1024 * 1024 * 1024), // 10 GB
      maxFileSizeBytes: BigInt(50 * 1024 * 1024), // 50 MB
      features: [
        '10 GB private encrypted storage',
        '50 MB max file size',
        'Organization-wide audit reporting',
        'Cryptographic chain anchoring',
        'Dedicated compliance controls',
      ],
    },
  ];

  for (const plan of plans) {
    await client.subscriptionPlan.upsert({
      where: { code: plan.code },
      update: {
        name: plan.name,
        description: plan.description,
        priceInrPaise: plan.priceInrPaise,
        currency: plan.currency,
        billingPeriodDays: plan.billingPeriodDays,
        maxStorageBytes: plan.maxStorageBytes,
        maxFileSizeBytes: plan.maxFileSizeBytes,
        features: plan.features,
        isActive: true,
      },
      create: plan,
    });
  }

  const adminEmail = (process.env.SEED_ADMIN_EMAIL || 'admin@trustvault.local').toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'ChangeMe!TrustVaultAdmin2026';
  const adminName = process.env.SEED_ADMIN_NAME || 'TrustVault Security Admin';

  const existingAdmin = await client.user.findUnique({ where: { email: adminEmail } });
  if (!existingAdmin) {
    const businessPlan = await client.subscriptionPlan.findUniqueOrThrow({
      where: { code: PlanCode.BUSINESS },
    });
    const passwordHash = await hashPassword(adminPassword);
    await client.user.create({
      data: {
        email: adminEmail,
        name: adminName,
        passwordHash,
        role: Role.ADMIN,
        avatarColor: '#2E1065',
        subscriptions: {
          create: {
            planId: businessPlan.id,
            status: 'ACTIVE',
            currentPeriodStart: new Date(),
          },
        },
        onboardingProgress: {
          create: {
            uploadedDocument: true,
            sharedDocument: true,
            reviewedAuditLog: true,
            configuredSecurity: true,
          },
        },
      },
    });
  }
}

if (process.argv[1] && process.argv[1].endsWith('seed.ts')) {
  seedDatabase()
    .then(async () => {
      await prisma.$disconnect();
      console.log('Seed completed successfully.');
    })
    .catch(async (err) => {
      console.error('Seed failed:', err);
      await prisma.$disconnect();
      process.exit(1);
    });
}
