import dotenv from 'dotenv';
dotenv.config({ path: '.env.test' });

// Vitest calls this exported function once, before any test file runs,
// and waits for the returned promise to resolve
export async function setup() {
  // Dynamic import — only resolves AFTER dotenv.config() above has already run,
  // guaranteeing storage.ts reads the correct test env vars when it initializes
  const { ensureBucket, BUCKET } = await import('./storage');
  if (!BUCKET.includes('test')) throw new Error(`Wrong bucket: "${BUCKET}" should be "gitcreative-test-snapshots"`);
  if (!process.env.DB_NAME) throw new Error(`No DB connected`);
  if (!process.env.DB_NAME.includes('test')) throw new Error(`Wrong database connected: "${process.env.DB_NAME}" should be "gitcreative_test"`);

  await ensureBucket();

  const { objectCleanUp } = await import('./test-helpers');
  await objectCleanUp();
}