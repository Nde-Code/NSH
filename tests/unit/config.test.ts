import { describe, expect, it } from 'vitest';

import { config } from '../../config.ts';

describe('application configuration', () => {
    it('exposes valid limits for URL creation, pagination, and rate limiting', () => {
        expect(config.SHORT_URL_ID_LENGTH).toBeGreaterThan(0);
        expect(config.MAX_URL_LENGTH).toBeGreaterThan(0);
        expect(config.MAX_DAILY_WRITES).toBeGreaterThan(0);
        expect(config.RATE_LIMIT_INTERVAL_S).toBeGreaterThan(0);
        expect(config.MAX_NUMBER_OF_LINKS_COUNT).toBeGreaterThanOrEqual(config.DEFAULT_NUMBER_OF_LINKS_FROM_COUNT);
        expect(config.USER_AGENT).toContain('Nde-Code/NSH');
    });
});
