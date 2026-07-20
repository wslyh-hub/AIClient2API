import {
    buildListMemoriesQuery,
    createContentHash,
    createMySqlMemoryStore,
    migrateContentHashes
} from '../src/plugins/memory-index/storage.js';

function makeMemoryRow(overrides = {}) {
    return {
        id: 7,
        api_key_hash: 'api-hash',
        content: '我长期使用 Debian',
        content_hash: createContentHash('我长期使用 Debian'),
        source_text: '请记住我长期使用 Debian',
        trigger: '请记住',
        embedding_model: 'embedding-test',
        embedding_dim: 3,
        status: 'active',
        metadata_json: JSON.stringify({ category: 'habit' }),
        created_at: new Date('2026-07-20T00:00:00.000Z'),
        updated_at: new Date('2026-07-20T00:00:00.000Z'),
        last_used_at: null,
        ...overrides
    };
}

function createSchemaAwarePool({ hasContentHash = false, hasContentHashIndex = false } = {}) {
    const calls = [];
    let columnExists = hasContentHash;
    let indexExists = hasContentHashIndex;

    const dispatch = async (sql, params = []) => {
        const normalizedSql = String(sql).replace(/\s+/gu, ' ').trim();
        calls.push({ sql: normalizedSql, params });

        if (normalizedSql.includes('CREATE TABLE IF NOT EXISTS memory_entries')) return [{ affectedRows: 0 }];
        if (normalizedSql.includes('CREATE TABLE IF NOT EXISTS memory_events')) return [{ affectedRows: 0 }];
        if (normalizedSql.includes('information_schema.columns')) {
            return [columnExists ? [{ present: 1 }] : []];
        }
        if (normalizedSql.startsWith('ALTER TABLE memory_entries ADD COLUMN content_hash')) {
            columnExists = true;
            return [{ affectedRows: 0 }];
        }
        if (normalizedSql.includes('content_hash IS NULL') && normalizedSql.startsWith('SELECT')) {
            return [[]];
        }
        if (normalizedSql.includes('information_schema.statistics')) {
            return [indexExists ? [{ present: 1 }] : []];
        }
        if (normalizedSql.startsWith('CREATE INDEX idx_memory_api_content_hash')) {
            indexExists = true;
            return [{ affectedRows: 0 }];
        }
        throw new Error(`Unexpected SQL: ${normalizedSql}`);
    };

    return {
        calls,
        query: dispatch,
        execute: dispatch,
        end: async () => {}
    };
}

describe('memory content fingerprints', () => {
    test('normalizes whitespace, trailing Chinese and English punctuation, and Latin case', () => {
        const expected = createContentHash('我长期使用 debian');

        expect(createContentHash('我长期使用 Debian。')).toBe(expected);
        expect(createContentHash('  我长期使用   DEBIAN!!  ')).toBe(expected);
        expect(createContentHash('我长期使用 debian，；')).toBe(expected);
    });
});

describe('memory management filters', () => {
    test('filters decision metadata with bound JSON values', () => {
        const query = buildListMemoriesQuery({
            status: 'active',
            category: 'habit',
            triggerSource: 'semantic',
            indexStatus: 'pending',
            limit: 25,
            offset: 0
        });

        expect(query.sql).toContain("JSON_UNQUOTE(JSON_EXTRACT(metadata_json, '$.semanticCategory')) = ?");
        expect(query.sql).toContain("JSON_UNQUOTE(JSON_EXTRACT(metadata_json, '$.triggerSource')) = ?");
        expect(query.sql).toContain("JSON_UNQUOTE(JSON_EXTRACT(metadata_json, '$.indexStatus')) = ?");
        expect(query.params).toEqual(['active', 'habit', 'semantic', 'pending']);
    });
});

