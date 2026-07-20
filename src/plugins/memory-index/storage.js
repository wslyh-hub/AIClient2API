import { createHash } from 'node:crypto';

function parseJson(value, fallback = null) {
    if (!value) return fallback;
    try {
        return typeof value === 'string' ? JSON.parse(value) : value;
    } catch {
        return fallback;
    }
}

function normalizeMemory(row) {
    if (!row) return null;
    return {
        id: row.id,
        apiKeyHash: row.api_key_hash,
        content: row.content,
        contentHash: row.content_hash,
        sourceText: row.source_text,
        trigger: row.trigger,
        embeddingModel: row.embedding_model,
        embeddingDim: row.embedding_dim,
        status: row.status,
        metadata: parseJson(row.metadata_json, {}),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        lastUsedAt: row.last_used_at
    };
}

function toBoundedInteger(value, fallback, min, max) {
    const number = Number(value);
    if (!Number.isInteger(number)) return fallback;
    return Math.min(Math.max(number, min), max);
}

function normalizeContentForHash(content) {
    return String(content ?? '')
        .replace(/\s+/gu, ' ')
        .trim()
        .replace(/[.,!?;:，。！？；：]+$/u, '')
        .trim()
        .replace(/[A-Z]/g, character => character.toLowerCase());
}

export function createContentHash(content) {
    return createHash('sha256')
        .update(normalizeContentForHash(content), 'utf8')
        .digest('hex');
}

export async function migrateContentHashes(pool, { batchSize = 500 } = {}) {
    const safeBatchSize = toBoundedInteger(batchSize, 500, 1, 5000);
    let lastId = 0;
    let migrated = 0;

    while (true) {
        const [rows] = await pool.execute(
            `SELECT id, content
             FROM memory_entries
             WHERE content_hash IS NULL AND id > ?
             ORDER BY id ASC
             LIMIT ${safeBatchSize}`,
            [lastId]
        );
        if (!rows.length) break;

        for (const row of rows) {
            const [result] = await pool.execute(
                'UPDATE memory_entries SET content_hash = ? WHERE id = ? AND content_hash IS NULL',
                [createContentHash(row.content), row.id]
            );
            migrated += Number(result?.affectedRows ?? 1);
        }

        lastId = rows[rows.length - 1].id;
        if (rows.length < safeBatchSize) break;
    }

    return migrated;
}

export function buildListMemoriesQuery({
    apiKeyHash,
    status,
    category,
    triggerSource,
    indexStatus,
    q,
    limit = 50,
    offset = 0
} = {}) {
    const where = [];
    const params = [];
    if (apiKeyHash) {
        where.push('api_key_hash = ?');
        params.push(apiKeyHash);
    }
    if (status) {
        where.push('status = ?');
        params.push(status);
    } else {
        where.push("status <> 'deleted'");
    }
    if (category) {
        where.push("JSON_UNQUOTE(JSON_EXTRACT(metadata_json, '$.semanticCategory')) = ?");
        params.push(category);
    }
    if (triggerSource) {
        where.push("JSON_UNQUOTE(JSON_EXTRACT(metadata_json, '$.triggerSource')) = ?");
        params.push(triggerSource);
    }
    if (indexStatus) {
        where.push("JSON_UNQUOTE(JSON_EXTRACT(metadata_json, '$.indexStatus')) = ?");
        params.push(indexStatus);
    }
    if (q) {
        where.push('(content LIKE ? OR source_text LIKE ?)');
        params.push(`%${q}%`, `%${q}%`);
    }

    const safeLimit = toBoundedInteger(limit, 50, 1, 500);
    const safeOffset = toBoundedInteger(offset, 0, 0, 1000000);
    const sql = `SELECT * FROM memory_entries
             ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
             ORDER BY updated_at DESC
             LIMIT ${safeLimit} OFFSET ${safeOffset}`;

    return { sql, params };
}

