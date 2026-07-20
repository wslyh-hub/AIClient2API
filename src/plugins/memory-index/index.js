import logger from '../../utils/logger.js';
import { createMemoryIndexService } from './memory-utils.js';
import { createOpenAICompatibleEmbedder } from './embedder.js';
import { createMySqlMemoryStore } from './storage.js';
import { createRedisVectorIndex } from './vector-index.js';
import { handleMemoryIndexRoutes, setMemoryServiceGetter } from './api-routes.js';
import {
    createMemoryTriggerClassifier,
    createSemanticAnchorIndex
} from './memory-trigger.js';

let runtime = null;

function readBool(value, defaultValue = false) {
    if (value === undefined || value === null || value === '') return defaultValue;
    if (typeof value === 'boolean') return value;
    return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function configValue(config, env, key) {
    return config[key] ?? env[key];
}

function readNumber(value, defaultValue, min, max, integer = false) {
    if (value === undefined || value === null || value === '') return defaultValue;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return defaultValue;
    const bounded = Math.min(Math.max(parsed, min), max);
    return integer ? Math.round(bounded) : bounded;
}

function readAnchors(value, key, configLogger) {
    if (value === undefined || value === null || value === '') return undefined;
    try {
        const parsed = typeof value === 'string' ? JSON.parse(value) : value;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('expected an object');
        const entries = Object.entries(parsed);
        if (entries.length === 0 || entries.some(([, anchors]) => (
            !Array.isArray(anchors)
            || anchors.length === 0
            || anchors.some(anchor => typeof anchor !== 'string' || !anchor.trim())
        ))) {
            throw new Error('expected non-empty string arrays');
        }
        return Object.fromEntries(entries.map(([category, anchors]) => [
            category,
            anchors.map(anchor => anchor.trim())
        ]));
    } catch (error) {
        configLogger.warn?.(`[Memory Index] Ignoring invalid ${key}: ${error.message}`);
        return undefined;
    }
}

function resolveConfig(config = {}, env = process.env, configLogger = logger) {
    const requestedMode = String(configValue(config, env, 'MEMORY_INDEX_TRIGGER_MODE') || 'hybrid').toLowerCase();
    if (requestedMode !== 'hybrid') {
        configLogger.warn?.(`[Memory Index] Unsupported MEMORY_INDEX_TRIGGER_MODE "${requestedMode}", using hybrid`);
    }

    return {
        enabled: readBool(configValue(config, env, 'MEMORY_INDEX_ENABLED'), false),
        mysqlUrl: configValue(config, env, 'MEMORY_INDEX_MYSQL_URL'),
        redisUrl: configValue(config, env, 'MEMORY_INDEX_REDIS_URL'),
        embeddingBaseUrl: configValue(config, env, 'MEMORY_INDEX_EMBEDDING_BASE_URL'),
        embeddingApiKey: configValue(config, env, 'MEMORY_INDEX_EMBEDDING_API_KEY'),
        embeddingModel: configValue(config, env, 'MEMORY_INDEX_EMBEDDING_MODEL') || 'text-embedding-3-small',
        embeddingDim: readNumber(configValue(config, env, 'MEMORY_INDEX_EMBEDDING_DIM'), 1536, 1, 65536, true),
        topK: readNumber(configValue(config, env, 'MEMORY_INDEX_TOP_K'), 5, 1, 100, true),
        minScore: readNumber(configValue(config, env, 'MEMORY_INDEX_MIN_SCORE'), 0.72, 0, 1),
        maxInjectChars: readNumber(configValue(config, env, 'MEMORY_INDEX_MAX_INJECT_CHARS'), 1200, 100, 20000, true),
        hashSalt: configValue(config, env, 'MEMORY_INDEX_HASH_SALT') || '',
        triggerMode: 'hybrid',
        triggerMinScore: readNumber(configValue(config, env, 'MEMORY_INDEX_TRIGGER_MIN_SCORE'), 0.72, 0, 1),
        triggerSemanticMinScore: readNumber(configValue(config, env, 'MEMORY_INDEX_TRIGGER_SEMANTIC_MIN_SCORE'), 0.70, 0, 1),
        triggerMinMargin: readNumber(configValue(config, env, 'MEMORY_INDEX_TRIGGER_MIN_MARGIN'), 0.045, 0, 1),
        triggerSemanticWeight: readNumber(configValue(config, env, 'MEMORY_INDEX_TRIGGER_SEMANTIC_WEIGHT'), 0.80, 0, 1),
        triggerRegexWeight: readNumber(configValue(config, env, 'MEMORY_INDEX_TRIGGER_REGEX_WEIGHT'), 0.12, 0, 1),
        triggerDurabilityWeight: readNumber(configValue(config, env, 'MEMORY_INDEX_TRIGGER_DURABILITY_WEIGHT'), 0.08, 0, 1),
        triggerMaxSentences: readNumber(configValue(config, env, 'MEMORY_INDEX_TRIGGER_MAX_SENTENCES'), 12, 1, 50, true),
        triggerMaxCandidateChars: readNumber(configValue(config, env, 'MEMORY_INDEX_TRIGGER_MAX_CANDIDATE_CHARS'), 500, 50, 4000, true),
        triggerStoreDecisionMetadata: readBool(configValue(config, env, 'MEMORY_INDEX_TRIGGER_STORE_DECISION_METADATA'), true),
        positiveAnchors: readAnchors(
            configValue(config, env, 'MEMORY_INDEX_TRIGGER_POSITIVE_ANCHORS_JSON'),
            'MEMORY_INDEX_TRIGGER_POSITIVE_ANCHORS_JSON',
            configLogger
        ),
        negativeAnchors: readAnchors(
            configValue(config, env, 'MEMORY_INDEX_TRIGGER_NEGATIVE_ANCHORS_JSON'),
            'MEMORY_INDEX_TRIGGER_NEGATIVE_ANCHORS_JSON',
            configLogger
        ),
        dedupExactEnabled: readBool(configValue(config, env, 'MEMORY_INDEX_DEDUP_EXACT_ENABLED'), true),
        dedupSemanticScore: readNumber(configValue(config, env, 'MEMORY_INDEX_DEDUP_SEMANTIC_SCORE'), 0.96, 0, 1),
        revisionEnabled: readBool(configValue(config, env, 'MEMORY_INDEX_REVISION_ENABLED'), true),
        revisionMatchScore: readNumber(configValue(config, env, 'MEMORY_INDEX_REVISION_MATCH_SCORE'), 0.86, 0, 1),
        embeddingTimeoutMs: readNumber(configValue(config, env, 'MEMORY_INDEX_EMBEDDING_TIMEOUT_MS'), 8000, 1000, 60000, true),
        embeddingFailureThreshold: readNumber(configValue(config, env, 'MEMORY_INDEX_EMBEDDING_FAILURE_THRESHOLD'), 3, 1, 20, true),
        embeddingCooldownMs: readNumber(configValue(config, env, 'MEMORY_INDEX_EMBEDDING_COOLDOWN_MS'), 60000, 1000, 3600000, true),
        migrationBatchSize: readNumber(configValue(config, env, 'MEMORY_INDEX_MIGRATION_BATCH_SIZE'), 500, 10, 5000, true)
    };
}

function validateConfig(config) {
    const missing = [];
    if (!config.mysqlUrl) missing.push('MEMORY_INDEX_MYSQL_URL');
    if (!config.redisUrl) missing.push('MEMORY_INDEX_REDIS_URL');
    if (!config.embeddingBaseUrl) missing.push('MEMORY_INDEX_EMBEDDING_BASE_URL');
    if (!config.embeddingApiKey) missing.push('MEMORY_INDEX_EMBEDDING_API_KEY');
    if (!config.embeddingModel) missing.push('MEMORY_INDEX_EMBEDDING_MODEL');
    if (!config.hashSalt) missing.push('MEMORY_INDEX_HASH_SALT');
    return missing;
}

export function createMemoryEvaluator({ classifier, embedder }) {
    return async function evaluate({ text }) {
        const prepared = classifier.prepare(text);
        if (prepared.length === 0) {
            return {
                accepted: false,
                reason: 'candidate_too_short',
                candidates: []
            };
        }

        const eligible = prepared.filter(candidate => !candidate.hardRejection);
        let vectors = [];
        if (eligible.length > 0) {
            try {
                vectors = await embedder.embedMany(eligible.map(candidate => candidate.content));
            } catch {
                vectors = eligible.map(() => null);
            }
        }

        let vectorIndex = 0;
        const candidates = prepared.map(candidate => {
            if (candidate.hardRejection) return classifier.classify(candidate, null);
            const decision = classifier.classify(candidate, vectors[vectorIndex]);
            vectorIndex += 1;
            return decision;
        });

        return {
            accepted: candidates.some(candidate => candidate.accepted),
            reason: candidates.some(candidate => candidate.accepted) ? 'accepted' : candidates[0]?.reason,
            candidates
        };
    };
}

export async function reindexActiveMemories({ store, vectorIndex, embedder, limit = 1000 }) {
    await vectorIndex.reset();
    let offset = 0;
    let indexed = 0;
    while (true) {
        const memories = await store.listActiveMemoriesForReindex({ limit, offset });
        if (memories.length === 0) break;
        for (const memory of memories) {
            const embedding = await embedder.embed(memory.content);
            await vectorIndex.upsertMemory({
                ...memory,
                embedding,
                apiKeyHash: memory.apiKeyHash
            });
            indexed += 1;
        }
        offset += memories.length;
        if (memories.length < limit) break;
    }
    return { indexed };
}

async function buildRuntime(config) {
    const store = await createMySqlMemoryStore(config);
    const vectorIndex = await createRedisVectorIndex(config);
    const embedder = createOpenAICompatibleEmbedder(config);
    const anchorIndex = await createSemanticAnchorIndex({
        embedder,
        positiveAnchors: config.positiveAnchors,
        negativeAnchors: config.negativeAnchors
    });
    if (!anchorIndex.available) {
        logger.warn(`[Memory Index] Semantic anchors unavailable, using strict-rule-fallback: ${anchorIndex.error?.message || 'unknown error'}`);
    }
    const classifier = createMemoryTriggerClassifier({ anchorIndex, config });
    const evaluate = createMemoryEvaluator({ classifier, embedder });
    const service = createMemoryIndexService({
        config,
        store,
        vectorIndex,
        embedder,
        classifier,
        logger
    });

    return {
        service,
        store,
        vectorIndex,
        degradation: anchorIndex.available ? null : 'strict-rule-fallback',
        admin: {
            evaluate,
            listMemories: store.listMemories,
            getMemory: store.getMemory,
            updateMemory: async (id, patch) => {
                const memory = await store.updateMemory(id, patch);
                if (memory?.status === 'active') {
                    const embedding = await embedder.embed(memory.content);
                    await vectorIndex.upsertMemory({
                        ...memory,
                        embedding,
                        apiKeyHash: memory.apiKeyHash
                    });
                } else {
                    await vectorIndex.removeMemory(id);
                }
                return memory;
            },
            deleteMemory: async id => {
                await store.deleteMemory(id);
                await vectorIndex.removeMemory(id);
            },
            stats: store.stats,
            reindex: ({ limit = 1000 } = {}) => reindexActiveMemories({
                store,
                vectorIndex,
                embedder,
                limit
            })
        },
        async close() {
            await Promise.allSettled([
                store.close?.(),
                vectorIndex.close?.()
            ]);
        }
    };
}

const memoryIndexPlugin = {
    name: 'memory-index',
    version: '1.0.0',
    description: '按 API Key 隔离的长期记忆索引插件，使用 MySQL 持久化和 Redis Stack 向量召回。<br>接口：<code>/api/memory-index</code><br>页面：<a href="memory-index.html" target="_blank">memory-index.html</a>',
    type: 'middleware',
    _priority: 250,
    staticPaths: ['memory-index.html'],
    routes: [
        {
            method: '*',
            path: '/api/memory-index',
            handler: handleMemoryIndexRoutes
        }
    ],

    async init(config) {
        const pluginConfig = resolveConfig(config);
        if (!pluginConfig.enabled) {
            logger.info('[Memory Index] Disabled by MEMORY_INDEX_ENABLED');
            runtime = null;
            setMemoryServiceGetter(() => runtime);
            return;
        }

        const missing = validateConfig(pluginConfig);
        if (missing.length > 0) {
            logger.warn(`[Memory Index] Disabled because configuration is missing: ${missing.join(', ')}`);
            runtime = null;
            setMemoryServiceGetter(() => runtime);
            return;
        }

        try {
            runtime = await buildRuntime(pluginConfig);
            setMemoryServiceGetter(() => runtime);
            logger.info('[Memory Index] Initialized');
        } catch (error) {
            runtime = null;
            setMemoryServiceGetter(() => runtime);
            logger.error(`[Memory Index] Failed to initialize: ${error.message}`);
        }
    },

    async destroy() {
        if (runtime) {
            await runtime.close();
            runtime = null;
        }
        logger.info('[Memory Index] Destroyed');
    },

    hooks: {
        async onBeforeContentGeneration({ req, requestBody, fromProvider, requestId }) {
            if (!runtime?.service) return;
            await runtime.service.processRequest({
                req,
                requestBody,
                fromProvider,
                requestId
            });
        }
    },

    exports: {
        getRuntime: () => runtime,
        resolveConfig
    }
};

export default memoryIndexPlugin;
export { resolveConfig };
