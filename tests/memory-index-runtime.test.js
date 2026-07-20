import {
    createMemoryEvaluator,
    reindexActiveMemories,
    resolveConfig
} from '../src/plugins/memory-index/index.js';

describe('memory-index runtime configuration', () => {
    test('resolves independent trigger, deduplication, and resilience defaults', () => {
        const config = resolveConfig({ MEMORY_INDEX_ENABLED: true }, {});

        expect(config).toMatchObject({
            enabled: true,
            triggerMode: 'hybrid',
            triggerMinScore: 0.72,
            triggerSemanticMinScore: 0.70,
            triggerMinMargin: 0.045,
            triggerSemanticWeight: 0.80,
            triggerRegexWeight: 0.12,
            triggerDurabilityWeight: 0.08,
            triggerMaxSentences: 12,
            triggerMaxCandidateChars: 500,
            triggerStoreDecisionMetadata: true,
            dedupExactEnabled: true,
            dedupSemanticScore: 0.96,
            revisionEnabled: true,
            revisionMatchScore: 0.86,
            embeddingTimeoutMs: 8000,
            embeddingFailureThreshold: 3,
            embeddingCooldownMs: 60000,
            migrationBatchSize: 500
        });
    });

    test('bounds numeric settings and falls back to hybrid mode', () => {
        const config = resolveConfig({
            MEMORY_INDEX_TRIGGER_MODE: 'unsupported',
            MEMORY_INDEX_TRIGGER_MIN_SCORE: 8,
            MEMORY_INDEX_TRIGGER_MAX_SENTENCES: 0,
            MEMORY_INDEX_TRIGGER_MAX_CANDIDATE_CHARS: 9000,
            MEMORY_INDEX_EMBEDDING_TIMEOUT_MS: 200,
            MEMORY_INDEX_MIGRATION_BATCH_SIZE: 9000
        }, {}, { warn: () => {} });

        expect(config.triggerMode).toBe('hybrid');
        expect(config.triggerMinScore).toBe(1);
        expect(config.triggerMaxSentences).toBe(1);
        expect(config.triggerMaxCandidateChars).toBe(4000);
        expect(config.embeddingTimeoutMs).toBe(1000);
        expect(config.migrationBatchSize).toBe(5000);
    });

    test('ignores invalid custom anchor JSON and logs one warning', () => {
        const warnings = [];
        const config = resolveConfig({
            MEMORY_INDEX_TRIGGER_POSITIVE_ANCHORS_JSON: '{invalid'
        }, {}, { warn: message => warnings.push(message) });

        expect(config.positiveAnchors).toBeUndefined();
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('POSITIVE_ANCHORS_JSON');
    });

    test('accepts custom anchor category arrays', () => {
        const config = resolveConfig({
            MEMORY_INDEX_TRIGGER_POSITIVE_ANCHORS_JSON: JSON.stringify({
                preference: ['我长期偏好简洁回答']
            }),
            MEMORY_INDEX_TRIGGER_NEGATIVE_ANCHORS_JSON: JSON.stringify({
                temporary_event: ['提醒我明天参加会议']
            })
        }, {});

        expect(config.positiveAnchors).toEqual({
            preference: ['我长期偏好简洁回答']
        });
        expect(config.negativeAnchors).toEqual({
            temporary_event: ['提醒我明天参加会议']
        });
    });
});

describe('memory-index admin trigger evaluation', () => {
    test('embeds only eligible candidates once and preserves hard rejections', async () => {
        const embedCalls = [];
        const classifier = {
            prepare: () => [
                { content: '以后可能会下雨', hardRejection: 'weather_or_status' },
                { content: '以后的说明统一使用中文', hardRejection: null }
            ],
            classify: (candidate, vector) => candidate.hardRejection
                ? { accepted: false, content: candidate.content, reason: candidate.hardRejection }
                : {
                    accepted: true,
                    content: candidate.content,
                    reason: 'accepted',
                    category: 'constraint',
                    vector
                }
        };
        const evaluate = createMemoryEvaluator({
            classifier,
            embedder: {
                embedMany: async texts => {
                    embedCalls.push(texts);
                    return [[1, 0, 0]];
                }
            }
        });

        const result = await evaluate({ text: 'evaluation input' });

        expect(embedCalls).toEqual([['以后的说明统一使用中文']]);
        expect(result.accepted).toBe(true);
        expect(result.candidates).toEqual([
            expect.objectContaining({ accepted: false, reason: 'weather_or_status' }),
            expect.objectContaining({ accepted: true, category: 'constraint' })
        ]);
    });

    test('returns candidate_too_short without calling embeddings', async () => {
        const embedMany = jest.fn();
        const evaluate = createMemoryEvaluator({
            classifier: { prepare: () => [], classify: jest.fn() },
            embedder: { embedMany }
        });

        await expect(evaluate({ text: '短' })).resolves.toEqual({
            accepted: false,
            reason: 'candidate_too_short',
            candidates: []
        });
        expect(embedMany).not.toHaveBeenCalled();
    });
});

describe('memory-index reindexing', () => {
    test('resets Redis before rebuilding only active MySQL memories', async () => {
        const calls = [];
        const store = {
            listActiveMemoriesForReindex: jest.fn(async ({ offset }) => offset === 0
                ? [{ id: 7, apiKeyHash: 'hash', content: '长期使用 Debian', status: 'active' }]
                : [])
        };
        const vectorIndex = {
            reset: jest.fn(async () => calls.push('redis:reset')),
            upsertMemory: jest.fn(async memory => calls.push(`redis:upsert:${memory.id}`))
        };
        const embedder = {
            embed: jest.fn(async () => [1, 0, 0])
        };

        await expect(reindexActiveMemories({ store, vectorIndex, embedder, limit: 1 })).resolves.toEqual({
            indexed: 1
        });
        expect(calls).toEqual(['redis:reset', 'redis:upsert:7']);
    });
});
