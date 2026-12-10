import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

async function main() {
  const migrateUrl = process.env.MIGRATE_DATABASE_URL || process.env.DATABASE_URL;
  const appUrl = process.env.DATABASE_URL;
  if (!migrateUrl || !appUrl) {
    throw new Error('MIGRATE_DATABASE_URL and DATABASE_URL must be set');
  }

  const parsedAppUrl = new URL(appUrl);
  const roleName = decodeURIComponent(parsedAppUrl.username);
  const rolePassword = decodeURIComponent(parsedAppUrl.password);

  if (!roleName || !rolePassword || roleName === 'postgres') {
    console.log('Skipping custom role creation (using primary DB role).');
    return;
  }

  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(roleName)) {
    throw new Error(`Invalid SQL role identifier: ${roleName}`);
  }

  const prisma = new PrismaClient({
    datasources: { db: { url: migrateUrl } },
  });

  try {
    const escapedPassword = rolePassword.replace(/'/g, "''");
    const existing = await prisma.$queryRawUnsafe<Array<{ rolname: string }>>(
      `SELECT rolname FROM pg_roles WHERE rolname = '${roleName}'`,
    );

    if (existing.length === 0) {
      await prisma.$executeRawUnsafe(
        `CREATE ROLE "${roleName}" WITH LOGIN PASSWORD '${escapedPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE`,
      );
      console.log(`Created restricted DB role: ${roleName}`);
    }

    await prisma.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${roleName}"`);
    await prisma.$executeRawUnsafe(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${roleName}"`,
    );
    await prisma.$executeRawUnsafe(
      `REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "AuditLog" FROM "${roleName}"`,
    );
    await prisma.$executeRawUnsafe(
      `GRANT SELECT, INSERT ON TABLE "AuditLog" TO "${roleName}"`,
    );
    await prisma.$executeRawUnsafe(
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${roleName}"`,
    );

    console.log(`Applied least-privilege permissions for role "${roleName}" (AuditLog: SELECT + INSERT only).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
