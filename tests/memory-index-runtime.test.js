import { resolveConfig } from '../src/plugins/memory-index/index.js';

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
