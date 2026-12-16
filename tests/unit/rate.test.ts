import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkBurstRateLimit, checkDailyWriteLimit, hashIpAddress } from '../../src/rate.ts';

type TestKv = {
    get: ReturnType<typeof vi.fn<(key: string) => Promise<string | null>>>;
    put: ReturnType<typeof vi.fn<(key: string, value: string, options?: { expirationTtl: number }) => Promise<void>>>;
};

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('checkBurstRateLimit', () => {
    it('sets a cache entry for a new IP', async () => {
        const cache = { match: vi.fn().mockResolvedValue(undefined), put: vi.fn().mockResolvedValue(undefined) };
        vi.stubGlobal('caches', { default: cache });

        await expect(checkBurstRateLimit('hash', 3)).resolves.toBe(true);
        expect(cache.match).toHaveBeenCalledWith('https://ratelimit.local/hash');
        expect(cache.put).toHaveBeenCalledWith(
            'https://ratelimit.local/hash',
            expect.objectContaining({ headers: expect.any(Headers) })
        );
    });

    it('rejects a cached IP', async () => {
        vi.stubGlobal('caches', {
            default: { match: vi.fn().mockResolvedValue(new Response('1')), put: vi.fn() }
        });

        await expect(checkBurstRateLimit('hash', 1)).resolves.toBe(false);
    });

    it('rejects when the cache API is unavailable or throws', async () => {
        vi.stubGlobal('caches', {});
        await expect(checkBurstRateLimit('hash', 1)).resolves.toBe(false);

        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.stubGlobal('caches', {
            default: { match: vi.fn().mockRejectedValue(new Error('cache error')), put: vi.fn() }
        });
        await expect(checkBurstRateLimit('hash', 1)).resolves.toBe(false);
        expect(log).toHaveBeenCalledWith('[ERROR] Cloudflare Cache API failure.');
    });
});

describe('checkDailyWriteLimit', () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    let kv: TestKv;

    afterEach(() => {
        vi.useRealTimers();
    });

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(now);
        kv = {
            get: vi.fn(async (_key: string) => null),
            put: vi.fn(async (_key: string, _value: string, _options?: { expirationTtl: number }) => undefined)
        };
    });

    it('starts a new window and persists its first write', async () => {
        await expect(checkDailyWriteLimit(kv as unknown as KVNamespace, 'ip', 2, 1)).resolves.toBe('OK');
        expect(kv.get).toHaveBeenCalledWith('haship:ip');
        expect(kv.put).toHaveBeenCalledWith('haship:ip', JSON.stringify({ s: now.getTime(), c: 1 }), {
            expirationTtl: 86400
        });
    });

    it('increments an active window and enforces the maximum', async () => {
        kv.get.mockResolvedValue(JSON.stringify({ s: now.getTime(), c: 1 }));

        await expect(checkDailyWriteLimit(kv as unknown as KVNamespace, 'ip', 2, 1)).resolves.toBe('OK');
        expect(kv.put).toHaveBeenCalledWith('haship:ip', JSON.stringify({ s: now.getTime(), c: 2 }), {
            expirationTtl: 86400
        });

        kv.get.mockResolvedValue(JSON.stringify({ s: now.getTime(), c: 2 }));
        await expect(checkDailyWriteLimit(kv as unknown as KVNamespace, 'ip', 2, 1)).resolves.toBe('USER_LIMIT');
        expect(kv.put).toHaveBeenCalledOnce();
    });

    it('resets malformed and expired windows', async () => {
        kv.get.mockResolvedValue('not-json');
        await expect(checkDailyWriteLimit(kv as unknown as KVNamespace, 'ip', 5, 1)).resolves.toBe('OK');
        expect(kv.put).toHaveBeenLastCalledWith('haship:ip', JSON.stringify({ s: now.getTime(), c: 2 }), {
            expirationTtl: 86400
        });

        kv.get.mockResolvedValue(JSON.stringify({ s: now.getTime() - 86400000, c: 5 }));
        await expect(checkDailyWriteLimit(kv as unknown as KVNamespace, 'ip', 5, 1)).resolves.toBe('OK');
        expect(kv.put).toHaveBeenLastCalledWith('haship:ip', JSON.stringify({ s: now.getTime(), c: 1 }), {
            expirationTtl: 86400
        });
    });

    it('uses the minimum TTL and reports KV read or write failures', async () => {
        kv.get.mockResolvedValue(JSON.stringify({ s: now.getTime(), c: 0 }));
        await expect(checkDailyWriteLimit(kv as unknown as KVNamespace, 'ip', 1, 0)).resolves.toBe('OK');
        expect(kv.put).toHaveBeenLastCalledWith('haship:ip', JSON.stringify({ s: now.getTime(), c: 1 }), {
            expirationTtl: 60
        });

        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        kv.get.mockRejectedValue(new Error('read error'));
        await expect(checkDailyWriteLimit(kv as unknown as KVNamespace, 'ip', 1, 1)).resolves.toBe('KV_QUOTA_EXCEEDED');
        expect(log).toHaveBeenCalledWith('[ERROR] Failed to read from KV.');

        kv.get.mockResolvedValue(null);
        kv.put.mockRejectedValue(new Error('write error'));
        await expect(checkDailyWriteLimit(kv as unknown as KVNamespace, 'ip', 1, 1)).resolves.toBe('KV_QUOTA_EXCEEDED');
        expect(log).toHaveBeenCalledWith('[ERROR] Failed to write to KV.');
    });
});

describe('hashIpAddress', () => {
    it('produces deterministic HMAC-SHA256 hex digests', async () => {
        const first = await hashIpAddress('192.0.2.1', 'secret');

        expect(first).toMatch(/^[a-f0-9]{64}$/);
        await expect(hashIpAddress('192.0.2.1', 'secret')).resolves.toBe(first);
        await expect(hashIpAddress('192.0.2.1', 'other')).resolves.not.toBe(first);
    });
});
