import {
    assertAccessPolicySelection,
    enforceRequestedProvider,
    getAccessPolicySelectionOptions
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

    test('accepts a matching system key without a provider binding', async () => {
        const config = {
            REQUIRED_API_KEY: 'system-key'
        };
        const result = await authenticateClientKey(
            { headers: { 'x-api-key': 'system-key' } },
            new URL('http://localhost/v1/messages'),
            config,
            {
                manager: { authenticate: jest.fn().mockResolvedValue(null) },
                isProviderValid: () => false,
                accountBelongsToProvider: () => false
            }
        );

        expect(result).toEqual({
            keyId: 'legacy',
            system: true,
            unrestricted: true,
            legacy: true
        });
        expect(Object.isFrozen(result)).toBe(true);
    });

    test('gives the system key precedence over a colliding managed key', async () => {
        const manager = { authenticate: jest.fn().mockResolvedValue(policy) };
        const result = await authenticateClientKey(
            { headers: { authorization: 'Bearer shared-key' } },
            new URL('http://localhost/v1/models'),
            { REQUIRED_API_KEY: 'shared-key' },
            { manager }
        );

        expect(result).toMatchObject({ system: true, unrestricted: true });
        expect(manager.authenticate).not.toHaveBeenCalled();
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

describe('unrestricted system access policy', () => {
    const systemPolicy = {
        keyId: 'legacy',
        system: true,
        unrestricted: true,
        legacy: true
    };

    test('accepts every explicitly requested provider', () => {
        expect(enforceRequestedProvider(systemPolicy, 'openai-codex-oauth')).toBe('openai-codex-oauth');
        expect(enforceRequestedProvider(systemPolicy, 'claude-custom')).toBe('claude-custom');
        expect(enforceRequestedProvider(systemPolicy, null)).toBeNull();
    });

    test('accepts every final provider and account selection', () => {
        expect(assertAccessPolicySelection(systemPolicy, 'openai-custom', 'uuid-a')).toBe(true);
        expect(assertAccessPolicySelection(systemPolicy, 'gemini-cli-oauth', 'uuid-b')).toBe(true);
    });

    test('leaves provider fallback and account-pool selection options unchanged', () => {
        const options = { acquireSlot: true, excludeUuids: ['uuid-c'] };
        expect(getAccessPolicySelectionOptions({
            ACCESS_POLICY: systemPolicy,
            MODEL_PROVIDER: 'openai-codex-oauth'
        }, options)).toBe(options);
    });
});

describe('ordered multi-provider access policy', () => {
    const multiPolicy = {
        keyId: 'maki_multi',
        providerBindings: [
            { provider: 'provider-a', accountMode: 'selected', accountUuids: ['a-1', 'a-2'] },
            { provider: 'provider-b', accountMode: 'all', accountUuids: [] },
            { provider: 'provider-c', accountMode: 'selected', accountUuids: ['c-1'] }
        ],
        allowModelFallbackOutsideBindings: true
    };

    test('defaults to the first provider and accepts any explicitly bound provider', () => {
        expect(enforceRequestedProvider(multiPolicy, null)).toBe('provider-a');
        expect(enforceRequestedProvider(multiPolicy, 'provider-b')).toBe('provider-b');
        expect(() => enforceRequestedProvider(multiPolicy, 'provider-x')).toThrow(expect.objectContaining({
            status: 403,
            code: 'PROVIDER_NOT_ALLOWED'
        }));
    });

    test('rotates the provider order from the explicitly requested provider', () => {
        expect(getAccessPolicySelectionOptions({
            ACCESS_POLICY: multiPolicy,
            MODEL_PROVIDER: 'provider-b'
        })).toMatchObject({
            providerOrder: ['provider-b', 'provider-c', 'provider-a'],
            accountUuidsByProvider: {
                'provider-a': ['a-1', 'a-2'],
                'provider-b': null,
                'provider-c': ['c-1']
            },
            allowModelFallbackOutsideBindings: true
        });
    });

    test('accepts bound selections and only permits unbound providers for model fallback', () => {
        expect(assertAccessPolicySelection(multiPolicy, 'provider-a', 'a-2')).toBe(true);
        expect(() => assertAccessPolicySelection(multiPolicy, 'provider-a', 'outside'))
            .toThrow(expect.objectContaining({ code: 'BOUND_ACCOUNT_UNAVAILABLE' }));
        expect(() => assertAccessPolicySelection(multiPolicy, 'provider-x', 'x-1'))
            .toThrow(expect.objectContaining({ code: 'CROSS_PROVIDER_ROUTING_DENIED' }));
        expect(assertAccessPolicySelection(multiPolicy, 'provider-x', 'x-1', { isModelFallback: true })).toBe(true);
    });
});
