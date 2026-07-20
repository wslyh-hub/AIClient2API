import {
    assertAccessPolicySelection,
    enforceRequestedProvider
} from '../src/auth/access-policy.js';
import { authenticateClientKey } from '../src/plugins/default-auth/index.js';
import { handleError } from '../src/utils/common.js';

const policy = {
    keyId: 'key-1',
    provider: 'gemini-cli-oauth',
    accountUuid: 'account-1',
    strictProvider: true,
    strictAccount: true
};

describe('provider-bound authentication', () => {
    test('returns a frozen policy for a managed API key', async () => {
        const manager = { authenticate: jest.fn().mockResolvedValue(policy) };
        const result = await authenticateClientKey(
            { headers: { authorization: 'Bearer managed-key' } },
            new URL('http://localhost/v1/models'),
            {},
            { manager }
        );

        expect(result).toEqual(policy);
        expect(Object.isFrozen(result)).toBe(true);
        expect(manager.authenticate).toHaveBeenCalledWith('managed-key');
    });

    test('accepts a matching legacy key only when its binding is valid', async () => {
        const config = {
            REQUIRED_API_KEY: 'legacy-key',
            REQUIRED_API_KEY_BINDING: { provider: 'claude-custom', accountUuid: null }
        };
        const result = await authenticateClientKey(
            { headers: { 'x-api-key': 'legacy-key' } },
            new URL('http://localhost/v1/messages'),
            config,
            {
                manager: { authenticate: jest.fn().mockResolvedValue(null) },
                isProviderValid: provider => provider === 'claude-custom',
                accountBelongsToProvider: () => false
            }
        );

        expect(result).toMatchObject({ keyId: 'legacy', provider: 'claude-custom' });
    });

    test('rejects a managed or legacy key that cannot produce a policy', async () => {
        const result = await authenticateClientKey(
            { headers: { 'x-goog-api-key': 'wrong' } },
            new URL('http://localhost/v1beta/models'),
            { REQUIRED_API_KEY: 'legacy-key' },
            { manager: { authenticate: jest.fn().mockResolvedValue(null) } }
        );
        expect(result).toBeNull();
    });
});

describe('access policy enforcement', () => {
    test('uses the bound provider when the request has no explicit provider', () => {
        expect(enforceRequestedProvider(policy, null)).toBe('gemini-cli-oauth');
    });

    test('accepts the same explicitly requested provider', () => {
        expect(enforceRequestedProvider(policy, 'gemini-cli-oauth')).toBe('gemini-cli-oauth');
    });

    test('rejects a conflicting provider path, header, or auto route', () => {
        for (const requested of ['claude-custom', 'auto']) {
            expect(() => enforceRequestedProvider(policy, requested)).toThrow(expect.objectContaining({
                status: 403,
                code: 'PROVIDER_NOT_ALLOWED'
            }));
        }
    });

    test('revalidates the final provider and fixed account selection', () => {
        expect(() => assertAccessPolicySelection(policy, 'claude-custom', 'account-1'))
            .toThrow(expect.objectContaining({ status: 403, code: 'CROSS_PROVIDER_ROUTING_DENIED' }));
        expect(() => assertAccessPolicySelection(policy, 'gemini-cli-oauth', 'account-2'))
            .toThrow(expect.objectContaining({ status: 503, code: 'BOUND_ACCOUNT_UNAVAILABLE' }));
        expect(assertAccessPolicySelection(policy, 'gemini-cli-oauth', 'account-1')).toBe(true);
    });

    test('preserves symbolic policy error codes in protocol responses', () => {
        const res = {
            headersSent: false,
            writableEnded: false,
            destroyed: false,
            writeHead: jest.fn(),
            end: jest.fn()
        };
        let error;
        try {
            enforceRequestedProvider(policy, 'claude-custom');
        } catch (caught) {
            error = caught;
        }

        handleError(res, error, 'gemini-cli-oauth', 'openai');
        expect(JSON.parse(res.end.mock.calls[0][0]).error.code).toBe('PROVIDER_NOT_ALLOWED');
    });
});
