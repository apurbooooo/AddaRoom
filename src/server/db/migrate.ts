import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { resolve } from "node:path";
// Explicit .ts extension: this file also runs directly under
// `node --experimental-strip-types` in Docker, where extensionless
// relative imports do not resolve. (Dockerfile copies postgres-url.ts
// alongside this file — keep the two in sync.)
// @ts-expect-error -- .ts extension requires allowImportingTsExtensions
import { postgresConnectionUrl, postgresSslOption } from "./postgres-url.ts";

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required to run database migrations");
  const client = postgres(postgresConnectionUrl(databaseUrl), {
    max: 1,
    prepare: false,
    ssl: postgresSslOption(databaseUrl),
    connect_timeout: 10,
  });
  try {
    await migrate(drizzle(client), { migrationsFolder: resolve(process.cwd(), "drizzle") });
    console.info("Database migrations are up to date");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("Database migration failed", error);
  process.exitCode = 1;
});
