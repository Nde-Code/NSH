import { afterEach, describe, expect, it, vi } from 'vitest';

import { readFirebaseRealtimeDatabase } from '../../src/firebase/read.ts';
import { writeFirebaseRealtimeDatabase } from '../../src/firebase/write.ts';
import { deleteFirebaseRealtimeDatabase } from '../../src/firebase/delete.ts';
import { incrementFirebaseCounter } from '../../src/firebase/counter.ts';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

function abortingFetch() {
    return vi.fn(
        (_url: unknown, options?: RequestInit) =>
            new Promise<never>((_resolve, reject) => {
                options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            })
    );
}

describe('readFirebaseRealtimeDatabase', () => {
    it('serializes every supported query option and returns JSON', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json({ one: true }));
        vi.stubGlobal('fetch', fetch);

        await expect(
            readFirebaseRealtimeDatabase('https://firebase.test/hidden', 1000, 'test-agent', 'urls', {
                orderBy: '$key',
                limitToFirst: 2,
                limitToLast: 3,
                startAt: 'a',
                endAt: 4,
                endBefore: 'z',
                shallow: true
            })
        ).resolves.toEqual({ data: { one: true }, error: false });

        const [requestUrl, options] = fetch.mock.calls[0] as [string, RequestInit];
        const url = new URL(requestUrl);
        expect(url.origin + url.pathname).toBe('https://firebase.test/hidden/urls.json');
        expect(url.searchParams.get('orderBy')).toBe('"$key"');
        expect(url.searchParams.get('limitToFirst')).toBe('2');
        expect(url.searchParams.get('limitToLast')).toBe('3');
        expect(url.searchParams.get('startAt')).toBe('"a"');
        expect(url.searchParams.get('endAt')).toBe('4');
        expect(url.searchParams.get('endBefore')).toBe('"z"');
        expect(url.searchParams.get('shallow')).toBe('true');
        expect(new Headers(options.headers).get('User-Agent')).toBe('test-agent');
    });

    it('reads the database root and omits falsy limit options', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json(null));
        vi.stubGlobal('fetch', fetch);

        await expect(
            readFirebaseRealtimeDatabase('https://firebase.test', 1000, 'agent', undefined, {
                limitToFirst: 0,
                limitToLast: 0
            })
        ).resolves.toEqual({ data: null, error: false });
        expect(fetch.mock.calls[0]?.[0]).toBe('https://firebase.test.json?');
    });

    it('returns an error on non-success HTTP responses and thrown failures', async () => {
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
        await expect(readFirebaseRealtimeDatabase('https://firebase.test', 1000, 'agent')).resolves.toEqual({
            data: null,
            error: true
        });
        expect(log).toHaveBeenCalledWith('[ERROR] Read operation failed: Firebase request returned status 503.');

        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
        await expect(readFirebaseRealtimeDatabase('https://firebase.test', 1000, 'agent')).resolves.toEqual({
            data: null,
            error: true
        });
        expect(log).toHaveBeenCalledWith('[ERROR] Read operation failed: Firebase request failed.');
    });

    it('aborts timed-out requests and clears the timeout', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('fetch', abortingFetch());
        const pending = readFirebaseRealtimeDatabase('https://firebase.test', 10, 'agent');

        await vi.advanceTimersByTimeAsync(10);

        await expect(pending).resolves.toEqual({ data: null, error: true });
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('writeFirebaseRealtimeDatabase', () => {
    it('writes JSON and returns its response for non-counter paths', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json({ written: true }));
        vi.stubGlobal('fetch', fetch);
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

        await expect(
            writeFirebaseRealtimeDatabase('https://firebase.test', 1000, 'agent', 'urls/id', { value: 1 })
        ).resolves.toEqual({ written: true });

        expect(fetch).toHaveBeenCalledWith(
            'https://firebase.test/urls/id.json',
            expect.objectContaining({ method: 'PUT', body: '{"value":1}' })
        );
        expect(log).toHaveBeenCalledWith('[INFO] Link written successfully to urls/id.');
    });

    it('suppresses success logs for the counter path and returns null for HTTP or network failures', async () => {
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ count: 1 })));
        await writeFirebaseRealtimeDatabase('https://firebase.test', 1000, 'agent', 'meta/_url_counter', 1);
        expect(log).not.toHaveBeenCalled();

        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 500 })));
        await expect(
            writeFirebaseRealtimeDatabase('https://firebase.test', 1000, 'agent', 'urls/id', {})
        ).resolves.toBe(null);

        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
        await expect(
            writeFirebaseRealtimeDatabase('https://firebase.test', 1000, 'agent', 'urls/id', {})
        ).resolves.toBe(null);
        expect(log).toHaveBeenCalledWith('[ERROR] Failed to write to urls/id.');
    });

    it('aborts timed-out writes and clears the timeout', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('fetch', abortingFetch());
        const pending = writeFirebaseRealtimeDatabase('https://firebase.test', 10, 'agent', 'urls/id', {});

        await vi.advanceTimersByTimeAsync(10);

        await expect(pending).resolves.toBe(null);
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('deleteFirebaseRealtimeDatabase', () => {
    it('returns true and logs successful deletion', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

        await expect(deleteFirebaseRealtimeDatabase('https://firebase.test', 1000, 'agent', 'urls/id')).resolves.toBe(
            true
        );
        expect(log).toHaveBeenCalledWith('[INFO] Link at urls/id deleted successfully.');
    });

    it('logs unsuccessful HTTP responses and catches network failures', async () => {
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
        await expect(deleteFirebaseRealtimeDatabase('https://firebase.test', 1000, 'agent', 'urls/id')).resolves.toBe(
            false
        );
        expect(log).toHaveBeenCalledWith('[WARN] Failed to delete link at urls/id (status 404).');

        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
        await expect(deleteFirebaseRealtimeDatabase('https://firebase.test', 1000, 'agent', 'urls/id')).resolves.toBe(
            false
        );
        expect(log).toHaveBeenCalledWith('[ERROR] Failed to delete link at urls/id.');
    });

    it('aborts timed-out deletions and clears the timeout', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('fetch', abortingFetch());
        const pending = deleteFirebaseRealtimeDatabase('https://firebase.test', 10, 'agent', 'urls/id');

        await vi.advanceTimersByTimeAsync(10);

        await expect(pending).resolves.toBe(false);
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('incrementFirebaseCounter', () => {
    it('sends an atomic increment and returns the HTTP result', async () => {
        const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
        vi.stubGlobal('fetch', fetch);

        await expect(incrementFirebaseCounter('https://firebase.test', 1000, 'agent', 'meta', -1)).resolves.toBe(true);

        expect(fetch).toHaveBeenCalledWith(
            'https://firebase.test/meta.json',
            expect.objectContaining({
                method: 'PATCH',
                body: JSON.stringify({ _url_counter: { '.sv': { increment: -1 } } })
            })
        );
    });

    it('returns false for HTTP errors and catches network failures', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 500 })));
        await expect(incrementFirebaseCounter('https://firebase.test', 1000, 'agent', 'meta', 1)).resolves.toBe(false);

        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
        await expect(incrementFirebaseCounter('https://firebase.test', 1000, 'agent', 'meta', 1)).resolves.toBe(false);
        expect(log).toHaveBeenCalledWith('[ERROR] Failed to update Firebase links counter.');
    });

    it('aborts timed-out counter updates and clears the timeout', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('fetch', abortingFetch());
        const pending = incrementFirebaseCounter('https://firebase.test', 10, 'agent', 'meta', 1);

        await vi.advanceTimersByTimeAsync(10);

        await expect(pending).resolves.toBe(false);
        expect(vi.getTimerCount()).toBe(0);
    });
});
