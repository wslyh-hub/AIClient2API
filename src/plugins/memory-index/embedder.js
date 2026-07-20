function positiveNumber(value, fallback) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function redactApiKey(value, apiKey) {
    const text = String(value || '');
    return apiKey ? text.split(String(apiKey)).join('[REDACTED]') : text;
}

function redactError(error, apiKey) {
    const message = redactApiKey(error?.message ?? error, apiKey);
    if (message === error?.message) {
        return error;
    }
    const redacted = new Error(message);
    redacted.name = error?.name || 'Error';
    if (error?.code) {
        redacted.code = error.code;
    }
    return redacted;
}

function validateInputs(inputs) {
    if (!Array.isArray(inputs)) {
        throw new Error('Embedding inputs must be an array');
    }
    if (inputs.length === 0) {
        throw new Error('Embedding request requires at least one input');
    }
    if (inputs.some(input => typeof input !== 'string' || input.trim().length === 0)) {
        throw new Error('Embedding inputs must contain only non-empty strings');
    }
}

function validateResponse(payload, inputCount, embeddingDim) {
    if (!Array.isArray(payload?.data)) {
        throw new Error('Embedding response did not include a data array');
    }
    if (payload.data.length !== inputCount) {
        throw new Error(`Embedding response vector count ${payload.data.length} did not match input count ${inputCount}`);
    }

    const ordered = [...payload.data].sort((left, right) => Number(left?.index) - Number(right?.index));
    return ordered.map((item, expectedIndex) => {
        if (!Number.isInteger(item?.index) || item.index !== expectedIndex) {
            throw new Error(`Embedding response contained an invalid or duplicate index at position ${expectedIndex}`);
        }
        if (!Array.isArray(item.embedding)) {
            throw new Error(`Embedding response did not include data[${expectedIndex}].embedding`);
        }
        if (item.embedding.length !== embeddingDim) {
            throw new Error(`Embedding vector dimension ${item.embedding.length} did not match configured dimension ${embeddingDim}`);
        }

        const vector = item.embedding.map(Number);
        if (vector.some(value => !Number.isFinite(value))) {
            throw new Error(`Embedding vector at index ${expectedIndex} contained a non-finite value`);
        }
        return vector;
    });
}

export function createOpenAICompatibleEmbedder(config, dependencies = {}) {
    const baseUrl = String(config.embeddingBaseUrl || '').replace(/\/+$/, '');
    const apiKey = config.embeddingApiKey;
    const model = config.embeddingModel;
    const embeddingDim = positiveNumber(config.embeddingDim, 0);
    const fetchImpl = dependencies.fetchImpl || globalThis.fetch;
    const now = dependencies.now || Date.now;
    const timeoutMs = positiveNumber(config.embeddingTimeoutMs, 8000);
    const failureThreshold = positiveNumber(config.embeddingFailureThreshold, 3);
    const cooldownMs = positiveNumber(config.embeddingCooldownMs, 60000);

    let consecutiveFailures = 0;
    let openUntil = 0;

    function ensureConfigured() {
        if (!baseUrl || !apiKey || !model || !embeddingDim || typeof fetchImpl !== 'function') {
            throw new Error('Embedding endpoint is not configured');
        }
    }

    function circuitOpenError() {
        const error = new Error(`Embedding circuit is open until ${new Date(openUntil).toISOString()}`);
        error.code = 'EMBEDDING_CIRCUIT_OPEN';
        return error;
    }

    async function embedMany(inputs) {
        ensureConfigured();
        validateInputs(inputs);

        if (now() < openUntil) {
            throw circuitOpenError();
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);

        try {
            const response = await fetchImpl(`${baseUrl}/embeddings`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${apiKey}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    model,
                    input: inputs
                }),
                signal: controller.signal
            });

            if (!response.ok) {
                const responseText = await response.text();
                const readableText = redactApiKey(responseText, apiKey).slice(0, 200);
                throw new Error(`Embedding request failed: ${response.status} ${readableText}`);
            }

            const vectors = validateResponse(await response.json(), inputs.length, embeddingDim);
            consecutiveFailures = 0;
            openUntil = 0;
            return vectors;
        } catch (error) {
            consecutiveFailures += 1;
            if (consecutiveFailures >= failureThreshold) {
                openUntil = now() + cooldownMs;
            }
            if (controller.signal.aborted) {
                const timeoutError = new Error(`Embedding request timed out after ${timeoutMs}ms`);
                timeoutError.code = 'EMBEDDING_TIMEOUT';
                throw timeoutError;
            }
            throw redactError(error, apiKey);
        } finally {
            clearTimeout(timeout);
        }
    }

    return {
        embedMany,
        async embed(input) {
            return (await embedMany([input]))[0];
        }
    };
}