describe('memory content-hash migration', () => {
    test('backfills every missing hash with an ID cursor and an inlined bounded batch size', async () => {
        const selectedCursors = [];
        const selectSql = [];
        const updates = [];
        const batches = new Map([
            [0, [
                { id: 1, content: '我长期使用 Debian。' },
                { id: 3, content: '我通常使用 Docker。' }
            ]],
            [3, [
                { id: 7, content: '项目固定使用 MySQL。' },
                { id: 9, content: '回答长期使用中文。' }
            ]],
            [9, []]
        ]);
        const pool = {
            execute: async (sql, params) => {
                const normalizedSql = String(sql).replace(/\s+/gu, ' ').trim();
                if (normalizedSql.startsWith('SELECT id, content FROM memory_entries')) {
                    selectedCursors.push(params[0]);
                    selectSql.push(normalizedSql);
                    return [batches.get(params[0]) || []];
                }
                if (normalizedSql.startsWith('UPDATE memory_entries SET content_hash')) {
                    updates.push(params);
                    return [{ affectedRows: 1 }];
                }
                throw new Error(`Unexpected SQL: ${normalizedSql}`);
            }
        };

        const migrated = await migrateContentHashes(pool, { batchSize: 2 });

        expect(migrated).toBe(4);
        expect(selectedCursors).toEqual([0, 3, 9]);
        expect(selectSql).toHaveLength(3);
        expect(selectSql.every(sql => sql.includes('ORDER BY id ASC LIMIT 2'))).toBe(true);
        expect(selectSql.every(sql => !sql.includes('LIMIT ?'))).toBe(true);
        expect(updates).toEqual([
            [createContentHash('我长期使用 Debian。'), 1],
            [createContentHash('我通常使用 Docker。'), 3],
            [createContentHash('项目固定使用 MySQL。'), 7],
            [createContentHash('回答长期使用中文。'), 9]
        ]);
    });

    test('bounds unsafe batch sizes before placing them in SQL', async () => {
        const sqlCalls = [];
        const pool = {
            execute: async (sql) => {
                sqlCalls.push(String(sql).replace(/\s+/gu, ' ').trim());
                return [[]];
            }
        };

        await migrateContentHashes(pool, { batchSize: '2; DROP TABLE memory_entries' });

        expect(sqlCalls[0]).toContain('LIMIT 500');
        expect(sqlCalls[0]).not.toContain('DROP TABLE');
    });

    test('adds a missing column and ordinary index only once across repeated initialization', async () => {
        const pool = createSchemaAwarePool();
        const store = await createMySqlMemoryStore(
            { mysqlUrl: 'mysql://unused', migrationBatchSize: 25 },
            { pool }
        );

        await store.init();

        const alters = pool.calls.filter(call => call.sql.startsWith(
            'ALTER TABLE memory_entries ADD COLUMN content_hash CHAR(64) NULL'
        ));
        const indexes = pool.calls.filter(call => call.sql.startsWith(
            'CREATE INDEX idx_memory_api_content_hash ON memory_entries (api_key_hash, content_hash, status)'
        ));
        expect(alters).toHaveLength(1);
        expect(indexes).toHaveLength(1);
    });
});

