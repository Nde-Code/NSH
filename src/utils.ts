import type { StaticConfig, RuntimeConfig, NumericConfigKeys } from './types/types.ts';

import { MSG } from './messages.ts';

import { checkTimeRateLimit, hashIP } from './rate.ts';

function getIdRegex(shortUrlIdLength: number): RegExp {
    return new RegExp(`^[a-zA-Z0-9_-]{${shortUrlIdLength}}$`);
}

export function createJsonResponse(body: object, status: number = 200, headers: HeadersInit = {}): Response {
    return new Response(JSON.stringify(body), {
        status: status,

        headers: {
            'Content-Type': 'application/json',

            'Access-Control-Allow-Origin': '*',

            ...headers
        }
    });
}

export function isConfigValidWithMinValues(
    config: StaticConfig,
    rules: Partial<Record<NumericConfigKeys, number>>
): boolean {
    for (const key in rules) {
        const typedKey = key as NumericConfigKeys;

        const minValue = rules[typedKey];

        const value = config[typedKey];

        if (minValue !== undefined && value < minValue) return false;
    }

    return true;
}

export async function applyRateLimit(req: Request, activeConfig: RuntimeConfig): Promise<Response | null> {
    const ip: string = req.headers.get('cf-connecting-ip') ?? 'unknown';

    const hashedIP: string = await hashIP(ip, activeConfig.IP_HASH_SALT);

    if (!(await checkTimeRateLimit(hashedIP, activeConfig.RATE_LIMIT_INTERVAL_S)))
        return createJsonResponse(MSG.RATE_LIMIT_EXCEEDED(activeConfig.RATE_LIMIT_INTERVAL_S), 429);

    return null;
}

export function printLogLine(level: 'INFO' | 'WARN' | 'ERROR', text: string): void {
    console.log(`[${level}] ${text}`);
}

export function extractValidID(path: string, shortUrlIdLength: number): string | false {
    let slash: number = path.lastIndexOf('/');

    if (slash === -1) return false;

    const id: string = path.slice(slash + 1);

    if (id.length !== shortUrlIdLength || !getIdRegex(shortUrlIdLength).test(id)) return false;

    return id;
}

export function getApiKeyFromRequest(req: Request): string | null {
    const authHeader: string | null = req.headers.get('authorization');

    const xApiKey: string | null = req.headers.get('x-api-key');

    if (authHeader?.startsWith('Bearer ')) return authHeader.slice(7).trim();
    else if (xApiKey) return xApiKey.trim();

    return null;
}

export function constantTimeEqual(a: string, b: string): boolean {
    const encoder = new TextEncoder();

    const bufferA = encoder.encode(a);
    const bufferB = encoder.encode(b);

    // Extend the native SubtleCrypto type with Cloudflare's timingSafeEqual API.
    const subtle = crypto.subtle as SubtleCrypto & {
        timingSafeEqual(a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView): boolean;
    };

    if (bufferA.byteLength !== bufferB.byteLength) return false;

    return subtle.timingSafeEqual(bufferA, bufferB);
}

export function normalizeAndValidateURL(input: string): string | null {
    try {
        const url: URL = new URL(input.trim());

        const host: string = url.hostname.toLowerCase();

        if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

        if (!host.includes('.') || host.endsWith('.')) return null;

        if (/^(?:\d{1,3}\.){3}\d{1,3}$|^\[?[0-9a-fA-F:]+\]?$/.test(host)) return null;

        if (/^\d+$/.test(host)) return null;

        if (url.username || url.password) return null;

        return url.href;
    } catch (_err) {
        return null;
    }
}

export function simpleURLHash(str: string, shortUrlIdLength: number): string {
    let hash: number = 5381;

    let i: number = str.length;

    while (i) {
        hash = (hash * 33) ^ str.charCodeAt(--i);
    }

    return (hash >>> 0).toString(36).padEnd(shortUrlIdLength, '0').slice(0, shortUrlIdLength);
}

export async function parseJsonBody<T = unknown>(req: Request, maxKeys: number): Promise<T | null> {
    const MAX_PAYLOAD_SIZE: number = 10000;

    try {
        const contentType: string | null = req.headers.get('content-type');

        if (!contentType?.startsWith('application/json')) return null;

        const contentLength: string | null = req.headers.get('content-length');

        if (contentLength && parseInt(contentLength, 10) > MAX_PAYLOAD_SIZE) return null;

        const bodyText: string = await req.text();

        if (!bodyText || bodyText.length > MAX_PAYLOAD_SIZE) return null;

        const parsed: unknown = JSON.parse(bodyText);

        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

        if (Object.keys(parsed).length > maxKeys) return null;

        return parsed as T;
    } catch (_err) {
        return null;
    }
}
