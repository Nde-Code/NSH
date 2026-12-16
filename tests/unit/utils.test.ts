import { afterEach, describe, expect, it, vi } from 'vitest';

import { checkBurstRateLimit, hashIpAddress } from '../../src/rate.ts';
import { config } from '../../config.ts';

vi.mock('../../src/rate.ts', () => ({
    checkBurstRateLimit: vi.fn(),
    hashIpAddress: vi.fn()
}));

import {
    applyRateLimit,
    constantTimeEqual,
    createJsonResponse,
    extractValidShortId,
    getRequestApiKey,
    hasValidConfigMinimums,
    hashUrlToShortId,
    normalizeAndValidateUrl,
    parseJsonBody,
    printLogLine
} from '../../src/utils.ts';

import type { RuntimeConfig, StaticConfig } from '../../src/types/types.ts';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('createJsonResponse', () => {
    it('sets default status, JSON content type, CORS, and custom headers', async () => {
        const response = createJsonResponse({ ok: true }, undefined, { 'X-Test': 'value' });

        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toBe('application/json');
        expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
        expect(response.headers.get('X-Test')).toBe('value');
        await expect(response.json()).resolves.toEqual({ ok: true });
    });

    it('allows the caller to override defaults', () => {
        const response = createJsonResponse({}, 201, {
            'Content-Type': 'application/custom',
            'Access-Control-Allow-Origin': 'https://example.test'
        });

        expect(response.status).toBe(201);
        expect(response.headers.get('Content-Type')).toBe('application/custom');
        expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://example.test');
    });
});

describe('hasValidConfigMinimums', () => {
    const values: StaticConfig = config;

    it('accepts minimums and ignores undefined minimum entries', () => {
        expect(
            hasValidConfigMinimums(values, {
                MAX_URL_LENGTH: config.MAX_URL_LENGTH,
                MAX_NUMBER_OF_LINKS_COUNT: undefined
            })
        ).toBe(true);
        expect(hasValidConfigMinimums(values, {})).toBe(true);
    });

    it('rejects a configured value below its minimum', () => {
        expect(hasValidConfigMinimums(values, { MAX_URL_LENGTH: config.MAX_URL_LENGTH + 1 })).toBe(false);
    });
});

describe('applyRateLimit', () => {
    const config = { IP_HASH_SALT: 'salt', RATE_LIMIT_INTERVAL_S: 2 } as RuntimeConfig;

    it('hashes the connecting IP and allows an accepted request', async () => {
        vi.mocked(hashIpAddress).mockResolvedValue('hashed-ip');
        vi.mocked(checkBurstRateLimit).mockResolvedValue(true);

        await expect(
            applyRateLimit(new Request('https://nsh.test/', { headers: { 'cf-connecting-ip': '192.0.2.1' } }), config)
        ).resolves.toBe(null);
        expect(hashIpAddress).toHaveBeenCalledWith('192.0.2.1', 'salt');
        expect(checkBurstRateLimit).toHaveBeenCalledWith('hashed-ip', 2);
    });

    it('uses the fallback IP and returns a JSON 429 when blocked', async () => {
        vi.mocked(hashIpAddress).mockResolvedValue('hashed-ip');
        vi.mocked(checkBurstRateLimit).mockResolvedValue(false);

        const response = await applyRateLimit(new Request('https://nsh.test/'), config);

        expect(hashIpAddress).toHaveBeenCalledWith('unknown', 'salt');
        expect(response?.status).toBe(429);
        await expect(response?.json()).resolves.toEqual({ warning: 'Rate limit exceeded: 1 request per 2s allowed.' });
    });
});

describe('printLogLine', () => {
    it.each(['INFO', 'WARN', 'ERROR'] as const)('prints %s messages', (level) => {
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

        printLogLine(level, 'message');

        expect(log).toHaveBeenCalledWith(`[${level}] message`);
    });
});

describe('extractValidShortId', () => {
    it('returns a valid short ID from the final path segment', () => {
        expect(extractValidShortId('/url/A_b-123456789', 13)).toBe('A_b-123456789');
    });

    it.each(['/url/short', '/url/invalid$id1234', 'no-slash-id123456'])('rejects invalid IDs in %s', (path) => {
        expect(extractValidShortId(path, 14)).toBe(false);
    });
});