describe('memory store fingerprint contract', () => {
    test('writes content_hash and exposes it from an active exact-match lookup', async () => {
        const schemaPool = createSchemaAwarePool({
            hasContentHash: true,
            hasContentHashIndex: true
        });
        const row = makeMemoryRow();
        const calls = schemaPool.calls;
        const baseExecute = schemaPool.execute;
        schemaPool.execute = async (sql, params = []) => {
            const normalizedSql = String(sql).replace(/\s+/gu, ' ').trim();
            if (normalizedSql.startsWith('INSERT INTO memory_entries')) {
                calls.push({ sql: normalizedSql, params });
                return [{ insertId: 11 }];
            }
            if (normalizedSql.startsWith('SELECT * FROM memory_entries WHERE api_key_hash')) {
                calls.push({ sql: normalizedSql, params });
                return [[row]];
            }
            return baseExecute(sql, params);
        };
        const store = await createMySqlMemoryStore(
            { mysqlUrl: 'mysql://unused' },
            { pool: schemaPool }
        );

        const inserted = await store.insertMemory({
            apiKeyHash: 'api-hash',
            content: '我长期使用 Debian。',
            sourceText: '请记住我长期使用 Debian。',
            trigger: '请记住',
            embeddingModel: 'embedding-test',
            embeddingDim: 3,
            metadata: { category: 'habit' }
        });
        const found = await store.findActiveByContentHash('api-hash', row.content_hash);

        const insertCall = calls.find(call => call.sql.startsWith('INSERT INTO memory_entries'));
        expect(insertCall.sql).toContain('content_hash');
        expect(insertCall.params[1]).toBe('我长期使用 Debian。');
        expect(insertCall.params).toContain(createContentHash('我长期使用 Debian。'));
        expect(inserted.content).toBe('我长期使用 Debian。');
        expect(inserted.contentHash).toBe(createContentHash('我长期使用 Debian。'));
        expect(found).toMatchObject({
            id: 7,
            apiKeyHash: 'api-hash',
            contentHash: row.content_hash,
            status: 'active',
            metadata: { category: 'habit' }
        });
    });

    test('updates memory status and marks an index pending without replacing existing metadata', async () => {
        const schemaPool = createSchemaAwarePool({
            hasContentHash: true,
            hasContentHashIndex: true
        });
        const calls = schemaPool.calls;
        const baseExecute = schemaPool.execute;
        schemaPool.execute = async (sql, params = []) => {
            const normalizedSql = String(sql).replace(/\s+/gu, ' ').trim();
            if (normalizedSql.startsWith('UPDATE memory_entries SET status = ?')) {
                calls.push({ sql: normalizedSql, params });
                return [{ affectedRows: 1 }];
            }
            if (normalizedSql.startsWith('UPDATE memory_entries SET metadata_json = JSON_MERGE_PATCH')) {
                calls.push({ sql: normalizedSql, params });
                return [{ affectedRows: 1 }];
            }
            return baseExecute(sql, params);
        };
        const store = await createMySqlMemoryStore(
            { mysqlUrl: 'mysql://unused' },
            { pool: schemaPool }
        );

        await store.setMemoryStatus(18, 'superseded', { supersededByMemoryId: 22 });
        await store.markIndexPending(22, { reason: 'redis_unavailable' });

        const statusCall = calls.find(call => call.sql.startsWith('UPDATE memory_entries SET status = ?'));
        const pendingCall = calls.find(call => call.sql.startsWith(
            'UPDATE memory_entries SET metadata_json = JSON_MERGE_PATCH'
        ));
        expect(statusCall.params).toEqual([
            'superseded',
            JSON.stringify({ supersededByMemoryId: 22 }),
            18
        ]);
        expect(statusCall.sql).toContain('JSON_MERGE_PATCH');
        expect(pendingCall.params).toEqual([
            JSON.stringify({ reason: 'redis_unavailable', indexStatus: 'pending' }),
            22
        ]);
    });

    test('recomputes content_hash when management edits memory content', async () => {
        const schemaPool = createSchemaAwarePool({
            hasContentHash: true,
            hasContentHashIndex: true
        });
        const calls = schemaPool.calls;
        const baseExecute = schemaPool.execute;
        const editedContent = '我长期使用 PostgreSQL';
        schemaPool.execute = async (sql, params = []) => {
            const normalizedSql = String(sql).replace(/\s+/gu, ' ').trim();
            if (normalizedSql.startsWith('UPDATE memory_entries SET content = ?')) {
                calls.push({ sql: normalizedSql, params });
                return [{ affectedRows: 1 }];
            }
            if (normalizedSql.startsWith('SELECT * FROM memory_entries WHERE id = ?')) {
                calls.push({ sql: normalizedSql, params });
                return [[makeMemoryRow({
                    content: editedContent,
                    content_hash: createContentHash(editedContent)
                })]];
            }
            return baseExecute(sql, params);
        };
        const store = await createMySqlMemoryStore(
            { mysqlUrl: 'mysql://unused' },
            { pool: schemaPool }
        );

        await store.updateMemory(7, { content: editedContent });

        const updateCall = calls.find(call => call.sql.startsWith('UPDATE memory_entries SET content = ?'));
        expect(updateCall.sql).toContain('content_hash = ?');
        expect(updateCall.params).toEqual([editedContent, createContentHash(editedContent), 7]);
    });

    test('inlines bounded reindex pagination for MySQL 8.4 prepared statements', async () => {
        const schemaPool = createSchemaAwarePool({
            hasContentHash: true,
            hasContentHashIndex: true
        });
        const calls = schemaPool.calls;
        const baseExecute = schemaPool.execute;
        schemaPool.execute = async (sql, params = []) => {
            const normalizedSql = String(sql).replace(/\s+/gu, ' ').trim();
            if (normalizedSql.startsWith("SELECT * FROM memory_entries WHERE status = 'active'")) {
                calls.push({ sql: normalizedSql, params });
                return [[]];
            }
            return baseExecute(sql, params);
        };
        const store = await createMySqlMemoryStore(
            { mysqlUrl: 'mysql://unused' },
            { pool: schemaPool }
        );

        await store.listActiveMemoriesForReindex({ limit: '25', offset: '10' });

        const selectCall = calls.find(call => call.sql.startsWith(
            "SELECT * FROM memory_entries WHERE status = 'active'"
        ));
        expect(selectCall.sql).toContain('LIMIT 25 OFFSET 10');
        expect(selectCall.sql).not.toContain('LIMIT ? OFFSET ?');
        expect(selectCall.params).toEqual([]);
    });
});
