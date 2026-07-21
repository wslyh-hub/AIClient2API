jest.mock('../src/providers/adapter.js', () => ({
    getServiceAdapter: jest.fn(),
    getRegisteredProviders: jest.fn().mockReturnValue([]),
    invalidateServiceAdapter: jest.fn()
}));

import { ProviderPoolManager } from '../src/providers/provider-pool-manager.js';

function createManager() {
    const manager = Object.create(ProviderPoolManager.prototype);
    manager.providerStatus = {
        'gemini-cli-oauth': [
            {
                uuid: 'account-1',
                config: {
                    uuid: 'account-1',
                    customName: 'Bound',
                    isHealthy: true,
                    isDisabled: false,
                    needsRefresh: false,
                    supportedModels: ['gemini-2.5-pro'],
                    usageCount: 0
                }
            },
            {
                uuid: 'account-2',
                config: {
                    uuid: 'account-2',
                    customName: 'Other',
                    isHealthy: true,
                    isDisabled: false,
                    needsRefresh: false,
                    supportedModels: ['gemini-2.5-pro'],
                    usageCount: 0
                }
            }
        ]
    };
    manager._selectionSequence = 0;
    manager._checkAndRecoverScheduledProviders = jest.fn();
    manager._calculateNodeScore = jest.fn().mockReturnValue(0);
    manager._debouncedSave = jest.fn();
    manager._getDisplayName = config => config.customName;
    manager._log = jest.fn();
    return manager;
}

