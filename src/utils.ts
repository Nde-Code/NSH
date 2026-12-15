import type { StaticConfig, RuntimeConfig, NumericConfigKey } from './types/types.ts';

import { MSG } from './messages.ts';

import { checkBurstRateLimit, hashIpAddress } from './rate.ts';

function getShortIdPattern(shortUrlIdLength: number): RegExp {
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

export function hasValidConfigMinimums(
    config: StaticConfig,
    minimumValues: Partial<Record<NumericConfigKey, number>>
): boolean {
    for (const key in minimumValues) {
        const numericKey = key as NumericConfigKey;

        const minimumValue = minimumValues[numericKey];

        const actualValue = config[numericKey];

        if (minimumValue !== undefined && actualValue < minimumValue) return false;
    }

    return true;
}

export async function applyRateLimit(request: Request, runtimeConfig: RuntimeConfig): Promise<Response | null> {
    const ip: string = request.headers.get('cf-connecting-ip') ?? 'unknown';

    const hashedIpAddress: string = await hashIpAddress(ip, runtimeConfig.IP_HASH_SALT);

    if (!(await checkBurstRateLimit(hashedIpAddress, runtimeConfig.RATE_LIMIT_INTERVAL_S)))
        return createJsonResponse(MSG.RATE_LIMIT_EXCEEDED(runtimeConfig.RATE_LIMIT_INTERVAL_S), 429);

    return null;
}

export function printLogLine(level: 'INFO' | 'WARN' | 'ERROR', text: string): void {
    console.log(`[${level}] ${text}`);
}

export function extractValidShortId(path: string, shortUrlIdLength: number): string | false {
    let slash: number = path.lastIndexOf('/');

    if (slash === -1) return false;

    const shortId: string = path.slice(slash + 1);

    if (shortId.length !== shortUrlIdLength || !getShortIdPattern(shortUrlIdLength).test(shortId)) return false;

    return shortId;
}

export function getRequestApiKey(request: Request): string | null {
    const authorizationHeader: string | null = request.headers.get('authorization');

    const xApiKey: string | null = request.headers.get('x-api-key');

    if (authorizationHeader?.startsWith('Bearer ')) return authorizationHeader.slice(7).trim();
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

export function normalizeAndValidateUrl(input: string): string | null {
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

export function hashUrlToShortId(input: string, shortUrlIdLength: number): string {
    let hashValue: number = 5381;

    let index: number = input.length;

    while (index) {
        hashValue = (hashValue * 33) ^ input.charCodeAt(--index);
    }

    return (hashValue >>> 0).toString(36).padEnd(shortUrlIdLength, '0').slice(0, shortUrlIdLength);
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
