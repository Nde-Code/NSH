import { printLogLine } from '../utils.ts';

import { readFirebaseRealtimeDatabase } from './read.ts';

export type LinkVerificationStatus = 'already_verified' | 'verified_now' | 'not_found' | 'error';

type FirebaseLinkVerificationData = { is_verified?: boolean };

export async function markLinkAsVerified(
    secretDatabaseBaseUrl: string,
    timeoutMs: number,
    userAgent: string,
    databasePath: string
): Promise<LinkVerificationStatus> {
    const { data: currentLinkData, error } = await readFirebaseRealtimeDatabase<FirebaseLinkVerificationData>(
        secretDatabaseBaseUrl,
        timeoutMs,
        userAgent,
        databasePath
    );

    if (error) return 'error';

    if (!currentLinkData) return 'not_found';

    if (currentLinkData.is_verified === true) return 'already_verified';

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

            body: JSON.stringify({ is_verified: true }),

            signal: controller.signal
        });

        if (response.ok) {
            printLogLine('INFO', `Link at ${databasePath} verified successfully.`);

            return 'verified_now';
        }

        return 'error';
    } catch (_err) {
        printLogLine('ERROR', `Failed to verify link at ${databasePath}.`);

        return 'error';
    } finally {
        clearTimeout(timeoutHandle);
    }
}
