import { env, exports } from 'cloudflare:workers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { config } from '../../config.ts';
import type { LinkDetails } from '../../src/types/types.ts';

const runId = crypto.randomUUID();
const createdIds = new Set<string>();
let ipSequence = 0;

function nextIp(): string {
    ipSequence += 1;
    return `198.18.${Math.floor(ipSequence / 250) % 250}.${(ipSequence % 250) + 1}`;
}

function uniqueLink(label: string): string {
    return `https://example.com/nsh-vitest/${runId}/${encodeURIComponent(label)}`;
}

function adminHeaders(): Headers {
    return new Headers({
        Authorization: `Bearer ${env.ADMIN_KEY}`,
        'User-Agent': config.USER_AGENT
    });
}

function monitoringHeaders(): Headers {
    return new Headers({
        Authorization: `Bearer ${env.MONITORING_KEY}`,
        'User-Agent': config.USER_AGENT
    });
}

async function apiRequest(
    path: string,
    method = 'GET',
    headers: HeadersInit = {},
    body?: string,
    ip = nextIp()
): Promise<Response> {
    const requestHeaders = new Headers(headers);
    requestHeaders.set('cf-connecting-ip', ip);

    return exports.default.fetch(
        new Request(`https://nsh.test${path}`, {
            method,
            headers: requestHeaders,
            redirect: 'manual',
            ...(body === undefined ? {} : { body })
        })
    );
}

async function postUrl(longUrl: string, ip?: string): Promise<Response> {
    const headers = new Headers({
        'Content-Type': 'application/json',
        'User-Agent': config.USER_AGENT
    });
    return apiRequest('/post-url', 'POST', headers, JSON.stringify({ long_url: longUrl }), ip);
}

async function captureCreatedLink(response: Response): Promise<string> {
    const body = (await response.clone().json()) as { success?: string };
    expect(body.success).toBeTypeOf('string');
    const id = new URL(body.success!).pathname.split('/').pop();
    expect(id).toBeTruthy();
    createdIds.add(id!);
    return id!;
}

async function expectJson(response: Response): Promise<Record<string, unknown>> {
    return (await response.json()) as Record<string, unknown>;
}

async function waitForRateWindow(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, (config.RATE_LIMIT_INTERVAL_S + 0.1) * 1000));
}

beforeAll(() => {
    const required = [
        env.FIREBASE_REALTIME_DATABASE_URL,
        env.FIREBASE_HIDDEN_PATH,
        env.IP_HASH_SALT,
        env.ADMIN_KEY,
        env.MONITORING_KEY
    ];
    if (required.some((value) => !value?.trim())) {
        throw new Error('Integration tests require all application values from .dev.vars.');
    }
});

afterAll(async () => {
    const failures: string[] = [];

    for (const id of createdIds) {
        const response = await apiRequest(`/delete/${id}`, 'DELETE', adminHeaders());
        if (response.status !== 200 && response.status !== 404) {
            failures.push(`${id}: HTTP ${response.status}`);
        }
    }

    if (failures.length) {
        throw new Error(`Failed to clean up integration test links: ${failures.join(', ')}`);
    }
});

describe('root, CORS, and favicon', () => {
    it('serves the root route and preflight CORS headers', async () => {
        const root = await apiRequest('/');
        expect(root.status).toBe(200);
        expect(await expectJson(root)).toHaveProperty('success');

        const options = await apiRequest('/post-url', 'OPTIONS');
        expect(options.status).toBe(204);
        expect(options.headers.get('Access-Control-Allow-Origin')).toBe('*');
        const methods = new Set(
            (options.headers.get('Access-Control-Allow-Methods') ?? '')
                .split(',')
                .map((method) => method.trim().toUpperCase())
                .filter((method) => method && method !== 'OPTIONS')
        );
        expect(methods).toEqual(new Set(['POST']));
        expect(options.headers.get('Access-Control-Allow-Headers')?.toLowerCase()).toContain('content-type');
        expect(options.headers.get('Access-Control-Max-Age')).toBe('86400');
    });

    it('returns an accepted empty response or redirect for the favicon', async () => {
        const response = await apiRequest('/favicon.ico');
        expect([200, 204, 301, 302]).toContain(response.status);
    });
});

