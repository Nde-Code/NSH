import { beforeEach, describe, expect, it, vi } from 'vitest';

import { config } from '../../config.ts';
import type { Env, LinkDetails } from '../../src/types/types.ts';

const mocks = vi.hoisted(() => ({
    applyRateLimit: vi.fn(),
    checkDailyWriteLimit: vi.fn(),
    constantTimeEqual: vi.fn(),
    createJsonResponse: vi.fn(),
    deleteFirebaseRealtimeDatabase: vi.fn(),
    extractValidShortId: vi.fn(),
    getRequestApiKey: vi.fn(),
    handleHealthCheck: vi.fn(),
    hashIpAddress: vi.fn(),
    hashUrlToShortId: vi.fn(),
    hasValidConfigMinimums: vi.fn(),
    incrementFirebaseCounter: vi.fn(),
    markLinkAsVerified: vi.fn(),
    normalizeAndValidateUrl: vi.fn(),
    parseJsonBody: vi.fn(),
    printLogLine: vi.fn(),
    readFirebaseRealtimeDatabase: vi.fn(),
    syncCounterWithDatabase: vi.fn(),
    writeFirebaseRealtimeDatabase: vi.fn()
}));

vi.mock('../../src/utils.ts', () => ({
    applyRateLimit: mocks.applyRateLimit,
    constantTimeEqual: mocks.constantTimeEqual,
    createJsonResponse: mocks.createJsonResponse,
    extractValidShortId: mocks.extractValidShortId,
    getRequestApiKey: mocks.getRequestApiKey,
    hashUrlToShortId: mocks.hashUrlToShortId,
    hasValidConfigMinimums: mocks.hasValidConfigMinimums,
    normalizeAndValidateUrl: mocks.normalizeAndValidateUrl,
    parseJsonBody: mocks.parseJsonBody,
    printLogLine: mocks.printLogLine
}));

vi.mock('../../src/rate.ts', () => ({
    checkDailyWriteLimit: mocks.checkDailyWriteLimit,
    hashIpAddress: mocks.hashIpAddress
}));

vi.mock('../../src/firebase/read.ts', () => ({
    readFirebaseRealtimeDatabase: mocks.readFirebaseRealtimeDatabase
}));

vi.mock('../../src/firebase/write.ts', () => ({
    writeFirebaseRealtimeDatabase: mocks.writeFirebaseRealtimeDatabase
}));

vi.mock('../../src/firebase/delete.ts', () => ({
    deleteFirebaseRealtimeDatabase: mocks.deleteFirebaseRealtimeDatabase
}));

vi.mock('../../src/firebase/verify.ts', () => ({
    markLinkAsVerified: mocks.markLinkAsVerified
}));

vi.mock('../../src/firebase/counter.ts', () => ({
    incrementFirebaseCounter: mocks.incrementFirebaseCounter
}));

vi.mock('../../src/firebase/sync.ts', () => ({
    syncCounterWithDatabase: mocks.syncCounterWithDatabase
}));

vi.mock('../../src/health.ts', () => ({
    handleHealthCheck: mocks.handleHealthCheck
}));

import worker from '../../main.ts';

const validId = 'a'.repeat(config.SHORT_URL_ID_LENGTH);

function makeEnv(overrides: Partial<Env> = {}): Env {
    return {
        FIREBASE_REALTIME_DATABASE_URL: 'https://firebase.test/',
        FIREBASE_HIDDEN_PATH: 'private',
        IP_HASH_SALT: 'salt',
        ADMIN_KEY: 'admin-key',
        MONITORING_KEY: 'monitor-key',
        RATE_LIMIT_KV: {} as KVNamespace,
        ...overrides
    };
}

let env: Env;

function request(path: string, method = 'GET', headers: HeadersInit = {}, body?: string): Promise<Response> {
    return worker.fetch(
        new Request(`https://nsh.test${path}`, {
            method,
            headers,
            ...(body === undefined ? {} : { body })
        }),
        env
    );
}

const adminHeaders = { authorization: 'Bearer admin-key' };
const monitorHeaders = { authorization: 'Bearer monitor-key' };

