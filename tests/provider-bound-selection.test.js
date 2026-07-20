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
});
