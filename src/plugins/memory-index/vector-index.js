function vectorToBuffer(vector) {
    const values = Array.from(vector || [], Number);
    const buffer = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => buffer.writeFloatLE(value, index * 4));
    return buffer;
}

function parseSearchResults(raw = []) {
    const results = [];
    for (let i = 1; i < raw.length; i += 2) {
        const key = raw[i];
        const fields = raw[i + 1] || [];
        const item = { redisKey: key };
        for (let j = 0; j < fields.length; j += 2) {
            item[fields[j]] = fields[j + 1];
        }
        if (item.id) item.id = Number(item.id);
        if (item.score !== undefined) item.score = Number(item.score);
        results.push(item);
    }
    return results;
}

export async function createRedisVectorIndex(config) {
    const Redis = (await import('ioredis')).default;
    const redis = new Redis(config.redisUrl);
    const indexName = config.indexName || 'idx:memory_entries';
    const keyPrefix = config.keyPrefix || 'memory:vec:';
    const embeddingDim = Number(config.embeddingDim) || 1536;

    async function init() {
        try {
            await redis.call(
                'FT.CREATE',
                indexName,
                'ON',
                'HASH',
                'PREFIX',
                '1',
                keyPrefix,
                'SCHEMA',
                'id',
                'NUMERIC',
                'api_key_hash',
                'TAG',
                'status',
                'TAG',
                'content',
                'TEXT',
                'updated_at',
                'NUMERIC',
                'embedding',
                'VECTOR',
                'HNSW',
                '6',
                'TYPE',
                'FLOAT32',
                'DIM',
                String(embeddingDim),
                'DISTANCE_METRIC',
                'COSINE'
            );
        } catch (error) {
            if (!String(error.message || '').includes('Index already exists')) {
                throw error;
            }
        }
    }

    async function upsertMemory(memory) {
        const vector = memory.embedding || memory.vector;
        if (!vector) throw new Error('memory vector is required');
        await redis.call(
            'HSET',
            `${keyPrefix}${memory.id}`,
            'id',
            String(memory.id),
            'api_key_hash',
            memory.apiKeyHash,
            'status',
            memory.status || 'active',
            'content',
            memory.content,
            'updated_at',
            String(Math.floor(Date.now() / 1000)),
            'embedding',
            vectorToBuffer(vector)
        );
    }

    async function removeMemory(id) {
        await redis.del(`${keyPrefix}${id}`);
    }

    async function reset() {
        try {
            await redis.call('FT.DROPINDEX', indexName, 'DD');
        } catch (error) {
            const message = String(error?.message || '');
            if (!message.includes('Unknown Index name') && !message.includes('no such index')) {
                throw error;
            }
        }
        await init();
    }

    async function search({ apiKeyHash, embedding, topK = 5, minScore = 0.72 }) {
        const query = `(@api_key_hash:{${apiKeyHash}} @status:{active})=>[KNN ${Number(topK)} @embedding $vec AS score]`;
        const raw = await redis.callBuffer(
            'FT.SEARCH',
            indexName,
            query,
            'PARAMS',
            '2',
            'vec',
            vectorToBuffer(embedding),
            'SORTBY',
            'score',
            'RETURN',
            '4',
            'id',
            'content',
            'score',
            'updated_at',
            'DIALECT',
            '2'
        );

        return parseSearchResults(raw.map(item => Buffer.isBuffer(item) ? item.toString() : item))
            .filter(item => Number.isFinite(item.score) ? (1 - item.score) >= Number(minScore) : true)
            .map(item => ({
                id: item.id,
                content: item.content,
                score: Number.isFinite(item.score) ? 1 - item.score : undefined,
                updatedAt: item.updated_at
            }));
    }

    async function close() {
        redis.disconnect();
    }

    await init();
    return {
        init,
        upsertMemory,
        removeMemory,
        reset,
        search,
        close
    };
}