beforeEach(() => {
    vi.clearAllMocks();
    env = makeEnv();
    mocks.applyRateLimit.mockResolvedValue(null);
    mocks.checkDailyWriteLimit.mockResolvedValue('OK');
    mocks.constantTimeEqual.mockImplementation((actual: string, expected: string) => actual === expected);
    mocks.createJsonResponse.mockImplementation(
        (value: object, status = 200, headers: HeadersInit = {}) =>
            new Response(JSON.stringify(value), {
                status,
                headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', ...headers }
            })
    );
    mocks.extractValidShortId.mockImplementation((path: string) => {
        const id = path.slice(path.lastIndexOf('/') + 1);
        return new RegExp(`^[a-zA-Z0-9_-]{${config.SHORT_URL_ID_LENGTH}}$`).test(id) ? id : false;
    });
    mocks.getRequestApiKey.mockImplementation((req: Request) => {
        const auth = req.headers.get('authorization');
        if (auth?.startsWith('Bearer ')) return auth.slice(7).trim();
        return req.headers.get('x-api-key')?.trim() ?? null;
    });
    mocks.handleHealthCheck.mockResolvedValue(new Response('health', { status: 200 }));
    mocks.hashIpAddress.mockResolvedValue('hashed-ip');
    mocks.hashUrlToShortId.mockReturnValue(validId);
    mocks.hasValidConfigMinimums.mockReturnValue(true);
    mocks.incrementFirebaseCounter.mockResolvedValue(true);
    mocks.markLinkAsVerified.mockResolvedValue('verified_now');
    mocks.normalizeAndValidateUrl.mockImplementation((value: string) => {
        try {
            const url = new URL(value.trim());
            return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
        } catch {
            return null;
        }
    });
    mocks.parseJsonBody.mockImplementation(async (req: Request) => {
        try {
            if (!req.headers.get('content-type')?.startsWith('application/json')) return null;
            return JSON.parse(await req.text());
        } catch {
            return null;
        }
    });
    mocks.readFirebaseRealtimeDatabase.mockResolvedValue({ data: null, error: false });
    mocks.syncCounterWithDatabase.mockResolvedValue({ actualCount: 0, success: true });
    mocks.writeFirebaseRealtimeDatabase.mockResolvedValue({ long_url: 'https://example.test/', is_verified: false });
    mocks.deleteFirebaseRealtimeDatabase.mockResolvedValue(true);
});

async function responseJson(response: Response): Promise<Record<string, unknown>> {
    return (await response.json()) as Record<string, unknown>;
}

describe('worker request routing and configuration', () => {
    it('serves favicon before validating runtime credentials', async () => {
        env = makeEnv({ FIREBASE_REALTIME_DATABASE_URL: '', FIREBASE_HIDDEN_PATH: '' });
        const response = await request('/favicon.ico');

        expect(response.status).toBe(204);
        expect(await response.text()).toBe('');
    });

    it('rejects missing credentials and invalid static configuration', async () => {
        env = makeEnv({ ADMIN_KEY: '' });
        expect((await request('/')).status).toBe(500);
        expect(mocks.createJsonResponse).toHaveBeenLastCalledWith(
            expect.objectContaining({ error: expect.any(String) }),
            500
        );

        env = makeEnv();
        mocks.hasValidConfigMinimums.mockReturnValue(false);
        expect((await request('/')).status).toBe(500);

        env = makeEnv({
            FIREBASE_REALTIME_DATABASE_URL: undefined as unknown as string,
            FIREBASE_HIDDEN_PATH: undefined as unknown as string,
            IP_HASH_SALT: undefined as unknown as string,
            ADMIN_KEY: undefined as unknown as string,
            MONITORING_KEY: undefined as unknown as string
        });
        expect((await request('/')).status).toBe(500);
    });

    it('handles CORS preflight and root requests', async () => {
        const options = await request('/post-url', 'OPTIONS');
        expect(options.status).toBe(204);
        expect(options.headers.get('Access-Control-Allow-Methods')).toBe('POST, OPTIONS');
        expect(options.headers.get('Access-Control-Max-Age')).toBe('86400');

        const root = await request('/');
        expect(root.status).toBe(200);
        expect(await responseJson(root)).toHaveProperty('success');
    });

    it('returns 404 for unknown paths and unsupported methods', async () => {
        expect((await request('/unknown')).status).toBe(404);
        expect((await request('/', 'POST')).status).toBe(404);
    });

    it('converts unexpected request failures into a JSON 500', async () => {
        mocks.applyRateLimit.mockRejectedValueOnce(new Error('unexpected'));

        const response = await request('/health', 'GET', monitorHeaders);

        expect(response.status).toBe(500);
        expect(await responseJson(response)).toHaveProperty('error');
        expect(mocks.printLogLine).toHaveBeenCalledWith(
            'ERROR',
            'An unexpected error occurred while handling the request.'
        );
    });
});

