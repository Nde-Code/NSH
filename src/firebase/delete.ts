import { printLogLine } from '../utils.ts';

export async function deleteFirebaseRealtimeDatabase(
    secretDatabaseBaseUrl: string,
    timeoutMs: number,
    userAgent: string,
    databasePath: string
): Promise<boolean> {
    const requestUrl: string = `${secretDatabaseBaseUrl}/${databasePath}.json`;

    const controller = new AbortController();

    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(requestUrl, {
            method: 'DELETE',

            headers: { 'User-Agent': userAgent },

            signal: controller.signal
        });

        if (response.ok) printLogLine('INFO', `Link at ${databasePath} deleted successfully.`);
        else printLogLine('WARN', `Failed to delete link at ${databasePath} (status ${response.status}).`);

        return response.ok;
    } catch (_err) {
        printLogLine('ERROR', `Failed to delete link at ${databasePath}.`);

        return false;
    } finally {
        clearTimeout(timeoutHandle);
    }
}
