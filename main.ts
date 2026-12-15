import { writeFirebaseRealtimeDatabase } from './src/firebase/write.ts';

import { incrementFirebaseCounter } from './src/firebase/counter.ts';

import { readFirebaseRealtimeDatabase } from './src/firebase/read.ts';

import { deleteFirebaseRealtimeDatabase } from './src/firebase/delete.ts';

import { markLinkAsVerified, type LinkVerificationStatus } from './src/firebase/verify.ts';

import type { Env, StaticConfig, RuntimeConfig, LinkDetails, CreateShortUrlRequestBody } from './src/types/types.ts';

import {
    createJsonResponse,
    hasValidConfigMinimums,
    extractValidShortId,
    getRequestApiKey,
    constantTimeEqual,
    normalizeAndValidateUrl,
    hashUrlToShortId,
    parseJsonBody,
    printLogLine,
    applyRateLimit
} from './src/utils.ts';

import { type RateLimitResult, checkDailyWriteLimit, hashIpAddress } from './src/rate.ts';

import { config } from './config.ts';

import { MSG } from './src/messages.ts';

import { syncCounterWithDatabase } from './src/firebase/sync.ts';

import { handleHealthCheck } from './src/health.ts';

const minimumConfigValues: Partial<Record<keyof StaticConfig, number>> = {
    RATE_LIMIT_INTERVAL_S: 1,

    MAX_DAILY_WRITES: 1,

    DAILY_RATE_LIMIT_RESET_DAYS: 1,

    FIREBASE_TIMEOUT_MS: 1000,

    FIREBASE_ENTRIES_LIMIT: 50,

    DEFAULT_NUMBER_OF_LINKS_FROM_COUNT: 5,

    MAX_NUMBER_OF_LINKS_COUNT: 10,

    SHORT_URL_ID_LENGTH: 10,

    MAX_URL_LENGTH: 100
};

function buildRuntimeConfig(env: Env): RuntimeConfig {
    return {
        ...config,

        FIREBASE_URL: env.FIREBASE_REALTIME_DATABASE_URL ?? '',

        FIREBASE_HIDDEN_PATH: env.FIREBASE_HIDDEN_PATH ?? '',

        IP_HASH_SALT: env.IP_HASH_SALT ?? '',

        ADMIN_KEY: env.ADMIN_KEY ?? '',

        MONITORING_KEY: env.MONITORING_KEY ?? ''
    };
}

