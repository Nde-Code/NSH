import { afterEach, describe, expect, it, vi } from 'vitest';

import { config } from '../../config.ts';
import { readFirebaseRealtimeDatabase } from '../../src/firebase/read.ts';
import type { Env, RuntimeConfig } from '../../src/types/types.ts';

vi.mock('../../src/firebase/read.ts', () => ({
    readFirebaseRealtimeDatabase: vi.fn()
}));

import { handleHealthCheck } from '../../src/health.ts';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const healthyConfig: RuntimeConfig = {
    ...config,
    FIREBASE_URL: 'https://firebase.test/',
    FIREBASE_HIDDEN_PATH: 'private',
    IP_HASH_SALT: 'salt',
    ADMIN_KEY: 'admin',
    MONITORING_KEY: 'monitor'
};

function makeEnv(kv: Partial<Pick<KVNamespace, 'put' | 'get'>> = {}): Env {
    const values = new Map<string, string>();

    return {
        FIREBASE_REALTIME_DATABASE_URL: healthyConfig.FIREBASE_URL,
        FIREBASE_HIDDEN_PATH: healthyConfig.FIREBASE_HIDDEN_PATH,
        IP_HASH_SALT: healthyConfig.IP_HASH_SALT,
        ADMIN_KEY: healthyConfig.ADMIN_KEY,
        MONITORING_KEY: healthyConfig.MONITORING_KEY,
        RATE_LIMIT_KV: {
            put: vi.fn(async (key: string, value: string) => {
                values.set(key, value);
            }),
            get: vi.fn(async (key: string) => values.get(key) ?? null),
            ...kv
        } as unknown as KVNamespace
    };
}

describe('handleHealthCheck', () => {
    it('reports invalid configuration without touching Firebase or KV', async () => {
        const read = vi.mocked(readFirebaseRealtimeDatabase);
        const invalidKeys: Array<keyof RuntimeConfig> = [
            'FIREBASE_URL',
            'FIREBASE_HIDDEN_PATH',
            'IP_HASH_SALT',
            'ADMIN_KEY',
            'MONITORING_KEY'
        ];

        for (const key of invalidKeys) {
            const config = { ...healthyConfig, [key]: '' };
            const response = await handleHealthCheck(makeEnv(), config);
            expect(response.status).toBe(503);
            expect(await response.json()).toMatchObject({
                status: 'unhealthy',
                checks: { config_valid: false, firebase_reachable: false }
            });
        }

        expect(read).not.toHaveBeenCalled();
    });

    it('reports a healthy service when Firebase and KV checks succeed', async () => {
        vi.mocked(readFirebaseRealtimeDatabase).mockResolvedValue({ data: 2, error: false });

        const response = await handleHealthCheck(makeEnv(), healthyConfig);

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            status: 'healthy',
            checks: {
                config_valid: true,
                firebase_reachable: true,
                counter_accessible: true,
                kv_store_available: true
            }
        });
        expect(readFirebaseRealtimeDatabase).toHaveBeenCalledWith(
            'https://firebase.test/private',
            healthyConfig.FIREBASE_TIMEOUT_MS,
            healthyConfig.USER_AGENT,
            'meta/_url_counter'
        );
    });

    it('reports unhealthy when Firebase is unreachable', async () => {
        vi.mocked(readFirebaseRealtimeDatabase).mockResolvedValue({ data: null, error: true });

        const response = await handleHealthCheck(makeEnv(), healthyConfig);

        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({
            status: 'unhealthy',
            checks: { firebase_reachable: false, counter_accessible: false }
        });
    });

    it.each([
        ['missing counter', null, false],
        ['non-numeric counter', '2' as unknown as number, false],
        ['unavailable KV', 2, true],
        ['full database', config.FIREBASE_ENTRIES_LIMIT, false]
    ])('reports degraded service for %s', async (_label, counter, kvUnavailable) => {
        vi.mocked(readFirebaseRealtimeDatabase).mockResolvedValue({ data: counter, error: false });
        const env = kvUnavailable
            ? makeEnv({
                  get: vi.fn().mockRejectedValue(new Error('KV unavailable'))
              })
            : makeEnv();

        const response = await handleHealthCheck(env, healthyConfig);

        expect(response.status).toBe(206);
        expect(await response.json()).toMatchObject({ status: 'degraded' });
    });

    it('marks KV unavailable when its read-back value does not match', async () => {
        vi.mocked(readFirebaseRealtimeDatabase).mockResolvedValue({ data: 2, error: false });
        const env = makeEnv({ get: vi.fn().mockResolvedValue('different') });

        const response = await handleHealthCheck(env, healthyConfig);

        expect(response.status).toBe(206);
        expect(await response.json()).toMatchObject({
            checks: { kv_store_available: false }
        });
    });
});
