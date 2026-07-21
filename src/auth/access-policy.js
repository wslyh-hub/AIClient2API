export function createAccessPolicyError(status, code, message) {
    const error = new Error(message);
    error.status = status;
    error.statusCode = status;
    error.code = code;
    return error;
}

function getProviderBindings(policy) {
    return Array.isArray(policy?.providerBindings) && policy.providerBindings.length > 0
        ? policy.providerBindings
        : null;
}

function rotateProviderOrder(bindings, startProvider) {
    const providers = bindings.map(binding => binding.provider);
    const startIndex = Math.max(0, providers.indexOf(startProvider));
    return [...providers.slice(startIndex), ...providers.slice(0, startIndex)];
}

export function enforceRequestedProvider(policy, requestedProvider) {
    if (policy?.unrestricted === true) return requestedProvider || null;

    const bindings = getProviderBindings(policy);
    if (bindings) {
        const allowedProviders = bindings.map(binding => binding.provider);
        if (requestedProvider && !allowedProviders.includes(requestedProvider)) {
            throw createAccessPolicyError(
                403,
                'PROVIDER_NOT_ALLOWED',
                `This API key is not allowed to use provider '${requestedProvider}'.`
            );
        }
        return requestedProvider || allowedProviders[0];
    }

    if (!policy?.provider) {
        throw createAccessPolicyError(401, 'INVALID_API_KEY', 'The API key has no valid provider binding.');
    }
    if (requestedProvider && requestedProvider !== policy.provider) {
        throw createAccessPolicyError(
            403,
            'PROVIDER_NOT_ALLOWED',
            `This API key is restricted to provider '${policy.provider}'.`
        );
    }
    return policy.provider;
}

export function assertAccessPolicySelection(policy, actualProvider, actualUuid = null, context = {}) {
    if (!policy) return true;
    if (policy.unrestricted === true) return true;

    const bindings = getProviderBindings(policy);
    if (bindings) {
        const binding = bindings.find(item => item.provider === actualProvider);
        if (!binding) {
            if (context.isModelFallback && policy.allowModelFallbackOutsideBindings) return true;
            throw createAccessPolicyError(
                403,
                'CROSS_PROVIDER_ROUTING_DENIED',
                `Provider routing attempted to leave the API key provider allowlist.`
            );
        }

        if (binding.accountMode === 'selected' && !binding.accountUuids.includes(actualUuid)) {
            throw createAccessPolicyError(
                503,
                'BOUND_ACCOUNT_UNAVAILABLE',
                `The selected account is outside the API key account allowlist.`
            );
        }
        return true;
    }

    if (policy.strictProvider && actualProvider !== policy.provider) {
        throw createAccessPolicyError(
            403,
            'CROSS_PROVIDER_ROUTING_DENIED',
            `Provider routing attempted to leave the API key boundary '${policy.provider}'.`
        );
    }
    if (policy.strictAccount && actualUuid !== policy.accountUuid) {
        throw createAccessPolicyError(
            503,
            'BOUND_ACCOUNT_UNAVAILABLE',
            `The account bound to this API key is unavailable.`
        );
    }
    return true;
}

export function getAccessPolicySelectionOptions(config = {}, options = {}) {
    const policy = config.ACCESS_POLICY;
    if (!policy) return options;
    if (policy.unrestricted === true) return options;

    const bindings = getProviderBindings(policy);
    if (bindings) {
        const startProvider = config.MODEL_PROVIDER || bindings[0].provider;
        return {
            ...options,
            providerOrder: rotateProviderOrder(bindings, startProvider),
            accountUuidsByProvider: Object.fromEntries(bindings.map(binding => [
                binding.provider,
                binding.accountMode === 'selected' ? [...binding.accountUuids] : null
            ])),
            allowModelFallbackOutsideBindings: policy.allowModelFallbackOutsideBindings === true
        };
    }
    return {
        ...options,
        strictProvider: policy.strictProvider === true,
        requiredUuid: policy.accountUuid || null
    };
}
