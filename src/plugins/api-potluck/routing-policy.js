function bindingError(message) {
    const error = new Error(message);
    error.status = 400;
    error.statusCode = 400;
    error.code = 'INVALID_PROVIDER_BINDINGS';
    return error;
}

export function normalizeProviderBindings(providerBindings) {
    if (!Array.isArray(providerBindings)) return [];

    return providerBindings.map(binding => {
        const provider = typeof binding?.provider === 'string' ? binding.provider.trim() : '';
        const accountMode = binding?.accountMode === 'all' ? 'all' : 'selected';
        const accountUuids = accountMode === 'selected'
            ? [...new Set((Array.isArray(binding?.accountUuids) ? binding.accountUuids : [])
                .filter(uuid => typeof uuid === 'string' && uuid.trim())
                .map(uuid => uuid.trim()))]
            : [];

        return { provider, accountMode, accountUuids };
    });
}

export function validateProviderBindings(providerBindings, providerPools = {}) {
    if (Array.isArray(providerBindings)) {
        for (const binding of providerBindings) {
            if (!binding || !['all', 'selected'].includes(binding.accountMode)) {
                throw bindingError("accountMode must be either 'all' or 'selected'.");
            }
        }
    }
    const normalized = normalizeProviderBindings(providerBindings);
    if (normalized.length === 0) {
        throw bindingError('At least one provider binding is required.');
    }

    const seenProviders = new Set();
    for (const binding of normalized) {
        if (!binding.provider || !Array.isArray(providerPools[binding.provider])) {
            throw bindingError(`Provider '${binding.provider || '(empty)'}' does not exist.`);
        }
        if (seenProviders.has(binding.provider)) {
            throw bindingError(`Duplicate provider binding: '${binding.provider}'.`);
        }
        seenProviders.add(binding.provider);

        if (binding.accountMode === 'selected' && binding.accountUuids.length === 0) {
            throw bindingError(`Provider '${binding.provider}' must include at least one account UUID.`);
        }

        const providerUuids = new Set(providerPools[binding.provider].map(item => item?.uuid).filter(Boolean));
        for (const uuid of binding.accountUuids) {
            if (!providerUuids.has(uuid)) {
                throw bindingError(`Account UUID '${uuid}' does not belong to provider '${binding.provider}'.`);
            }
        }
    }

    return normalized;
}

export function buildPotluckAccessPolicy(keyId, keyData = {}) {
    const providerBindings = normalizeProviderBindings(keyData.providerBindings);
    if (providerBindings.length === 0) return null;

    return Object.freeze({
        keyId,
        providerBindings,
        allowModelFallbackOutsideBindings: true
    });
}

export function getProviderPools(config = {}) {
    return config?._providerPoolManager?.providerPools || config?.providerPools || {};
}

export function getRoutingStatus(keyData = {}, providerPools = {}) {
    const providerBindings = normalizeProviderBindings(keyData.providerBindings);
    const missingAccountUuids = {};
    const invalidProviders = [];

    for (const binding of providerBindings) {
        if (!Array.isArray(providerPools[binding.provider])) {
            invalidProviders.push(binding.provider);
            continue;
        }
        if (binding.accountMode !== 'selected') continue;
        const known = new Set((providerPools[binding.provider] || []).map(item => item?.uuid).filter(Boolean));
        const missing = binding.accountUuids.filter(uuid => !known.has(uuid));
        if (missing.length > 0) missingAccountUuids[binding.provider] = missing;
    }

    const bound = providerBindings.length > 0;
    const hasInvalidAccounts = Object.keys(missingAccountUuids).length > 0;
    return {
        bound,
        routingStatus: !bound ? 'unbound' : (invalidProviders.length > 0 || hasInvalidAccounts ? 'invalid' : 'ready'),
        providerBindings,
        missingAccountUuids,
        invalidProviders
    };
}
