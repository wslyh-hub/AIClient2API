import { isNonRetryableClientError } from '../src/utils/common.js';

describe('credential switch error policy', () => {
    test.each([400, 404, 409, 422])('does not retry ordinary client error %s', status => {
        expect(isNonRetryableClientError({ response: { status } })).toBe(true);
    });

    test.each([401, 403, 408, 429, 500, 503])('allows recoverable error %s', status => {
        expect(isNonRetryableClientError({ response: { status } })).toBe(false);
    });

    test('honors an adapter explicit credential switch signal', () => {
        expect(isNonRetryableClientError({
            response: { status: 402 },
            shouldSwitchCredential: true
        })).toBe(false);
    });
});
