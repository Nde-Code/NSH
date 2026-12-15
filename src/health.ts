import { MSG } from './messages.ts';

import { readFirebaseRealtimeDatabase } from './firebase/read.ts';

import { createJsonResponse } from './utils.ts';

import type { Env, RuntimeConfig, HealthCheckResult } from './types/types.ts';

export async function handleHealthCheck(env: Env, runtimeConfig: RuntimeConfig): Promise<Response> {
    const timestamp: string = new Date().toISOString();

    const checks = {
        config_valid: false,

        firebase_reachable: false,

        counter_accessible: false,

        kv_store_available: false
    };

    const configValid: boolean =
        !!runtimeConfig.FIREBASE_URL &&
        !!runtimeConfig.FIREBASE_HIDDEN_PATH &&
        !!runtimeConfig.IP_HASH_SALT &&
        !!runtimeConfig.ADMIN_KEY &&
        !!runtimeConfig.MONITORING_KEY;

    checks.config_valid = configValid;

    if (!configValid)
        return createJsonResponse({ status: 'unhealthy', timestamp, checks, message: MSG.WRONG_CONFIG.error }, 503);

    const secretDatabaseBaseUrl: string = runtimeConfig.FIREBASE_URL + runtimeConfig.FIREBASE_HIDDEN_PATH;

    const { data: urlCounterValue, error: firebaseError } = await readFirebaseRealtimeDatabase<number>(
        secretDatabaseBaseUrl,
        runtimeConfig.FIREBASE_TIMEOUT_MS,
        runtimeConfig.USER_AGENT,
        'meta/_url_counter'
    );

    checks.firebase_reachable = !firebaseError;

    checks.counter_accessible = !firebaseError && typeof urlCounterValue === 'number';

    let kvAvailable: boolean = false;

    try {
        const testKey: string = `health_check_${crypto.randomUUID()}`;

        const testValue: string = timestamp;

        await env.RATE_LIMIT_KV.put(testKey, testValue, { expirationTtl: 60 });

        const retrieved: string | null = await env.RATE_LIMIT_KV.get(testKey);

        kvAvailable = retrieved === testValue;
    } catch (_err) {
        kvAvailable = false;
    }

    checks.kv_store_available = kvAvailable;

    const hasFirebaseCapacity: boolean =
        typeof urlCounterValue === 'number' && urlCounterValue < runtimeConfig.FIREBASE_ENTRIES_LIMIT;

    const systemDown: boolean = !checks.config_valid || !checks.firebase_reachable;

    const degraded: boolean =
        !systemDown && (!checks.kv_store_available || !checks.counter_accessible || !hasFirebaseCapacity);

    const allHealthy: boolean = !systemDown && !degraded;

    const status: 'healthy' | 'degraded' | 'unhealthy' =
        allHealthy === true ? 'healthy' : degraded === true ? 'degraded' : 'unhealthy';

    const statusCode: 200 | 206 | 503 = status === 'healthy' ? 200 : status === 'degraded' ? 206 : 503;

    const result: HealthCheckResult = {
        status,

        timestamp,

        checks,

        message:
            allHealthy === true
                ? MSG.SYSTEM_OK.success
                : degraded === true
                  ? MSG.SYSTEM_DEGRADATION.warning
                  : MSG.SYSTEM_DOWN.error
    };

    return createJsonResponse(result, statusCode);
}