async function handleRequest(request: Request, env: Env): Promise<Response> {
    const runtimeConfig: RuntimeConfig = buildRuntimeConfig(env);

    const baseUrl: string = runtimeConfig.FIREBASE_URL.replace(/\/+$/, '');

    const firebaseHiddenPath: string = runtimeConfig.FIREBASE_HIDDEN_PATH.replace(/^\/*/, '/').replace(/\/+$/, '');

    const secretDatabaseBaseUrl: string = baseUrl + firebaseHiddenPath;

    const url: URL = new URL(request.url);

    const pathname: string = url.pathname;

    if (pathname === '/favicon.ico') return new Response(null, { status: 204 });

    if (
        !runtimeConfig.FIREBASE_URL ||
        !runtimeConfig.FIREBASE_HIDDEN_PATH ||
        !runtimeConfig.IP_HASH_SALT ||
        !runtimeConfig.ADMIN_KEY ||
        !runtimeConfig.MONITORING_KEY
    )
        return createJsonResponse(MSG.MISSING_CREDENTIALS, 500);

    if (!hasValidConfigMinimums(runtimeConfig, minimumConfigValues) || !runtimeConfig.USER_AGENT)
        return createJsonResponse(MSG.WRONG_CONFIG, 500);

    if (request.method === 'OPTIONS') {
        return new Response(null, {
            status: 204,

            headers: {
                'Access-Control-Allow-Origin': '*',

                'Access-Control-Allow-Methods': 'POST, OPTIONS',

                'Access-Control-Allow-Headers': 'Content-Type',

                'Access-Control-Max-Age': '86400'
            }
        });
    }

    if (request.method === 'GET' && pathname === '/') return createJsonResponse(MSG.ROOT_URL_MESSAGE, 200);

    if (request.method === 'GET' && pathname === '/health') {
        const rateLimitResponse: Response | null = await applyRateLimit(request, runtimeConfig);

        if (rateLimitResponse) return rateLimitResponse;

        const apiKey: string | null = getRequestApiKey(request);

        if (!constantTimeEqual(apiKey ?? '', runtimeConfig.MONITORING_KEY)) {
            printLogLine('WARN', 'Unauthorized health check request: invalid/missing API key.');

            return createJsonResponse(MSG.WRONG_API_KEY_FOR_MONITOR, 401);
        }

        return await handleHealthCheck(env, runtimeConfig);
    }

    if (request.method === 'PATCH' && pathname === '/sync-counter') {
        const rateLimitResponse: Response | null = await applyRateLimit(request, runtimeConfig);

        if (rateLimitResponse) return rateLimitResponse;

        const apiKey: string | null = getRequestApiKey(request);

        if (
            !constantTimeEqual(apiKey ?? '', runtimeConfig.ADMIN_KEY) &&
            !constantTimeEqual(apiKey ?? '', runtimeConfig.MONITORING_KEY)
        ) {
            printLogLine('WARN', 'Unauthorized counter sync request: invalid/missing API key.');

            return createJsonResponse(MSG.WRONG_API_KEY_FOR_SYNC, 401);
        }

        const { actualCount, success } = await syncCounterWithDatabase(
            secretDatabaseBaseUrl,
            runtimeConfig.FIREBASE_TIMEOUT_MS,
            runtimeConfig.USER_AGENT
        );

        if (success) {
            printLogLine('INFO', `Counter resynced to ${actualCount}.`);

            return createJsonResponse({ ...MSG.SYNC_OK, new_count: actualCount }, 200);
        } else return createJsonResponse(MSG.SERVICE_TEMP_UNAVAILABLE, 503);
    }

    if (request.method === 'GET' && pathname === '/urls') {
        const rateLimitResponse: Response | null = await applyRateLimit(request, runtimeConfig);

        if (rateLimitResponse) return rateLimitResponse;

        const apiKey: string | null = getRequestApiKey(request);

        if (!constantTimeEqual(apiKey ?? '', runtimeConfig.ADMIN_KEY)) {
            printLogLine('WARN', 'Unauthorized URL listing request: invalid/missing API key.');

            return createJsonResponse(MSG.WRONG_API_KEY_FOR_URLS_DB, 401);
        }

        const countParam: string | null = url.searchParams.get('count');

        const cursor: string | null = url.searchParams.get('cursor');

        const requestedCount: number = countParam
            ? parseInt(countParam)
            : runtimeConfig.DEFAULT_NUMBER_OF_LINKS_FROM_COUNT;

        if (isNaN(requestedCount) || requestedCount <= 0 || requestedCount > runtimeConfig.MAX_NUMBER_OF_LINKS_COUNT)
            return createJsonResponse(MSG.NOT_VALID_COUNT_PARAMETER(runtimeConfig.MAX_NUMBER_OF_LINKS_COUNT), 400);

        const firebaseLimit: number = cursor ? requestedCount + 2 : requestedCount + 1;

        const { data, error } = await readFirebaseRealtimeDatabase<Record<string, LinkDetails>>(
            secretDatabaseBaseUrl,

            runtimeConfig.FIREBASE_TIMEOUT_MS,

            runtimeConfig.USER_AGENT,

            'urls',
            {
                orderBy: '$key',

                limitToFirst: firebaseLimit,

                ...(cursor ? { startAt: cursor } : {})
            }
        );

        if (error) return createJsonResponse(MSG.SERVICE_TEMP_UNAVAILABLE, 503);

        if (cursor && (!data || Object.keys(data).length === 0 || Object.keys(data)[0] !== cursor))
            return createJsonResponse(MSG.NOT_VALID_CURSOR_PARAMETER, 400);

        if (!data || Object.keys(data).length === 0) return createJsonResponse(MSG.NO_URLS_IN_DB, 200);

        let keys: string[] = Object.keys(data);

        if (cursor && keys.length > 0 && keys[0] === cursor) {
            delete data[keys[0]];

            keys.shift();
        }

        const hasMore: boolean = keys.length > requestedCount;

        if (hasMore) {
            const extraKey: string = keys[keys.length - 1];

            delete data[extraKey];

            keys.pop();
        }

        const nextCursor: string | null = hasMore && keys.length > 0 ? keys[keys.length - 1] : null;

        printLogLine('INFO', `Returned ${keys.length} link${keys.length === 1 ? '' : 's'} from /urls.`);

        return createJsonResponse(
            {
                urls: data,

                next_cursor: nextCursor,

                has_more: hasMore
            },
            200
        );
    }

    if (request.method === 'PATCH' && pathname.startsWith('/verify/')) {
        const rateLimitResponse: Response | null = await applyRateLimit(request, runtimeConfig);

        if (rateLimitResponse) return rateLimitResponse;

        const shortId: string | boolean = extractValidShortId(pathname, runtimeConfig.SHORT_URL_ID_LENGTH);

        if (shortId === false) return createJsonResponse(MSG.NO_ID, 400);

        const apiKey: string | null = getRequestApiKey(request);

        if (!constantTimeEqual(apiKey ?? '', runtimeConfig.ADMIN_KEY)) {
            printLogLine('WARN', 'Unauthorized link verification request: invalid/missing API key.');

            return createJsonResponse(MSG.WRONG_API_KEY_FOR_VERIFICATION, 401);
        }

        const result: LinkVerificationStatus = await markLinkAsVerified(
            secretDatabaseBaseUrl,
            runtimeConfig.FIREBASE_TIMEOUT_MS,
            runtimeConfig.USER_AGENT,
            'urls/' + shortId
        );

        if (result === 'verified_now') return createJsonResponse(MSG.LINK_VERIFIED, 200);
        else if (result === 'already_verified') return createJsonResponse(MSG.LINK_ALREADY_VERIFIED, 200);
        else if (result === 'not_found') return createJsonResponse(MSG.NO_LINK_FOUND_WITH_ID_IN_DB, 404);
        else return createJsonResponse(MSG.SERVICE_TEMP_UNAVAILABLE, 503);
    }

    if (request.method === 'DELETE' && pathname.startsWith('/delete/')) {
        const rateLimitResponse: Response | null = await applyRateLimit(request, runtimeConfig);

        if (rateLimitResponse) return rateLimitResponse;

        const shortId: string | boolean = extractValidShortId(pathname, runtimeConfig.SHORT_URL_ID_LENGTH);

        if (shortId === false) return createJsonResponse(MSG.NO_ID, 400);

        const apiKey: string | null = getRequestApiKey(request);

        if (!constantTimeEqual(apiKey ?? '', runtimeConfig.ADMIN_KEY)) {
            printLogLine('WARN', 'Unauthorized link deletion request: invalid/missing API key.');

            return createJsonResponse(MSG.WRONG_API_KEY_FOR_DELETION, 401);
        }

        const { data: existing, error: readError } = await readFirebaseRealtimeDatabase(
            secretDatabaseBaseUrl,
            runtimeConfig.FIREBASE_TIMEOUT_MS,
            runtimeConfig.USER_AGENT,
            'urls/' + shortId
        );

        if (readError) return createJsonResponse(MSG.SERVICE_TEMP_UNAVAILABLE, 503);

        if (!existing) return createJsonResponse(MSG.NO_LINK_FOUND_WITH_ID_IN_DB, 404);

        const isDeleted: boolean = await deleteFirebaseRealtimeDatabase(
            secretDatabaseBaseUrl,
            runtimeConfig.FIREBASE_TIMEOUT_MS,
            runtimeConfig.USER_AGENT,
            'urls/' + shortId
        );

        if (isDeleted) {
            await incrementFirebaseCounter(
                secretDatabaseBaseUrl,
                runtimeConfig.FIREBASE_TIMEOUT_MS,
                runtimeConfig.USER_AGENT,
                'meta',
                -1
            );

            return createJsonResponse(MSG.LINK_DELETED, 200);
        } else return createJsonResponse(MSG.SERVICE_TEMP_UNAVAILABLE, 503);
    }

    if (request.method === 'GET' && pathname.startsWith('/url/')) {
        const shortId: string | boolean = extractValidShortId(pathname, runtimeConfig.SHORT_URL_ID_LENGTH);

        if (shortId === false) return createJsonResponse(MSG.NO_ID, 400);

        const { data, error } = await readFirebaseRealtimeDatabase<LinkDetails>(
            secretDatabaseBaseUrl,
            runtimeConfig.FIREBASE_TIMEOUT_MS,
            runtimeConfig.USER_AGENT,
            'urls/' + shortId
        );

        if (error) return createJsonResponse(MSG.SERVICE_TEMP_UNAVAILABLE, 503);

        if (data) {
            return new Response(null, {
                status: data.is_verified === true ? 301 : 302,

                headers: {
                    Location: data.long_url.toString(),

                    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',

                    Pragma: 'no-cache',

                    Expires: '0'
                }
            });
        }

        return createJsonResponse(MSG.NO_LINK_FOUND_WITH_ID_IN_DB, 404);
    }

    if (request.method === 'POST' && pathname === '/post-url') {
        const hashedIpAddress: string = await hashIpAddress(
            request.headers.get('cf-connecting-ip') ?? 'unknown',
            runtimeConfig.IP_HASH_SALT
        );

        const rateLimitResponse: Response | null = await applyRateLimit(request, runtimeConfig);

        if (rateLimitResponse) return rateLimitResponse;

        const data: CreateShortUrlRequestBody | null = await parseJsonBody<CreateShortUrlRequestBody>(request, 1);

        if (!data || typeof data.long_url !== 'string' || !data.long_url.trim())
            return createJsonResponse(MSG.INVALID_POST_BODY, 400);

        if (!('long_url' in data) || Object.getOwnPropertyNames(data).length !== 1)
            return createJsonResponse(MSG.UNEXPECTED_FIELD_IN_BODY, 400);

        const normalizedUrl: string | null = normalizeAndValidateUrl(data.long_url);

        if (!normalizedUrl || normalizedUrl.includes(`://${url.host}`))
            return createJsonResponse(MSG.NOT_A_VALID_URL, 400);

        if (normalizedUrl.length > runtimeConfig.MAX_URL_LENGTH)
            return createJsonResponse(MSG.TOO_LONG_URL(runtimeConfig.MAX_URL_LENGTH), 400);

        const urlKey: string = hashUrlToShortId(normalizedUrl, runtimeConfig.SHORT_URL_ID_LENGTH);

        const { data: existing, error: readError } = await readFirebaseRealtimeDatabase<LinkDetails>(
            secretDatabaseBaseUrl,
            runtimeConfig.FIREBASE_TIMEOUT_MS,
            runtimeConfig.USER_AGENT,
            'urls/' + urlKey
        );

        if (readError) return createJsonResponse(MSG.SERVICE_TEMP_UNAVAILABLE, 503);

        if (existing) {
            if (existing.long_url === normalizedUrl)
                return createJsonResponse({ success: `${url.origin}/url/${urlKey}` }, 200);
            else return createJsonResponse(MSG.HASH_COLLISION, 409);
        }

        const rateResult: RateLimitResult = await checkDailyWriteLimit(
            env.RATE_LIMIT_KV,
            hashedIpAddress,
            runtimeConfig.MAX_DAILY_WRITES,
            runtimeConfig.DAILY_RATE_LIMIT_RESET_DAYS
        );

        if (rateResult === 'USER_LIMIT')
            return createJsonResponse(
                MSG.WRITE_LIMIT_EXCEEDED(runtimeConfig.MAX_DAILY_WRITES, runtimeConfig.DAILY_RATE_LIMIT_RESET_DAYS),
                429
            );

        if (rateResult === 'KV_QUOTA_EXCEEDED') return createJsonResponse(MSG.SERVICE_TEMP_UNAVAILABLE, 503);

        let { data: countValue, error: countError } = await readFirebaseRealtimeDatabase<number>(
            secretDatabaseBaseUrl,
            runtimeConfig.FIREBASE_TIMEOUT_MS,
            runtimeConfig.USER_AGENT,
            'meta/_url_counter'
        );

        if (countError) return createJsonResponse(MSG.SERVICE_TEMP_UNAVAILABLE, 503);

        if (countValue === null) {
            printLogLine('INFO', 'Counter not found, initializing to 0.');

            await incrementFirebaseCounter(
                secretDatabaseBaseUrl,
                runtimeConfig.FIREBASE_TIMEOUT_MS,
                runtimeConfig.USER_AGENT,
                'meta',
                0
            );

            countValue = 0;
        }

        if (countValue >= runtimeConfig.FIREBASE_ENTRIES_LIMIT) return createJsonResponse(MSG.DB_LIMIT_REACHED, 507);

        const firebaseData: LinkDetails = {
            long_url: normalizedUrl,

            post_date: new Date().toISOString(),

            is_verified: false
        };

        const result = await writeFirebaseRealtimeDatabase<LinkDetails, LinkDetails>(
            secretDatabaseBaseUrl,
            runtimeConfig.FIREBASE_TIMEOUT_MS,
            runtimeConfig.USER_AGENT,
            'urls/' + urlKey,
            firebaseData
        );

        if (!result) return createJsonResponse(MSG.LINK_NOT_GENERATED, 500);

        await incrementFirebaseCounter(
            secretDatabaseBaseUrl,
            runtimeConfig.FIREBASE_TIMEOUT_MS,
            runtimeConfig.USER_AGENT,
            'meta',
            1
        );

        return createJsonResponse({ success: `${url.origin}/url/${urlKey}` }, 201);
    }

    return createJsonResponse(MSG.INVALID_API_ENDPOINT, 404);
}

export default {
    async fetch(request: Request, env: Env): Promise<Response> {
        try {
            return await handleRequest(request, env);
        } catch (_err) {
            printLogLine('ERROR', 'An unexpected error occurred while handling the request.');

            return createJsonResponse(MSG.SERVER_ERROR, 500);
        }
    }
};