describe('health and counter endpoints', () => {
    it('applies health rate limits and requires the monitoring key', async () => {
        mocks.applyRateLimit.mockResolvedValueOnce(new Response('limited', { status: 429 }));
        expect((await request('/health', 'GET', monitorHeaders)).status).toBe(429);

        expect((await request('/health')).status).toBe(401);
        expect(mocks.printLogLine).toHaveBeenCalledWith(
            'WARN',
            'Unauthorized health check request: invalid/missing API key.'
        );

        expect((await request('/health', 'GET', monitorHeaders)).status).toBe(200);
        expect(mocks.handleHealthCheck).toHaveBeenCalledOnce();
    });

    it('authorizes counter synchronization for admin or monitoring credentials', async () => {
        mocks.applyRateLimit.mockResolvedValueOnce(new Response('limited', { status: 429 }));
        expect((await request('/sync-counter', 'PATCH', adminHeaders)).status).toBe(429);

        expect((await request('/sync-counter', 'PATCH')).status).toBe(401);
        expect(mocks.printLogLine).toHaveBeenCalledWith(
            'WARN',
            'Unauthorized counter sync request: invalid/missing API key.'
        );

        mocks.syncCounterWithDatabase.mockResolvedValueOnce({ actualCount: 4, success: true });
        const response = await request('/sync-counter', 'PATCH', adminHeaders);
        expect(response.status).toBe(200);
        expect(await responseJson(response)).toMatchObject({ new_count: 4 });

        mocks.syncCounterWithDatabase.mockResolvedValueOnce({ actualCount: 0, success: false });
        expect((await request('/sync-counter', 'PATCH', monitorHeaders)).status).toBe(503);
    });
});

describe('administered URL listing', () => {
    it('rate limits and protects GET /urls', async () => {
        mocks.applyRateLimit.mockResolvedValueOnce(new Response('limited', { status: 429 }));
        expect((await request('/urls', 'GET', adminHeaders)).status).toBe(429);

        expect((await request('/urls')).status).toBe(401);
        expect(mocks.getRequestApiKey).toHaveBeenCalled();

        expect((await request('/urls', 'GET', { 'x-api-key': 'admin-key' })).status).toBe(200);
    });

    it.each(['abc', '0', '-1', String(config.MAX_NUMBER_OF_LINKS_COUNT + 1)])(
        'rejects invalid counts: %s',
        async (count) => {
            expect((await request(`/urls?count=${count}`, 'GET', adminHeaders)).status).toBe(400);
        }
    );

    it('uses the default count and returns the empty database message', async () => {
        const response = await request('/urls', 'GET', adminHeaders);

        expect(response.status).toBe(200);
        expect(await responseJson(response)).toHaveProperty('warning');
        expect(mocks.readFirebaseRealtimeDatabase).toHaveBeenCalledWith(
            'https://firebase.test/private',
            expect.any(Number),
            expect.any(String),
            'urls',
            { orderBy: '$key', limitToFirst: config.DEFAULT_NUMBER_OF_LINKS_FROM_COUNT + 1 }
        );
    });

    it('returns a service error when Firebase listing fails', async () => {
        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: null, error: true });

        expect((await request('/urls?count=1', 'GET', adminHeaders)).status).toBe(503);
    });

    it('validates cursors and removes the cursor item from the next page', async () => {
        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: null, error: false });
        expect((await request('/urls?count=1&cursor=missing', 'GET', adminHeaders)).status).toBe(400);

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({
            data: { wrong: {}, next: {} },
            error: false
        });
        expect((await request('/urls?count=1&cursor=missing', 'GET', adminHeaders)).status).toBe(400);

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({
            data: { cursor: {}, next: {}, extra: {} },
            error: false
        });
        const response = await request('/urls?count=1&cursor=cursor', 'GET', adminHeaders);

        expect(response.status).toBe(200);
        expect(await responseJson(response)).toEqual({
            urls: { next: {} },
            next_cursor: 'next',
            has_more: true
        });
        expect(mocks.readFirebaseRealtimeDatabase).toHaveBeenLastCalledWith(
            'https://firebase.test/private',
            expect.any(Number),
            expect.any(String),
            'urls',
            { orderBy: '$key', limitToFirst: 3, startAt: 'cursor' }
        );
    });

    it('returns a non-paginated page when the result fits the requested count', async () => {
        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({
            data: { one: {} },
            error: false
        });
        const response = await request('/urls?count=1', 'GET', adminHeaders);

        expect(await responseJson(response)).toEqual({
            urls: { one: {} },
            next_cursor: null,
            has_more: false
        });
    });

    it('logs plural link counts for multi-item pages', async () => {
        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({
            data: { one: {}, two: {} },
            error: false
        });

        const response = await request('/urls?count=2', 'GET', adminHeaders);

        expect(response.status).toBe(200);
        expect(mocks.printLogLine).toHaveBeenCalledWith('INFO', 'Returned 2 links from /urls.');
    });
});

