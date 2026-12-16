import { cloudflareTest } from '@cloudflare/vitest-plugin';

import { defineConfig } from 'vitest/config';

export default defineConfig({
    plugins: [
        cloudflareTest({
            wrangler: {
                configPath: './wrangler.jsonc'
            }
        })
    ],
    test: {
        include: ['tests/integration/**/*.test.ts'],

        hookTimeout: 30_000,

        testTimeout: 30_000,

        fileParallelism: false
    }
});