describe('provider pool account binding', () => {
    test('selects only the required UUID', () => {
        const manager = createManager();
        const selected = manager._doSelectProvider('gemini-cli-oauth', 'gemini-2.5-pro', {
            requiredUuid: 'account-2',
            skipUsageCount: true
        });
        expect(selected.uuid).toBe('account-2');
    });

    test('does not switch when the required account is unavailable', () => {
        const manager = createManager();
        manager.providerStatus['gemini-cli-oauth'][0].config.isDisabled = true;

        expect(() => manager._doSelectProvider('gemini-cli-oauth', 'gemini-2.5-pro', {
            requiredUuid: 'account-1'
        })).toThrow(expect.objectContaining({
            status: 503,
            code: 'BOUND_ACCOUNT_UNAVAILABLE'
        }));
    });

    test('reports an unsupported model for the required account', () => {
        const manager = createManager();
        expect(() => manager._doSelectProvider('gemini-cli-oauth', 'gemini-flash', {
            requiredUuid: 'account-1'
        })).toThrow(expect.objectContaining({
            status: 400,
            code: 'BOUND_ACCOUNT_MODEL_UNSUPPORTED'
        }));
    });

    test('strict provider mode never enters a configured provider fallback chain', async () => {
        const manager = createManager();
        manager.providerStatus['claude-custom'] = [{ uuid: 'claude-1', config: {} }];
        manager.fallbackChain = { 'gemini-cli-oauth': ['claude-custom'] };
        manager.modelFallbackMapping = {};
        manager.acquireSlot = jest.fn(async provider => provider === 'claude-custom' ? { uuid: 'claude-1' } : null);

        expect(await manager.acquireSlotWithFallback('gemini-cli-oauth', 'gemini-2.5-pro', { strictProvider: true }))
            .toBeNull();
        expect(manager.acquireSlot).toHaveBeenCalledTimes(1);
        expect(manager.acquireSlot).toHaveBeenCalledWith('gemini-cli-oauth', 'gemini-2.5-pro', { strictProvider: true });
    });

    test('selects only from an allowed UUID subset', () => {
        const manager = createManager();
        const selected = manager._doSelectProvider('gemini-cli-oauth', 'gemini-2.5-pro', {
            allowedUuids: ['account-2'],
            skipUsageCount: true
        });
        expect(selected.uuid).toBe('account-2');
    });

    test('uses the key provider order instead of the global provider fallback chain', async () => {
        const manager = createManager();
        manager.providerStatus['provider-b'] = [{ uuid: 'b-1', config: { uuid: 'b-1' } }];
        manager.providerStatus['provider-c'] = [{ uuid: 'c-1', config: { uuid: 'c-1' } }];
        manager.providerStatus['global-only'] = [{ uuid: 'g-1', config: { uuid: 'g-1' } }];
        manager.fallbackChain = { 'provider-b': ['global-only'] };
        manager.modelFallbackMapping = {};
        manager.acquireSlot = jest.fn(async (provider, model, options) => {
            if (provider === 'provider-b') return null;
            if (provider === 'provider-c') return { uuid: 'c-1' };
            return { uuid: 'unexpected' };
        });

        const result = await manager.acquireSlotWithFallback('provider-b', 'model-1', {
            providerOrder: ['provider-b', 'provider-c'],
            accountUuidsByProvider: { 'provider-b': ['b-1'], 'provider-c': null },
            allowModelFallbackOutsideBindings: true
        });

        expect(result.actualProviderType).toBe('provider-c');
        expect(manager.acquireSlot.mock.calls.map(call => call[0])).toEqual(['provider-b', 'provider-c']);
        expect(manager.acquireSlot.mock.calls[0][2]).toMatchObject({ allowedUuids: ['b-1'] });
        expect(manager.acquireSlot.mock.calls[1][2]).toMatchObject({ allowedUuids: null });
    });

    test('honors an explicit bound order across provider protocols', async () => {
        const manager = createManager();
        manager.providerStatus['claude-custom'] = [{ uuid: 'claude-1', config: { uuid: 'claude-1' } }];
        manager.fallbackChain = {};
        manager.modelFallbackMapping = {};
        manager.acquireSlot = jest.fn(async provider =>
            provider === 'claude-custom' ? { uuid: 'claude-1' } : null
        );

        const result = await manager.acquireSlotWithFallback('gemini-cli-oauth', 'shared-model', {
            providerOrder: ['gemini-cli-oauth', 'claude-custom'],
            accountUuidsByProvider: { 'gemini-cli-oauth': ['account-1'], 'claude-custom': null }
        });

        expect(result.actualProviderType).toBe('claude-custom');
        expect(manager.acquireSlot.mock.calls.map(call => call[0]))
            .toEqual(['gemini-cli-oauth', 'claude-custom']);
    });

    test('allows an unbound model fallback target with its full account pool', async () => {
        const manager = createManager();
        manager.providerStatus['provider-a'] = [{ uuid: 'a-1', config: { uuid: 'a-1' } }];
        manager.providerStatus['provider-x'] = [{ uuid: 'x-1', config: { uuid: 'x-1' } }];
        manager.fallbackChain = {};
        manager.modelFallbackMapping = {
            'gpt-5.5': { targetProviderType: 'provider-x', targetModel: 'qwen3.7-plus' }
        };
        manager.acquireSlot = jest.fn(async provider => provider === 'provider-x' ? { uuid: 'x-1' } : null);

        const result = await manager.acquireSlotWithFallback('provider-a', 'gpt-5.5', {
            providerOrder: ['provider-a'],
            accountUuidsByProvider: { 'provider-a': ['a-1'] },
            allowModelFallbackOutsideBindings: true
        });

        expect(result).toMatchObject({
            actualProviderType: 'provider-x',
            actualModel: 'qwen3.7-plus',
            isFallback: true
        });
        expect(manager.acquireSlot.mock.calls[1][2]).toMatchObject({ allowedUuids: null });
    });

    test('keeps the UUID restriction when the model fallback target is bound', async () => {
        const manager = createManager();
        manager.providerStatus['provider-a'] = [{ uuid: 'a-1', config: { uuid: 'a-1' } }];
        manager.providerStatus['provider-b'] = [
            { uuid: 'b-1', config: { uuid: 'b-1' } },
            { uuid: 'b-2', config: { uuid: 'b-2' } }
        ];
        manager.fallbackChain = {};
        manager.modelFallbackMapping = {
            'gpt-5.5': { targetProviderType: 'provider-b', targetModel: 'qwen3.7-plus' }
        };
        manager.acquireSlot = jest.fn(async (provider, model) =>
            provider === 'provider-b' && model === 'qwen3.7-plus' ? { uuid: 'b-2' } : null
        );

        const result = await manager.acquireSlotWithFallback('provider-a', 'gpt-5.5', {
            providerOrder: ['provider-a', 'provider-b'],
            accountUuidsByProvider: { 'provider-a': ['a-1'], 'provider-b': ['b-2'] },
            allowModelFallbackOutsideBindings: true
        });

        expect(result).toMatchObject({
            actualProviderType: 'provider-b',
            actualModel: 'qwen3.7-plus',
            isFallback: true
        });
        expect(manager.acquireSlot.mock.calls.at(-1)[2]).toMatchObject({ allowedUuids: ['b-2'] });
    });
});
