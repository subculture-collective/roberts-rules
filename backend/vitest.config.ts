import { defineConfig } from 'vitest/config';

// Database tests skip without TEST_DATABASE_URL, which is easy to miss. CI sets this so they cannot skip there.
if (process.env.REQUIRE_DATABASE_TESTS === 'true' && !process.env.TEST_DATABASE_URL) throw new Error('REQUIRE_DATABASE_TESTS is set but TEST_DATABASE_URL is not');

export default defineConfig({ test: { environment: 'node', fileParallelism: false, exclude: ['**/dist/**', '**/node_modules/**'] } });
