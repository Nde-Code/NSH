import { printLogLine } from './utils.ts';

export type RateLimitResult = 'OK' | 'USER_LIMIT' | 'KV_QUOTA_EXCEEDED';

interface RateLimitData {
    s: number;
    c: number;
}

const SECONDS_IN_DAY: number = 86400;

async function safeKvPut(
    kv: KVNamespace,
    key: string,
    value: string,
    expirationTtl: number,
    errorMessage = 'Failed to write to KV.'
): Promise<boolean> {
    try {
        const ttl: number = Math.max(expirationTtl, 60);

        await kv.put(key, value, { expirationTtl: ttl });

        return true;
    } catch (_err) {
        printLogLine('ERROR', errorMessage);

        return false;
    }
}

export async function checkBurstRateLimit(hashedIpAddress: string, limitSeconds: number): Promise<boolean> {
    try {
        const cache = (caches as any)?.default;

        if (!cache) return false;

        const cacheKey: string = `https://ratelimit.local/${hashedIpAddress}`;

        const hit = await cache.match(cacheKey);

        if (hit) return false;

        await cache.put(
            cacheKey,
            new Response('1', {
                headers: { 'Cache-Control': `max-age=${limitSeconds}` }
            })
        );

        return true;
    } catch (_err) {
        printLogLine('ERROR', 'Cloudflare Cache API failure.');

        return false;
    }
}

export async function checkDailyWriteLimit(
    kv: KVNamespace,
    hashedIp: string,
    maxWrites: number,
    purgeDays: number
): Promise<RateLimitResult> {
    const now: number = Date.now();

    const key: string = `haship:${hashedIp}`;

    const windowMs: number = purgeDays * SECONDS_IN_DAY * 1000;

    let json: string | null = null;

    try {
        json = await kv.get(key);
    } catch (_err) {
        printLogLine('ERROR', 'Failed to read from KV.');

        return 'KV_QUOTA_EXCEEDED';
    }

    let data: RateLimitData;

    if (!json) data = { s: now, c: 1 };
    else {
        try {
            data = JSON.parse(json);
        } catch (_err) {
            data = { s: now, c: 1 };
        }

        if (now - data.s >= windowMs) data = { s: now, c: 1 };
        else {
            if (data.c >= maxWrites) return 'USER_LIMIT';

            data.c++;
        }
    }

    const remainingTtl: number = Math.max(60, Math.floor((windowMs - (now - data.s)) / 1000));

    const success: boolean = await safeKvPut(kv, key, JSON.stringify(data), remainingTtl);

    return success ? 'OK' : 'KV_QUOTA_EXCEEDED';
}

export async function hashIpAddress(ip: string, secret: string): Promise<string> {
    const encoder: TextEncoder = new TextEncoder();

    const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
        'sign'
    ]);

    const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(ip));

    return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