describe('link verification and deletion', () => {
    it('validates and authorizes verification, then maps each service result', async () => {
        mocks.applyRateLimit.mockResolvedValueOnce(new Response('limited', { status: 429 }));
        expect((await request(`/verify/${validId}`, 'PATCH', adminHeaders)).status).toBe(429);

        expect((await request('/verify/bad', 'PATCH', adminHeaders)).status).toBe(400);
        expect((await request(`/verify/${validId}`, 'PATCH')).status).toBe(401);

        for (const [result, status] of [
            ['verified_now', 200],
            ['already_verified', 200],
            ['not_found', 404],
            ['error', 503]
        ] as const) {
            mocks.markLinkAsVerified.mockResolvedValueOnce(result);
            expect((await request(`/verify/${validId}`, 'PATCH', adminHeaders)).status).toBe(status);
        }
    });

    it('validates and authorizes deletion, reporting database outcomes', async () => {
        mocks.applyRateLimit.mockResolvedValueOnce(new Response('limited', { status: 429 }));
        expect((await request(`/delete/${validId}`, 'DELETE', adminHeaders)).status).toBe(429);
        expect((await request('/delete/bad', 'DELETE', adminHeaders)).status).toBe(400);
        expect((await request(`/delete/${validId}`, 'DELETE')).status).toBe(401);

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: null, error: true });
        expect((await request(`/delete/${validId}`, 'DELETE', adminHeaders)).status).toBe(503);

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: null, error: false });
        expect((await request(`/delete/${validId}`, 'DELETE', adminHeaders)).status).toBe(404);

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: { long_url: 'x' }, error: false });
        mocks.deleteFirebaseRealtimeDatabase.mockResolvedValueOnce(true);
        expect((await request(`/delete/${validId}`, 'DELETE', adminHeaders)).status).toBe(200);
        expect(mocks.incrementFirebaseCounter).toHaveBeenCalledWith(
            'https://firebase.test/private',
            expect.any(Number),
            expect.any(String),
            'meta',
            -1
        );

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: { long_url: 'x' }, error: false });
        mocks.deleteFirebaseRealtimeDatabase.mockResolvedValueOnce(false);
        expect((await request(`/delete/${validId}`, 'DELETE', adminHeaders)).status).toBe(503);
    });
});

describe('short URL redirects', () => {
    it('rejects invalid IDs, handles read failures and missing links', async () => {
        expect((await request('/url/invalid')).status).toBe(400);

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: null, error: true });
        expect((await request(`/url/${validId}`)).status).toBe(503);

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: null, error: false });
        expect((await request(`/url/${validId}`)).status).toBe(404);
    });

    it('returns cache-disabled temporary or permanent redirects', async () => {
        const baseData: LinkDetails = {
            long_url: 'https://destination.test/path',
            post_date: '2026-01-01T00:00:00.000Z',
            is_verified: false
        };
        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: baseData, error: false });
        const temporary = await request(`/url/${validId}`);

        expect(temporary.status).toBe(302);
        expect(temporary.headers.get('Location')).toBe(baseData.long_url);
        expect(temporary.headers.get('Cache-Control')).toContain('no-store');
        expect(temporary.headers.get('Pragma')).toBe('no-cache');
        expect(temporary.headers.get('Expires')).toBe('0');

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({
            data: { ...baseData, is_verified: true },
            error: false
        });
        expect((await request(`/url/${validId}`)).status).toBe(301);
    });
});

