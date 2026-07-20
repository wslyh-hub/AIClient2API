import { createOpenAICompatibleEmbedder } from '../src/plugins/memory-index/embedder.js';

function responseWith(items) {
    return {
        ok: true,
        json: async () => ({
            data: items.map((item, position) => Array.isArray(item)
                ? { index: position, embedding: item }
                : item)
        })
    };
}

function createConfig(overrides = {}) {
    return {
        embeddingBaseUrl: 'https://embedding.example/v1',
        embeddingApiKey: 'secret-api-key',
        embeddingModel: 'embedding-test',
        embeddingDim: 3,
        ...overrides
    };
}

describe('OpenAI-compatible memory embedder', () => {
    test('embeds multiple inputs in one request and orders vectors by response index', async () => {
        const calls = [];
        const embedder = createOpenAICompatibleEmbedder(createConfig(), {
            fetchImpl: async (url, options) => {
                calls.push({ url, options, body: JSON.parse(options.body) });
                return responseWith([
                    { index: 1, embedding: [0, 1, 0] },
                    { index: 0, embedding: [1, 0, 0] }
                ]);
            }
        });

        await expect(embedder.embedMany(['query', 'candidate'])).resolves.toEqual([
            [1, 0, 0],
            [0, 1, 0]
        ]);
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe('https://embedding.example/v1/embeddings');
        expect(calls[0].body).toEqual({
            model: 'embedding-test',
            input: ['query', 'candidate']
        });
        expect(calls[0].options.headers.Authorization).toBe('Bearer secret-api-key');
    });

    test('embed delegates to embedMany and returns the first vector', async () => {
        const calls = [];
        const embedder = createOpenAICompatibleEmbedder(createConfig(), {
            fetchImpl: async (_url, options) => {
                calls.push(JSON.parse(options.body));
                return responseWith([[0.1, 0.2, 0.3]]);
            }
        });

        await expect(embedder.embed('single')).resolves.toEqual([0.1, 0.2, 0.3]);
        expect(calls).toEqual([{ model: 'embedding-test', input: ['single'] }]);
    });

    test.each([
        [[], 'at least one input'],
        ['query', 'array'],
        [['query', ''], 'non-empty string']
    ])('rejects invalid input collection %#', async (inputs, expectedMessage) => {
        const fetchImpl = jest.fn();
        const embedder = createOpenAICompatibleEmbedder(createConfig(), { fetchImpl });

        await expect(embedder.embedMany(inputs)).rejects.toThrow(expectedMessage);
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    test('rejects a response with a different vector count', async () => {
        const embedder = createOpenAICompatibleEmbedder(createConfig(), {
            fetchImpl: async () => responseWith([[1, 0, 0]])
        });

        await expect(embedder.embedMany(['one', 'two'])).rejects.toThrow('count');
    });

    test('rejects a response with the wrong embedding dimension', async () => {
        const embedder = createOpenAICompatibleEmbedder(createConfig(), {
            fetchImpl: async () => responseWith([[1, 0]])
        });

        await expect(embedder.embed('bad')).rejects.toThrow('dimension');
    });

    test.each([NaN, Infinity, -Infinity])('rejects non-finite vector value %s', async value => {
        const embedder = createOpenAICompatibleEmbedder(createConfig(), {
            fetchImpl: async () => responseWith([[1, value, 0]])
        });

        await expect(embedder.embed('bad')).rejects.toThrow('finite');
    });

    test('aborts an embedding request at the configured timeout', async () => {
        const embedder = createOpenAICompatibleEmbedder(createConfig({
            embeddingTimeoutMs: 10
        }), {
            fetchImpl: async (_url, options) => new Promise((resolve, reject) => {
                options.signal.addEventListener('abort', () => {
                    const error = new Error('request aborted');
                    error.name = 'AbortError';
                    reject(error);
                }, { once: true });
            })
        });

        await expect(embedder.embed('slow')).rejects.toThrow('timed out');
    });

    test('opens the circuit after three consecutive failures', async () => {
        let currentTime = 1000;
        const fetchImpl = jest.fn(async () => {
            throw new Error('embedding service offline');
        });
        const embedder = createOpenAICompatibleEmbedder(createConfig(), {
            now: () => currentTime,
            fetchImpl
        });

        await expect(embedder.embedMany(['a'])).rejects.toThrow('offline');
        await expect(embedder.embedMany(['b'])).rejects.toThrow('offline');
        await expect(embedder.embedMany(['c'])).rejects.toThrow('offline');
        await expect(embedder.embedMany(['d'])).rejects.toMatchObject({
            code: 'EMBEDDING_CIRCUIT_OPEN'
        });
        expect(fetchImpl).toHaveBeenCalledTimes(3);
    });

    test('allows a probe after cooldown and closes the circuit on success', async () => {
        let currentTime = 1000;
        const fetchImpl = jest.fn()
            .mockRejectedValueOnce(new Error('offline-1'))
            .mockRejectedValueOnce(new Error('offline-2'))
            .mockRejectedValueOnce(new Error('offline-3'))
            .mockResolvedValueOnce(responseWith([[1, 0, 0]]))
            .mockResolvedValueOnce(responseWith([[0, 1, 0]]));
        const embedder = createOpenAICompatibleEmbedder(createConfig(), {
            now: () => currentTime,
            fetchImpl
        });

        await expect(embedder.embed('a')).rejects.toThrow('offline-1');
        await expect(embedder.embed('b')).rejects.toThrow('offline-2');
        await expect(embedder.embed('c')).rejects.toThrow('offline-3');
        await expect(embedder.embed('blocked')).rejects.toMatchObject({
            code: 'EMBEDDING_CIRCUIT_OPEN'
        });

        currentTime += 60001;
        await expect(embedder.embed('probe')).resolves.toEqual([1, 0, 0]);
        await expect(embedder.embed('normal')).resolves.toEqual([0, 1, 0]);
        expect(fetchImpl).toHaveBeenCalledTimes(5);
    });

    test('a success resets the consecutive failure counter', async () => {
        const fetchImpl = jest.fn()
            .mockRejectedValueOnce(new Error('offline-1'))
            .mockRejectedValueOnce(new Error('offline-2'))
            .mockResolvedValueOnce(responseWith([[1, 0, 0]]))
            .mockRejectedValueOnce(new Error('offline-3'))
            .mockRejectedValueOnce(new Error('offline-4'))
            .mockResolvedValueOnce(responseWith([[0, 1, 0]]));
        const embedder = createOpenAICompatibleEmbedder(createConfig(), { fetchImpl });

        await expect(embedder.embed('a')).rejects.toThrow('offline-1');
        await expect(embedder.embed('b')).rejects.toThrow('offline-2');
        await expect(embedder.embed('success')).resolves.toEqual([1, 0, 0]);
        await expect(embedder.embed('c')).rejects.toThrow('offline-3');
        await expect(embedder.embed('d')).rejects.toThrow('offline-4');
        await expect(embedder.embed('still-open')).resolves.toEqual([0, 1, 0]);
        expect(fetchImpl).toHaveBeenCalledTimes(6);
    });

    test('request errors stay readable without exposing the API key', async () => {
        const embedder = createOpenAICompatibleEmbedder(createConfig(), {
            fetchImpl: async () => ({
                ok: false,
                status: 401,
                text: async () => 'invalid secret-api-key credentials'
            })
        });

        let receivedError;
        try {
            await embedder.embed('query');
        } catch (error) {
            receivedError = error;
        }

        expect(receivedError).toBeInstanceOf(Error);
        expect(receivedError.message).toContain('Embedding request failed: 401 invalid [REDACTED] credentials');
        expect(receivedError.message).not.toContain('secret-api-key');
    });

    test('redacts the API key from transport errors', async () => {
        const embedder = createOpenAICompatibleEmbedder(createConfig(), {
            fetchImpl: async () => {
                throw new Error('proxy rejected secret-api-key');
            }
        });

        let receivedError;
        try {
            await embedder.embed('query');
        } catch (error) {
            receivedError = error;
        }

        expect(receivedError.message).toBe('proxy rejected [REDACTED]');
        expect(receivedError.message).not.toContain('secret-api-key');
    });
});
