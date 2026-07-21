import {
    buildPotluckAccessPolicy,
    getRoutingStatus,
    normalizeProviderBindings,
    validateProviderBindings
} from '../src/plugins/api-potluck/routing-policy.js';

describe('api-potluck provider bindings', () => {
    const providerPools = {
        'openai-codex-oauth': [
            { uuid: 'codex-a' },
            { uuid: 'codex-b' }
        ],
        'openai-custom': [
            { uuid: 'custom-a' }
        ]
    };

    test('normalizes ordered providers and deduplicates selected UUIDs', () => {
        expect(normalizeProviderBindings([
            {
                provider: 'openai-codex-oauth',
                accountMode: 'selected',
                accountUuids: ['codex-a', 'codex-a', 'codex-b']
            },
            {
                provider: 'openai-custom',
                accountMode: 'all',
                accountUuids: ['custom-a']
            }
        ])).toEqual([
            {
                provider: 'openai-codex-oauth',
                accountMode: 'selected',
                accountUuids: ['codex-a', 'codex-b']
            },
            {
                provider: 'openai-custom',
                accountMode: 'all',
                accountUuids: []
            }
        ]);
    });

    test('rejects duplicate providers, empty selected pools, and cross-provider UUIDs', () => {
        expect(() => validateProviderBindings([], providerPools)).toThrow(/at least one provider/i);

        expect(() => validateProviderBindings([
            { provider: 'missing-provider', accountMode: 'all', accountUuids: [] }
        ], providerPools)).toThrow(/does not exist/i);

        expect(() => validateProviderBindings([
            { provider: 'openai-custom', accountMode: 'all', accountUuids: [] },
            { provider: 'openai-custom', accountMode: 'all', accountUuids: [] }
        ], providerPools)).toThrow(/duplicate/i);

        expect(() => validateProviderBindings([
            { provider: 'openai-custom', accountMode: 'selected', accountUuids: [] }
        ], providerPools)).toThrow(/at least one/i);

        expect(() => validateProviderBindings([
            { provider: 'openai-custom', accountMode: 'selected', accountUuids: ['codex-a'] }
        ], providerPools)).toThrow(/does not belong/i);

        expect(() => validateProviderBindings([
            { provider: 'openai-custom', accountMode: 'unexpected', accountUuids: [] }
        ], providerPools)).toThrow(/accountMode/i);
    });

    test('builds an ordered access policy while leaving legacy keys unbound', () => {
        const bindings = validateProviderBindings([
            { provider: 'openai-codex-oauth', accountMode: 'selected', accountUuids: ['codex-a'] },
            { provider: 'openai-custom', accountMode: 'all', accountUuids: [] }
        ], providerPools);

        expect(buildPotluckAccessPolicy('maki_test', { providerBindings: bindings })).toEqual({
            keyId: 'maki_test',
            providerBindings: bindings,
            allowModelFallbackOutsideBindings: true
        });
        expect(buildPotluckAccessPolicy('maki_legacy', {})).toBeNull();
    });

    test('reports ready, invalid, and legacy routing states', () => {
        expect(getRoutingStatus({}, providerPools)).toMatchObject({ routingStatus: 'unbound', bound: false });
        expect(getRoutingStatus({
            providerBindings: [
                { provider: 'openai-custom', accountMode: 'selected', accountUuids: ['custom-a'] }
            ]
        }, providerPools)).toMatchObject({ routingStatus: 'ready', bound: true });
        expect(getRoutingStatus({
            providerBindings: [
                { provider: 'openai-custom', accountMode: 'selected', accountUuids: ['missing'] },
                { provider: 'removed-provider', accountMode: 'all', accountUuids: [] }
            ]
        }, providerPools)).toMatchObject({
            routingStatus: 'invalid',
            missingAccountUuids: { 'openai-custom': ['missing'] },
            invalidProviders: ['removed-provider']
        });
    });
});
