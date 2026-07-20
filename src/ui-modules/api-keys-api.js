import { getRequestBody } from '../utils/common.js';
import { buildLegacyAccessPolicy, getApiKeyManager } from '../auth/api-key-manager.js';

function sendJson(res, status, payload) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
    return true;
}

function sendError(res, status, code, message) {
    return sendJson(res, status, { success: false, error: { code, message } });
}

function getAccount(providerPoolManager, provider, uuid) {
    return providerPoolManager?.providerStatus?.[provider]?.find(item => item.uuid === uuid) || null;
}

export function validateApiKeyInput(input, providerPoolManager, registeredProviders = []) {
    if (typeof input?.name !== 'string' || !input.name.trim()) {
        return { code: 'INVALID_KEY_NAME', message: 'Key name is required.' };
    }
    if (!input.provider || input.provider === 'auto' || !registeredProviders.includes(input.provider)) {
        return { code: 'INVALID_KEY_PROVIDER', message: 'A concrete registered provider is required.' };
    }
    if (input.accountUuid && !getAccount(providerPoolManager, input.provider, input.accountUuid)) {
        return { code: 'INVALID_KEY_ACCOUNT', message: 'The selected account does not belong to this provider.' };
    }
    return null;
}

export function buildApiKeyOptions(providerPoolManager, registeredProviders = []) {
    return registeredProviders
        .filter(provider => provider !== 'auto')
        .map(id => ({
            id,
            accounts: (providerPoolManager?.providerStatus?.[id] || []).map(item => ({
                uuid: item.uuid,
                customName: item.config?.customName || item.uuid,
                isHealthy: item.config?.isHealthy !== false,
                isDisabled: item.config?.isDisabled === true
            }))
        }));
}

async function dependenciesFor(config, dependencies = {}) {
    const manager = dependencies.manager || await getApiKeyManager(config);
    const registeredProviders = dependencies.registeredProviders ||
        (await import('../providers/adapter.js')).getRegisteredProviders();
    return { manager, registeredProviders };
}

export async function handleGetApiKeys(req, res, config, providerPoolManager, dependencies = {}) {
    try {
        const { manager, registeredProviders } = await dependenciesFor(config, dependencies);
        const legacyPolicy = buildLegacyAccessPolicy(config, {
            isProviderValid: provider => registeredProviders.includes(provider),
            accountBelongsToProvider: (provider, uuid) => Boolean(getAccount(providerPoolManager, provider, uuid))
        });
        return sendJson(res, 200, {
            success: true,
            keys: manager.listKeys(),
            legacy: {
                configured: Boolean(config.REQUIRED_API_KEY),
                bindingValid: Boolean(legacyPolicy),
                provider: legacyPolicy?.provider || config.REQUIRED_API_KEY_BINDING?.provider || null,
                accountUuid: legacyPolicy?.accountUuid || config.REQUIRED_API_KEY_BINDING?.accountUuid || null
            }
        });
    } catch (error) {
        return sendError(res, 500, 'API_KEY_STORE_ERROR', error.message);
    }
}

export async function handleGetApiKeyOptions(req, res, config, providerPoolManager, dependencies = {}) {
    try {
        const { registeredProviders } = await dependenciesFor(config, dependencies);
        return sendJson(res, 200, {
            success: true,
            providers: buildApiKeyOptions(providerPoolManager, registeredProviders)
        });
    } catch (error) {
        return sendError(res, 500, 'API_KEY_OPTIONS_ERROR', error.message);
    }
}

export async function handleCreateApiKey(req, res, config, providerPoolManager, dependencies = {}) {
    try {
        const body = await getRequestBody(req, { maxBytes: 64 * 1024 });
        const { manager, registeredProviders } = await dependenciesFor(config, dependencies);
        const input = {
            name: typeof body.name === 'string' ? body.name.trim() : body.name,
            provider: body.provider,
            accountUuid: body.accountUuid || null
        };
        const validationError = validateApiKeyInput(input, providerPoolManager, registeredProviders);
        if (validationError) return sendError(res, 400, validationError.code, validationError.message);
        const created = await manager.createKey(input);
        return sendJson(res, 201, { success: true, ...created });
    } catch (error) {
        return sendError(res, 500, 'API_KEY_STORE_ERROR', error.message);
    }
}

export async function handleUpdateApiKey(req, res, config, providerPoolManager, id, dependencies = {}) {
    try {
        const body = await getRequestBody(req, { maxBytes: 64 * 1024 });
        const { manager, registeredProviders } = await dependenciesFor(config, dependencies);
        const current = manager.listKeys().find(item => item.id === id);
        if (!current) return sendError(res, 404, 'API_KEY_NOT_FOUND', 'API key not found.');
        const input = {
            name: typeof body.name === 'string' ? body.name.trim() : current.name,
            provider: body.provider ?? current.provider,
            accountUuid: Object.prototype.hasOwnProperty.call(body, 'accountUuid') ? (body.accountUuid || null) : current.accountUuid,
            enabled: Object.prototype.hasOwnProperty.call(body, 'enabled') ? Boolean(body.enabled) : current.enabled
        };
        const validationError = validateApiKeyInput(input, providerPoolManager, registeredProviders);
        if (validationError) return sendError(res, 400, validationError.code, validationError.message);
        const updated = await manager.updateKey(id, input);
        return sendJson(res, 200, { success: true, key: updated });
    } catch (error) {
        return sendError(res, 500, 'API_KEY_STORE_ERROR', error.message);
    }
}

export async function handleResetApiKey(req, res, config, providerPoolManager, id, dependencies = {}) {
    try {
        const { manager } = await dependenciesFor(config, dependencies);
        const reset = await manager.resetKey(id);
        if (!reset) return sendError(res, 404, 'API_KEY_NOT_FOUND', 'API key not found.');
        return sendJson(res, 200, { success: true, ...reset });
    } catch (error) {
        return sendError(res, 500, 'API_KEY_STORE_ERROR', error.message);
    }
}

export async function handleDeleteApiKey(req, res, config, providerPoolManager, id, dependencies = {}) {
    try {
        const { manager } = await dependenciesFor(config, dependencies);
        if (!await manager.deleteKey(id)) {
            return sendError(res, 404, 'API_KEY_NOT_FOUND', 'API key not found.');
        }
        return sendJson(res, 200, { success: true });
    } catch (error) {
        return sendError(res, 500, 'API_KEY_STORE_ERROR', error.message);
    }
}
