import { printLogLine } from '../utils.ts';

export async function writeFirebaseRealtimeDatabase<T = unknown, U = unknown>(
    secretDatabaseBaseUrl: string,
    timeoutMs: number,
    userAgent: string,
    databasePath: string,
    data: U
): Promise<T | null> {
    const requestUrl: string = `${secretDatabaseBaseUrl}/${databasePath}.json`;

    const controller = new AbortController();

    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(requestUrl, {
            method: 'PUT',

            headers: {
                'Content-Type': 'application/json',

                'User-Agent': userAgent
            },

            body: JSON.stringify(data),

            signal: controller.signal
        });

        if (!response.ok) return null;

        if (databasePath !== 'meta/_url_counter') printLogLine('INFO', `Link written successfully to ${databasePath}.`);

        return (await response.json()) as T;
    } catch (_err) {
        printLogLine('ERROR', `Failed to write to ${databasePath}.`);

        return null;
    } finally {
        clearTimeout(timeoutHandle);
    }
}
