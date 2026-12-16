import { afterEach, describe, expect, it, vi } from 'vitest';

import { readFirebaseRealtimeDatabase } from '../../src/firebase/read.ts';

vi.mock('../../src/firebase/read.ts', () => ({
    readFirebaseRealtimeDatabase: vi.fn()
}));

import { markLinkAsVerified } from '../../src/firebase/verify.ts';
import { syncCounterWithDatabase } from '../../src/firebase/sync.ts';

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

describe('markLinkAsVerified', () => {
    const args = ['https://firebase.test', 1000, 'agent', 'urls/id'] as const;

    it('returns read errors and missing links without issuing a PATCH', async () => {
        vi.mocked(readFirebaseRealtimeDatabase).mockResolvedValue({ data: null, error: true });
        await expect(markLinkAsVerified(...args)).resolves.toBe('error');

        vi.mocked(readFirebaseRealtimeDatabase).mockResolvedValue({ data: null, error: false });
        await expect(markLinkAsVerified(...args)).resolves.toBe('not_found');
    });

    it('does not patch a link that is already verified', async () => {
        vi.mocked(readFirebaseRealtimeDatabase).mockResolvedValue({
            data: { is_verified: true },
            error: false
        });
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);

        await expect(markLinkAsVerified(...args)).resolves.toBe('already_verified');
        expect(fetch).not.toHaveBeenCalled();
    });

    it('patches an unverified link and reports the HTTP result', async () => {
        vi.mocked(readFirebaseRealtimeDatabase).mockResolvedValue({
            data: { is_verified: false },
            error: false
        });
        const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
        vi.stubGlobal('fetch', fetch);
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

        await expect(markLinkAsVerified(...args)).resolves.toBe('verified_now');
        expect(fetch).toHaveBeenCalledWith(
            'https://firebase.test/urls/id.json',
            expect.objectContaining({ method: 'PATCH', body: '{"is_verified":true}' })
        );
        expect(log).toHaveBeenCalledWith('[INFO] Link at urls/id verified successfully.');

        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 500 })));
        await expect(markLinkAsVerified(...args)).resolves.toBe('error');
    });

    it('catches network failures when patching', async () => {
        vi.mocked(readFirebaseRealtimeDatabase).mockResolvedValue({
            data: {},
            error: false
        });
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

        await expect(markLinkAsVerified(...args)).resolves.toBe('error');
        expect(log).toHaveBeenCalledWith('[ERROR] Failed to verify link at urls/id.');
    });

    it('aborts timed-out verification requests and clears the timeout', async () => {
        vi.useFakeTimers();
        vi.mocked(readFirebaseRealtimeDatabase).mockResolvedValue({
            data: { is_verified: false },
            error: false
        });
        vi.stubGlobal('fetch', abortingFetch());
        const pending = markLinkAsVerified('https://firebase.test', 10, 'agent', 'urls/id');

        await vi.advanceTimersByTimeAsync(10);

        await expect(pending).resolves.toBe('error');
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('syncCounterWithDatabase', () => {
    it('stops when the Firebase read fails', async () => {
        vi.mocked(readFirebaseRealtimeDatabase).mockResolvedValue({ data: null, error: true });
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);

        await expect(syncCounterWithDatabase('https://firebase.test', 1000, 'agent')).resolves.toEqual({
            actualCount: 0,
            success: false
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it('writes the number of records and reports the HTTP status', async () => {
        vi.mocked(readFirebaseRealtimeDatabase).mockResolvedValue({
            data: { first: {}, second: {} },
            error: false
        });
        const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
        vi.stubGlobal('fetch', fetch);

        await expect(syncCounterWithDatabase('https://firebase.test', 1000, 'agent')).resolves.toEqual({
            actualCount: 2,
            success: true
        });
        expect(fetch).toHaveBeenCalledWith(
            'https://firebase.test/meta.json',
            expect.objectContaining({ method: 'PATCH', body: '{"_url_counter":2}' })
        );

        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 500 })));
        await expect(syncCounterWithDatabase('https://firebase.test', 1000, 'agent')).resolves.toEqual({
            actualCount: 2,
            success: false
        });
    });

    it('counts an empty database and catches network failures', async () => {
        vi.mocked(readFirebaseRealtimeDatabase).mockResolvedValue({ data: null, error: false });
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

        await expect(syncCounterWithDatabase('https://firebase.test', 1000, 'agent')).resolves.toEqual({
            actualCount: 0,
            success: false
        });
        expect(log).toHaveBeenCalledWith('[ERROR] Failed to update URL counter in metadata.');
    });

    it('aborts timed-out counter synchronization and clears the timeout', async () => {
        vi.useFakeTimers();
        vi.mocked(readFirebaseRealtimeDatabase).mockResolvedValue({
            data: {},
            error: false
        });
        vi.stubGlobal('fetch', abortingFetch());
        const pending = syncCounterWithDatabase('https://firebase.test', 10, 'agent');

        await vi.advanceTimersByTimeAsync(10);

        await expect(pending).resolves.toEqual({ actualCount: 0, success: false });
        expect(vi.getTimerCount()).toBe(0);
    });
});