export async function createMySqlMemoryStore(config, dependencies = {}) {
    let pool = dependencies.pool;
    if (!pool) {
        const mysql = await import('mysql2/promise');
        pool = mysql.createPool(config.mysqlUrl);
    }

    async function init() {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS memory_entries (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                api_key_hash VARCHAR(128) NOT NULL,
                content TEXT NOT NULL,
                content_hash CHAR(64) NULL,
                source_text TEXT NULL,
                \`trigger\` VARCHAR(64) NULL,
                embedding_model VARCHAR(128) NULL,
                embedding_dim INT NULL,
                status VARCHAR(32) NOT NULL DEFAULT 'active',
                metadata_json JSON NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                last_used_at TIMESTAMP NULL,
                INDEX idx_memory_entries_api_status (api_key_hash, status),
                FULLTEXT INDEX ft_memory_entries_content (content, source_text)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        `);

        const [contentHashColumns] = await pool.execute(`
            SELECT 1 AS present
            FROM information_schema.columns
            WHERE table_schema = DATABASE()
              AND table_name = 'memory_entries'
              AND column_name = 'content_hash'
            LIMIT 1
        `);
        if (contentHashColumns.length === 0) {
            await pool.query('ALTER TABLE memory_entries ADD COLUMN content_hash CHAR(64) NULL');
        }

        await migrateContentHashes(pool, {
            batchSize: config.migrationBatchSize
        });

        const [contentHashIndexes] = await pool.execute(`
            SELECT 1 AS present
            FROM information_schema.statistics
            WHERE table_schema = DATABASE()
              AND table_name = 'memory_entries'
              AND index_name = 'idx_memory_api_content_hash'
            LIMIT 1
        `);
        if (contentHashIndexes.length === 0) {
            await pool.query(`
                CREATE INDEX idx_memory_api_content_hash
                ON memory_entries (api_key_hash, content_hash, status)
            `);
        }

        await pool.query(`
            CREATE TABLE IF NOT EXISTS memory_events (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                memory_id BIGINT UNSIGNED NULL,
                api_key_hash VARCHAR(128) NOT NULL,
                event_type VARCHAR(64) NOT NULL,
                request_id VARCHAR(128) NULL,
                metadata_json JSON NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_memory_events_api_type (api_key_hash, event_type),
                INDEX idx_memory_events_memory (memory_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        `);
    }

    async function insertMemory(memory) {
        const contentHash = memory.contentHash || createContentHash(memory.content);
        const [result] = await pool.execute(
            `INSERT INTO memory_entries
                (api_key_hash, content, content_hash, source_text, \`trigger\`, embedding_model, embedding_dim, status, metadata_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
            [
                memory.apiKeyHash,
                memory.content,
                contentHash,
                memory.sourceText || null,
                memory.trigger || null,
                memory.embeddingModel || null,
                memory.embeddingDim || null,
                JSON.stringify(memory.metadata || {})
            ]
        );

        return {
            ...memory,
            contentHash,
            id: result.insertId,
            status: 'active'
        };
    }

    async function findActiveByContentHash(apiKeyHash, contentHash) {
        const [rows] = await pool.execute(
            `SELECT * FROM memory_entries
             WHERE api_key_hash = ? AND content_hash = ? AND status = 'active'
             ORDER BY id ASC
             LIMIT 1`,
            [apiKeyHash, contentHash]
        );
        return normalizeMemory(rows[0]);
    }

    async function setMemoryStatus(id, status, metadata) {
        if (metadata === undefined) {
            await pool.execute('UPDATE memory_entries SET status = ? WHERE id = ?', [status, id]);
            return;
        }

        await pool.execute(
            `UPDATE memory_entries
             SET status = ?,
                 metadata_json = JSON_MERGE_PATCH(COALESCE(metadata_json, JSON_OBJECT()), ?)
             WHERE id = ?`,
            [status, JSON.stringify(metadata || {}), id]
        );
    }

    async function markIndexPending(id, metadata = {}) {
        await pool.execute(
            `UPDATE memory_entries
             SET metadata_json = JSON_MERGE_PATCH(COALESCE(metadata_json, JSON_OBJECT()), ?)
             WHERE id = ?`,
            [JSON.stringify({ ...metadata, indexStatus: 'pending' }), id]
        );
    }

    async function listMemories({
        apiKeyHash,
        status,
        category,
        triggerSource,
        indexStatus,
        q,
        limit = 50,
        offset = 0
    } = {}) {
        const { sql, params } = buildListMemoriesQuery({
            apiKeyHash,
            status,
            category,
            triggerSource,
            indexStatus,
            q,
            limit,
            offset
        });
        const [rows] = await pool.execute(sql, params);
        return rows.map(normalizeMemory);
    }

    async function getMemory(id) {
        const [rows] = await pool.execute('SELECT * FROM memory_entries WHERE id = ?', [id]);
        return normalizeMemory(rows[0]);
    }

    async function updateMemory(id, patch) {
        const fields = [];
        const params = [];
        if (patch.content !== undefined) {
            fields.push('content = ?');
            params.push(patch.content);
            fields.push('content_hash = ?');
            params.push(createContentHash(patch.content));
        }
        if (patch.status !== undefined) {
            fields.push('status = ?');
            params.push(patch.status);
        }
        if (patch.metadata !== undefined) {
            fields.push('metadata_json = ?');
            params.push(JSON.stringify(patch.metadata || {}));
        }
        if (fields.length === 0) return getMemory(id);

        params.push(id);
        await pool.execute(`UPDATE memory_entries SET ${fields.join(', ')} WHERE id = ?`, params);
        return getMemory(id);
    }

    async function deleteMemory(id) {
        await pool.execute("UPDATE memory_entries SET status = 'deleted' WHERE id = ?", [id]);
    }

    async function recordEvent(event) {
        await pool.execute(
            `INSERT INTO memory_events (memory_id, api_key_hash, event_type, request_id, metadata_json)
             VALUES (?, ?, ?, ?, ?)`,
            [
                event.memoryId || null,
                event.apiKeyHash,
                event.eventType,
                event.requestId || null,
                JSON.stringify(event.metadata || {})
            ]
        );
    }

    async function touchMemories(ids) {
        if (!ids?.length) return;
        const placeholders = ids.map(() => '?').join(',');
        await pool.execute(`UPDATE memory_entries SET last_used_at = CURRENT_TIMESTAMP WHERE id IN (${placeholders})`, ids);
    }

    async function listActiveMemoriesForReindex({ limit = 1000, offset = 0 } = {}) {
        const safeLimit = toBoundedInteger(limit, 1000, 1, 5000);
        const safeOffset = toBoundedInteger(offset, 0, 0, 1000000);
        const [rows] = await pool.execute(
            `SELECT * FROM memory_entries
             WHERE status = 'active'
             ORDER BY id ASC
             LIMIT ${safeLimit} OFFSET ${safeOffset}`,
            []
        );
        return rows.map(normalizeMemory);
    }

    async function stats() {
        const [rows] = await pool.execute(`
            SELECT status, COUNT(*) AS count
            FROM memory_entries
            GROUP BY status
        `);
        return rows.reduce((acc, row) => {
            acc[row.status] = Number(row.count);
            return acc;
        }, {});
    }

    async function close() {
        await pool.end();
    }

    await init();
    return {
        init,
        insertMemory,
        findActiveByContentHash,
        setMemoryStatus,
        markIndexPending,
        listMemories,
        getMemory,
        updateMemory,
        deleteMemory,
        recordEvent,
        touchMemories,
        listActiveMemoriesForReindex,
        stats,
        close
    };
}