describe('authentication and rate limiting', () => {
    it('rejects invalid and missing admin credentials and accepts x-api-key', async () => {
        const wrong = new Headers(adminHeaders());
        wrong.set('Authorization', 'Bearer invalid-key');
        expect((await apiRequest('/urls', 'GET', wrong)).status).toBe(401);

        expect((await apiRequest('/urls', 'GET')).status).toBe(401);

        const alternate = new Headers({ 'x-api-key': env.ADMIN_KEY, 'User-Agent': config.USER_AGENT });
        expect((await apiRequest('/urls', 'GET', alternate)).status).toBe(200);
    });

    it('enforces burst limits and permits requests after recovery for every protected API', async () => {
        const targets = [
            { method: 'GET', path: '/urls', headers: adminHeaders() },
            { method: 'GET', path: '/health', headers: monitoringHeaders() },
            { method: 'PATCH', path: '/sync-counter', headers: adminHeaders() },
            { method: 'PATCH', path: `/verify/${'a'.repeat(config.SHORT_URL_ID_LENGTH)}`, headers: adminHeaders() },
            { method: 'DELETE', path: `/delete/${'a'.repeat(config.SHORT_URL_ID_LENGTH)}`, headers: adminHeaders() },
            {
                method: 'POST',
                path: '/post-url',
                headers: new Headers({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({ long_url: '' })
            }
        ];

        for (const [index, target] of targets.entries()) {
            const ip = `198.19.0.${index + 1}`;
            let triggered = false;

            for (let attempt = 0; attempt < 10; attempt += 1) {
                const response = await apiRequest(target.path, target.method, target.headers, target.body, ip);
                if (response.status === 429) {
                    triggered = true;
                    break;
                }
            }

            expect(triggered, `rate limit for ${target.method} ${target.path}`).toBe(true);
            await waitForRateWindow();
            const recovered = await apiRequest(target.path, target.method, target.headers, target.body, ip);
            expect(recovered.status).not.toBe(429);
        }
    }, 20_000);
});

describe('POST request validation and URL security', () => {
    it('rejects missing, extra, non-string, empty, and malformed bodies', async () => {
        const invalidBodies: Array<[string, string]> = [
            [JSON.stringify({ long_url: '' }), 'empty long_url'],
            [JSON.stringify({}), 'missing long_url'],
            [JSON.stringify({ long_url: uniqueLink('extra'), extra: 'field' }), 'extra field'],
            [JSON.stringify({ long_url: 123 }), 'non-string long_url']
        ];

        for (const [body, label] of invalidBodies) {
            const response = await apiRequest('/post-url', 'POST', { 'Content-Type': 'application/json' }, body);
            expect(response.status, label).toBe(400);
        }

        const missingType = await apiRequest(
            '/post-url',
            'POST',
            {},
            JSON.stringify({ long_url: uniqueLink('missing-content-type') })
        );
        expect(missingType.status).toBe(400);

        const malformed = await apiRequest('/post-url', 'POST', { 'Content-Type': 'application/json' }, '{not: json}');
        expect(malformed.status).toBe(400);

        const empty = await apiRequest('/post-url', 'POST', { 'Content-Type': 'application/json' }, '');
        expect(empty.status).toBe(400);
    });

    it('rejects unsafe schemes, private hosts, user info, and self-referential links', async () => {
        const forbidden: Array<[string, string]> = [
            ['javascript scheme', 'javascript:alert(1)'],
            ['FTP scheme', 'ftp://example.com/file'],
            ['file scheme', 'file:///etc/passwd'],
            ['localhost', 'http://localhost/path'],
            ['IPv4 loopback', 'http://127.0.0.1/'],
            ['IPv6 loopback', 'http://[::1]/path'],
            ['10/8 private address', 'http://10.0.0.1/'],
            ['172.16/12 private address', 'http://172.16.0.1/'],
            ['192.168/16 private address', 'http://192.168.0.1/'],
            ['decimal IP', 'http://2130706433/'],
            ['userinfo bypass', 'https://user:pass@evil.com/'],
            ['self reference', 'https://nsh.test/url/some-id']
        ];

        for (const [label, longUrl] of forbidden) {
            const response = await postUrl(longUrl);
            expect(response.status, label).toBe(400);
        }
    });

    it('enforces the configured URL length at the boundary', async () => {
        const prefix = `https://example.com/${runId}/`;
        const atLimit = prefix + 'a'.repeat(config.MAX_URL_LENGTH - prefix.length);
        const accepted = await postUrl(atLimit);
        expect([200, 201]).toContain(accepted.status);
        if (accepted.status === 200 || accepted.status === 201) await captureCreatedLink(accepted);

        const rejected = await postUrl(`${atLimit}a`);
        expect(rejected.status).toBe(400);
    });

    it('accepts UTF-8 paths, query strings, and emoji', async () => {
        const base = uniqueLink('unicode');
        const links = [
            `${base}/café`,
            `${base}/🔥`,
            `${base}?name=José&city=São%20Paulo`,
            `${base}?emoji=😊&lang=ja`,
            `${base}?text=你好`,
            `${base}/café/🚀?emoji=😊&city=São%20Paulo`
        ];

        for (const link of links) {
            const response = await postUrl(link);
            expect([200, 201]).toContain(response.status);
            await captureCreatedLink(response);
        }
    });
});

describe('short URL creation, redirects, and idempotency', () => {
    it('returns a valid short URL with the configured ID length', async () => {
        const longUrl = uniqueLink('creation');
        const response = await postUrl(longUrl);

        expect([200, 201]).toContain(response.status);
        const id = await captureCreatedLink(response);
        const body = (await response.json()) as Record<string, unknown>;
        expect(body).toHaveProperty('success');
        expect(id).toHaveLength(config.SHORT_URL_ID_LENGTH);
    });

    it('returns the same ID when the same URL is posted twice', async () => {
        const longUrl = uniqueLink('idempotency');
        const firstResponse = await postUrl(longUrl);
        expect([200, 201]).toContain(firstResponse.status);
        const firstId = await captureCreatedLink(firstResponse);

        const secondResponse = await postUrl(longUrl);
        expect([200, 201]).toContain(secondResponse.status);
        expect(await captureCreatedLink(secondResponse)).toBe(firstId);
    });

    it('redirects to the original URL with no-cache headers and validates IDs', async () => {
        const longUrl = uniqueLink('redirect');
        const created = await postUrl(longUrl);
        expect([200, 201]).toContain(created.status);
        const id = await captureCreatedLink(created);

        const response = await apiRequest(`/url/${id}`);
        expect([301, 302]).toContain(response.status);
        const location = response.headers.get('Location');
        expect(location).toBeTruthy();
        expect(new URL(location!).href).toBe(new URL(longUrl).href);
        expect(response.headers.get('Cache-Control')).toContain('no-store');

        for (const invalidId of [
            'a'.repeat(config.SHORT_URL_ID_LENGTH + 1),
            'a'.repeat(config.SHORT_URL_ID_LENGTH - 1),
            'abc def',
            'abc@def!',
            'abc/def'
        ]) {
            const invalid = await apiRequest(`/url/${encodeURIComponent(invalidId)}`);
            expect([400, 404]).toContain(invalid.status);
        }

        const missing = await apiRequest(`/url/${'z'.repeat(config.SHORT_URL_ID_LENGTH)}`);
        expect(missing.status).toBe(404);
    });
});

describe('verification, pagination, deletion, and counter synchronization', () => {
    it('promotes temporary redirects to permanent and handles repeated verification', async () => {
        const longUrl = uniqueLink('verification');
        const created = await postUrl(longUrl);
        expect([200, 201]).toContain(created.status);
        const id = await captureCreatedLink(created);

        const unauthorized = await apiRequest(`/verify/${id}`, 'PATCH', { Authorization: 'Bearer invalid' });
        expect(unauthorized.status).toBe(401);
        expect((await apiRequest(`/url/${id}`)).status).toBe(302);

        expect((await apiRequest(`/verify/${id}`, 'PATCH', adminHeaders())).status).toBe(200);
        expect((await apiRequest(`/url/${id}`)).status).toBe(301);
        expect((await apiRequest(`/verify/${id}`, 'PATCH', adminHeaders())).status).toBe(200);

        for (const invalidId of ['a'.repeat(config.SHORT_URL_ID_LENGTH), 'a'.repeat(config.SHORT_URL_ID_LENGTH - 1)]) {
            expect([400, 404]).toContain((await apiRequest(`/verify/${invalidId}`, 'PATCH', adminHeaders())).status);
        }
    });

    it('validates pagination counts, response structure, and cursors', async () => {
        for (const count of ['0', '-1', '999', 'abc']) {
            expect((await apiRequest(`/urls?count=${count}`, 'GET', adminHeaders())).status).toBe(400);
        }

        const first = await apiRequest('/urls?count=1', 'GET', adminHeaders());
        expect(first.status).toBe(200);
        const body = await expectJson(first);
        expect(body).toHaveProperty('urls');
        expect(body).toHaveProperty('has_more');
        expect(body).toHaveProperty('next_cursor');

        if (body.has_more && body.next_cursor) {
            const page = await apiRequest(
                `/urls?count=1&cursor=${encodeURIComponent(String(body.next_cursor))}`,
                'GET',
                adminHeaders()
            );
            expect(page.status).toBe(200);
        }

        const invalidCursor = await apiRequest('/urls?count=1&cursor=invalid_cursor_xyz', 'GET', adminHeaders());
        expect([200, 400]).toContain(invalidCursor.status);
    });

    it('deletes a created link and returns not-found for subsequent operations', async () => {
        const created = await postUrl(uniqueLink('deletion'));
        expect([200, 201]).toContain(created.status);
        const id = await captureCreatedLink(created);

        expect((await apiRequest(`/delete/${id}`, 'DELETE', { Authorization: 'Bearer invalid' })).status).toBe(401);
        expect((await apiRequest(`/delete/${id}`, 'DELETE', adminHeaders())).status).toBe(200);
        expect((await apiRequest(`/url/${id}`)).status).toBe(404);
        expect([400, 404]).toContain((await apiRequest(`/delete/${id}`, 'DELETE', adminHeaders())).status);
        expect([400, 404]).toContain((await apiRequest('/delete/nonexistent', 'DELETE', adminHeaders())).status);
    });

    it('synchronizes the counter for admin and monitoring keys', async () => {
        expect((await apiRequest('/sync-counter', 'PATCH', { Authorization: 'Bearer invalid' })).status).toBe(401);

        const admin = await apiRequest('/sync-counter', 'PATCH', adminHeaders());
        expect(admin.status).toBe(200);
        const body = await expectJson(admin);
        expect(body.new_count).toEqual(expect.any(Number));
        expect(body.new_count as number).toBeGreaterThanOrEqual(0);

        expect((await apiRequest('/sync-counter', 'PATCH', monitoringHeaders())).status).toBe(200);
    });
});

describe('write quotas, error routes, and response formats', () => {
    it('does not exceed the configured per-IP daily write quota', async () => {
        const ip = `198.18.${Number.parseInt(runId.slice(0, 2), 16)}.${Number.parseInt(runId.slice(2, 4), 16)}`;
        let successes = 0;
        let quotaReached = false;

        for (let index = 0; index < config.MAX_DAILY_WRITES + 2; index += 1) {
            const response = await postUrl(uniqueLink(`daily-quota-${index}`), ip);
            if (response.status === 200 || response.status === 201) {
                successes += 1;
                await captureCreatedLink(response);
            } else if (response.status === 429) {
                quotaReached = true;
                break;
            } else {
                throw new Error(`Unexpected status while checking daily quota: ${response.status}`);
            }

            if (index < config.MAX_DAILY_WRITES + 1) await waitForRateWindow();
        }

        expect(successes).toBeLessThanOrEqual(config.MAX_DAILY_WRITES);
        expect(quotaReached).toBe(true);
    }, 20_000);

    it('returns 404 for unknown paths and methods', async () => {
        const invalidRoutes: Array<[string, string]> = [
            ['/notarealendpoint', 'GET'],
            ['/urls/delete', 'GET'],
            ['/api/v1/urls', 'GET'],
            ['/DELETE/invalid', 'POST']
        ];

        for (const [path, method] of invalidRoutes) {
            expect((await apiRequest(path, method, adminHeaders())).status).toBe(404);
        }
    });

    it('returns only the success field when creating a link', async () => {
        const response = await postUrl(uniqueLink('response-shape'));
        expect([200, 201]).toContain(response.status);
        const body = (await response.json()) as Record<string, unknown>;

        expect(Object.keys(body)).toEqual(['success']);
        await captureCreatedLink(new Response(JSON.stringify(body), { status: response.status }));
    });

    it('stores ISO 8601 timestamps in listing results', async () => {
        const created = await postUrl(uniqueLink('timestamp'));
        expect([200, 201]).toContain(created.status);
        await captureCreatedLink(created);

        const response = await apiRequest(`/urls?count=${config.MAX_NUMBER_OF_LINKS_COUNT}`, 'GET', adminHeaders());
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
            urls?: Record<string, LinkDetails>;
        };
        const record = Object.values(body.urls ?? {})[0];
        expect(record?.post_date).toBeTruthy();
        expect(Number.isNaN(Date.parse(record!.post_date))).toBe(false);
    });
});