describe('URL creation', () => {
    const jsonHeaders = { 'content-type': 'application/json' };

    it('rate limits before parsing and rejects missing, malformed, and unexpected bodies', async () => {
        mocks.applyRateLimit.mockResolvedValueOnce(new Response('limited', { status: 429 }));
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(429);

        mocks.parseJsonBody.mockResolvedValueOnce(null);
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(400);

        mocks.parseJsonBody.mockResolvedValueOnce({});
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(400);

        mocks.parseJsonBody.mockResolvedValueOnce({ long_url: 'https://example.test/', extra: true });
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(400);
    });

    it('rejects invalid, self-referential, and oversized URLs', async () => {
        mocks.parseJsonBody.mockResolvedValue({ long_url: 'javascript:alert(1)' });
        mocks.normalizeAndValidateUrl.mockReturnValueOnce(null);
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(400);

        mocks.parseJsonBody.mockResolvedValue({ long_url: 'https://nsh.test/url/id' });
        mocks.normalizeAndValidateUrl.mockReturnValueOnce('https://nsh.test/url/id');
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(400);

        mocks.parseJsonBody.mockResolvedValue({ long_url: 'https://example.test/long' });
        mocks.normalizeAndValidateUrl.mockReturnValueOnce('x'.repeat(config.MAX_URL_LENGTH + 1));
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(400);
    });

    it('returns Firebase read errors, idempotent hits, and hash collisions', async () => {
        mocks.parseJsonBody.mockResolvedValue({ long_url: 'https://example.test/path' });
        mocks.normalizeAndValidateUrl.mockReturnValue('https://example.test/path');

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: null, error: true });
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(503);

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({
            data: { long_url: 'https://example.test/path' },
            error: false
        });
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(200);

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({
            data: { long_url: 'https://different.test/' },
            error: false
        });
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(409);
    });

    it('enforces user and KV quotas, database capacity, and Firebase write failures', async () => {
        mocks.parseJsonBody.mockResolvedValue({ long_url: 'https://new.test/path' });
        mocks.normalizeAndValidateUrl.mockReturnValue('https://new.test/path');
        mocks.readFirebaseRealtimeDatabase.mockResolvedValue({ data: null, error: false });

        mocks.checkDailyWriteLimit.mockResolvedValueOnce('USER_LIMIT');
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(429);

        mocks.checkDailyWriteLimit.mockResolvedValueOnce('KV_QUOTA_EXCEEDED');
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(503);

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: null, error: false });
        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: config.FIREBASE_ENTRIES_LIMIT, error: false });
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(507);

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: null, error: false });
        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: 1, error: true });
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(503);

        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: null, error: false });
        mocks.readFirebaseRealtimeDatabase.mockResolvedValueOnce({ data: null, error: false });
        mocks.writeFirebaseRealtimeDatabase.mockResolvedValueOnce(null);
        expect((await request('/post-url', 'POST', jsonHeaders, '{}')).status).toBe(500);
    });

    it('initializes a missing counter and creates the short URL', async () => {
        mocks.parseJsonBody.mockResolvedValue({ long_url: 'https://new.test/path' });
        mocks.normalizeAndValidateUrl.mockReturnValue('https://new.test/path');
        mocks.readFirebaseRealtimeDatabase.mockResolvedValue({ data: null, error: false });
        mocks.writeFirebaseRealtimeDatabase.mockResolvedValueOnce({ stored: true });

        const response = await request('/post-url', 'POST', jsonHeaders, '{}');

        expect(response.status).toBe(201);
        expect(await responseJson(response)).toEqual({ success: `https://nsh.test/url/${validId}` });
        expect(mocks.incrementFirebaseCounter).toHaveBeenCalledWith(
            'https://firebase.test/private',
            expect.any(Number),
            expect.any(String),
            'meta',
            0
        );
        expect(mocks.writeFirebaseRealtimeDatabase).toHaveBeenCalledWith(
            'https://firebase.test/private',
            expect.any(Number),
            expect.any(String),
            `urls/${validId}`,
            expect.objectContaining({
                long_url: 'https://new.test/path',
                is_verified: false,
                post_date: expect.any(String)
            })
        );
    });
});
