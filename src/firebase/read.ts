import { printLogLine } from '../utils.ts';

interface FirebaseQueryOptions {
    orderBy?: string;

    limitToFirst?: number;

    limitToLast?: number;

    startAt?: string | number;

    endAt?: string | number;

    endBefore?: string | number;

    shallow?: boolean;
}

export type FirebaseReadResult<T> = {
    data: T | null;

    error: boolean;
};

export async function readFirebaseRealtimeDatabase<T>(
    secretDatabaseBaseUrl: string,
    timeoutMs: number,
    userAgent: string,
    databasePath?: string,
    options?: FirebaseQueryOptions
): Promise<FirebaseReadResult<T>> {
    const controller = new AbortController();

    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

    try {
        let requestUrl: string = `${secretDatabaseBaseUrl}${databasePath ? '/' + databasePath : ''}.json`;

        if (options) {
            const params: URLSearchParams = new URLSearchParams();

            if (options.orderBy) params.append('orderBy', JSON.stringify(options.orderBy));

            if (options.limitToFirst) params.append('limitToFirst', options.limitToFirst.toString());

            if (options.limitToLast) params.append('limitToLast', options.limitToLast.toString());

            if (options.startAt !== undefined) params.append('startAt', JSON.stringify(options.startAt));

            if (options.endAt !== undefined) params.append('endAt', JSON.stringify(options.endAt));

            if (options.endBefore !== undefined) params.append('endBefore', JSON.stringify(options.endBefore));

            if (options.shallow !== undefined) params.append('shallow', 'true');

            requestUrl += `?${params.toString()}`;
        }

        const response = await fetch(requestUrl, {
            method: 'GET',

            headers: { 'User-Agent': userAgent },

            signal: controller.signal
        });

        if (!response.ok) {
            printLogLine('ERROR', `Read operation failed: Firebase request returned status ${response.status}.`);

            return { data: null, error: true };
        }

        const resultData: T = await response.json();

        return { data: resultData, error: false };
    } catch (_err) {
        printLogLine('ERROR', 'Read operation failed: Firebase request failed.');

        return { data: null, error: true };
    } finally {
        clearTimeout(timeoutHandle);
    }
}
