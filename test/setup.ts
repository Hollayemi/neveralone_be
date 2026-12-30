import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';

export default async function setup() {
  const url = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@localhost:5432/neveralone_test';
  if (!new URL(url).pathname.includes('test')) throw new Error('Refusing to wipe a database whose name does not contain "test"');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  for (const name of readdirSync('prisma/migrations').sort()) {
    if (name.endsWith('.toml')) continue;
    await client.query(readFileSync(`prisma/migrations/${name}/migration.sql`, 'utf8'));
  }
  await client.end();
}
