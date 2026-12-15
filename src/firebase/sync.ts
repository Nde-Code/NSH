import { readFirebaseRealtimeDatabase } from './read.ts';

import { printLogLine } from '../utils.ts';

export async function syncCounterWithDatabase(
    secretDatabaseBaseUrl: string,
    timeoutMs: number,
    userAgent: string
): Promise<{ actualCount: number; success: boolean }> {
    const { data, error } = await readFirebaseRealtimeDatabase<Record<string, unknown>>(
        secretDatabaseBaseUrl,
        timeoutMs,
        userAgent,
        'urls',
        { shallow: true }
    );

    if (error) return { actualCount: 0, success: false };

    const actualCount = data ? Object.keys(data).length : 0;

    const requestUrl: string = `${secretDatabaseBaseUrl}/meta.json`;

    const controller = new AbortController();

    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(requestUrl, {
            method: 'PATCH',

            headers: {
                'Content-Type': 'application/json',

                'User-Agent': userAgent
            },

            body: JSON.stringify({ _url_counter: actualCount }),

            signal: controller.signal
        });

        return { actualCount, success: response.ok };
    } catch (_err) {
        printLogLine('ERROR', 'Failed to update URL counter in metadata.');

        return { actualCount, success: false };
    } finally {
        clearTimeout(timeoutHandle);
    }
}