describe('getRequestApiKey', () => {
    it('prefers a Bearer authorization header and trims its value', () => {
        const request = new Request('https://nsh.test', {
            headers: { authorization: 'Bearer  key  ', 'x-api-key': 'other' }
        });

        expect(getRequestApiKey(request)).toBe('key');
    });

    it('uses the alternate API key header when authorization is not Bearer', () => {
        expect(
            getRequestApiKey(
                new Request('https://nsh.test', { headers: { authorization: 'Basic token', 'x-api-key': ' alt ' } })
            )
        ).toBe('alt');
    });

    it('returns null when no supported key is present', () => {
        expect(getRequestApiKey(new Request('https://nsh.test', { headers: { authorization: 'Basic token' } }))).toBe(
            null
        );
        expect(getRequestApiKey(new Request('https://nsh.test'))).toBe(null);
    });
});

describe('constantTimeEqual', () => {
    function installTimingSafeEqual(
        compare: (left: ArrayBuffer | ArrayBufferView, right: ArrayBuffer | ArrayBufferView) => boolean
    ) {
        vi.stubGlobal('crypto', {
            subtle: {
                timingSafeEqual: compare
            }
        });
    }

    it('returns false for unequal encoded lengths without calling the primitive', () => {
        const compare = vi.fn(() => true);
        installTimingSafeEqual(compare);

        expect(constantTimeEqual('short', 'longer')).toBe(false);
        expect(compare).not.toHaveBeenCalled();
    });

    it('delegates equal-length comparison to the timing-safe primitive', () => {
        const compare = vi.fn(() => true);
        installTimingSafeEqual(compare);

        expect(constantTimeEqual('same', 'size')).toBe(true);
        expect(compare).toHaveBeenCalledOnce();
    });
});

describe('normalizeAndValidateUrl', () => {
    it.each([
        [' https://Example.com/path ', 'https://example.com/path'],
        ['http://example.com', 'http://example.com/']
    ])('normalizes %s', (input, expected) => {
        expect(normalizeAndValidateUrl(input)).toBe(expected);
    });

    it.each([
        'javascript:alert(1)',
        'ftp://example.com/file',
        'http://localhost/path',
        'http://example.com./',
        'http://127.0.0.1/',
        'http://[::1]/',
        'http://2130706433/',
        'http://12345/',
        'https://user:pass@example.com/',
        'not a URL'
    ])('rejects %s', (input) => {
        expect(normalizeAndValidateUrl(input)).toBe(null);
    });
});

describe('hashUrlToShortId', () => {
    it('generates stable, configured-length IDs', () => {
        const first = hashUrlToShortId('https://example.test/path', 14);

        expect(first).toHaveLength(14);
        expect(hashUrlToShortId('https://example.test/path', 14)).toBe(first);
        expect(hashUrlToShortId('https://another.test/path', 14)).not.toBe(first);
    });
});

describe('parseJsonBody', () => {
    const jsonRequest = (body: string, headers: HeadersInit = { 'content-type': 'application/json' }) =>
        new Request('https://nsh.test', { method: 'POST', headers, body });

    it('parses JSON objects within key and payload limits', async () => {
        await expect(parseJsonBody(jsonRequest('{"long_url":"https://example.com"}'), 1)).resolves.toEqual({
            long_url: 'https://example.com'
        });
    });

    it.each([
        new Request('https://nsh.test', { method: 'POST', body: '{}' }),
        jsonRequest('{}', { 'content-type': 'text/plain' }),
        jsonRequest('{}', { 'content-type': 'application/json', 'content-length': '10001' }),
        jsonRequest(''),
        jsonRequest('x'.repeat(10001)),
        jsonRequest('{not-json'),
        jsonRequest('null'),
        jsonRequest('[]'),
        jsonRequest('{"a":1,"b":2}')
    ])('rejects malformed or out-of-policy JSON request', async (request) => {
        await expect(parseJsonBody(request, 1)).resolves.toBe(null);
    });
});
