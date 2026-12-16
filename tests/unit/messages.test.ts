import { describe, expect, it } from 'vitest';

import { MSG } from '../../src/messages.ts';

describe('write quota messages', () => {
    it('uses singular and plural reset units', () => {
        expect(MSG.WRITE_LIMIT_EXCEEDED(2, 1).warning).toContain('1 day.');
        expect(MSG.WRITE_LIMIT_EXCEEDED(2, 2).warning).toContain('2 days.');
    });
});
