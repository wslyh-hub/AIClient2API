import logger from '../../utils/logger.js';
import { createMemoryIndexService } from './memory-utils.js';
import { createOpenAICompatibleEmbedder } from './embedder.js';
import { createMySqlMemoryStore } from './storage.js';
import { createRedisVectorIndex } from './vector-index.js';
import { handleMemoryIndexRoutes, setMemoryServiceGetter } from './api-routes.js';

let runtime = null;

function readBool(value, defaultValue = false) {
    if (value === undefined || value === null || value === '') return defaultValue;
    if (typeof value === 'boolean') return value;
    return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function resolveConfig(config = {}, env = process.env) {
    return {
        enabled: readBool(config.MEMORY_INDEX_ENABLED ?? env.MEMORY_INDEX_ENABLED, false),
        mysqlUrl: config.MEMORY_INDEX_MYSQL_URL || env.MEMORY_INDEX_MYSQL_URL,
        redisUrl: config.MEMORY_INDEX_REDIS_URL || env.MEMORY_INDEX_REDIS_URL,
        embeddingBaseUrl: config.MEMORY_INDEX_EMBEDDING_BASE_URL || env.MEMORY_INDEX_EMBEDDING_BASE_URL,
        embeddingApiKey: config.MEMORY_INDEX_EMBEDDING_API_KEY || env.MEMORY_INDEX_EMBEDDING_API_KEY,
        embeddingModel: config.MEMORY_INDEX_EMBEDDING_MODEL || env.MEMORY_INDEX_EMBEDDING_MODEL || 'text-embedding-3-small',
        embeddingDim: Number(config.MEMORY_INDEX_EMBEDDING_DIM || env.MEMORY_INDEX_EMBEDDING_DIM || 1536),
        topK: Number(config.MEMORY_INDEX_TOP_K || env.MEMORY_INDEX_TOP_K || 5),
        minScore: Number(config.MEMORY_INDEX_MIN_SCORE || env.MEMORY_INDEX_MIN_SCORE || 0.72),
        maxInjectChars: Number(config.MEMORY_INDEX_MAX_INJECT_CHARS || env.MEMORY_INDEX_MAX_INJECT_CHARS || 1200),
        hashSalt: config.MEMORY_INDEX_HASH_SALT || env.MEMORY_INDEX_HASH_SALT || ''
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

async function buildRuntime(config) {
    const store = await createMySqlMemoryStore(config);
    const vectorIndex = await createRedisVectorIndex(config);
    const embedder = createOpenAICompatibleEmbedder(config);
    const service = createMemoryIndexService({
        config,
        store,
        vectorIndex,
        embedder,
        logger
    });

    return {
        service,
        store,
        vectorIndex,
        admin: {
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
            reindex: async ({ limit = 1000 } = {}) => {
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
