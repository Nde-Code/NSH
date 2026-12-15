import { printLogLine } from '../utils.ts';

export async function incrementFirebaseCounter(
    secretDatabaseBaseUrl: string,
    timeoutMs: number,
    userAgent: string,
    databasePath: string,
    incrementBy: number
): Promise<boolean> {
    const requestUrl: string = `${secretDatabaseBaseUrl}/${databasePath}.json`;

    const controller = new AbortController();

    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(requestUrl, {
            method: 'PATCH',

            headers: {
                'Content-Type': 'application/json',

                'User-Agent': userAgent
            },

            body: JSON.stringify({ _url_counter: { '.sv': { increment: incrementBy } } }),

            signal: controller.signal
        });

        return response.ok;
    } catch (_err) {
        printLogLine('ERROR', 'Failed to update Firebase links counter.');

        return false;
    } finally {
        clearTimeout(timeoutHandle);
    }
}
