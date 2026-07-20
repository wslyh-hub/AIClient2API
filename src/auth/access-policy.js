export function createAccessPolicyError(status, code, message) {
    const error = new Error(message);
    error.status = status;
    error.statusCode = status;
    error.code = code;
    return error;
}

export function enforceRequestedProvider(policy, requestedProvider) {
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

export function assertAccessPolicySelection(policy, actualProvider, actualUuid = null) {
    if (!policy) return true;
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
    return {
        ...options,
        strictProvider: policy.strictProvider === true,
        requiredUuid: policy.accountUuid || null
    };
}
