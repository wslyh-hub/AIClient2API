import { persistMemoryDecision } from '../src/plugins/memory-index/memory-persistence.js';
import { createContentHash as createStorageContentHash } from '../src/plugins/memory-index/storage.js';

const API_KEY_HASH = 'hashed-user-key';
const BASE_CONFIG = {
    dedupExactEnabled: true,
    dedupSemanticScore: 0.96,
    revisionEnabled: true,
    revisionMatchScore: 0.86,
    embeddingModel: 'embedding-test',
    embeddingDim: 3
};

function expectedContentHash(content) {
    return createStorageContentHash(content);
}

function acceptedDecision(overrides = {}) {
    return {
        accepted: true,
        content: '我长期使用 Debian',
        category: 'habit',
        triggerSource: 'hybrid',
        revisionIntent: false,
        matchedRegex: '长期',
        matchedPositiveAnchor: '长期工作习惯',
        matchedNegativeAnchor: '一次性任务',
        scores: {
            positive: 0.91,
            negative: 0.2,
            margin: 0.71,
            regex: 0.8,
            durability: 1,
            final: 0.904
        },
        ...overrides
    };
}

function createDependencies(overrides = {}) {
    const calls = [];
    const store = {
        findActiveByContentHash: jest.fn(async () => null),
        touchMemories: jest.fn(async ids => calls.push(`touch:${ids.join(',')}`)),
        insertMemory: jest.fn(async memory => {
            calls.push('mysql:insert');
            return { ...memory, id: 22, status: 'active' };
        }),
        setMemoryStatus: jest.fn(async (id, status) => calls.push(`mysql:status:${id}:${status}`)),
        markIndexPending: jest.fn(async id => calls.push(`mysql:pending:${id}`)),
        updateMemory: jest.fn(async (id, patch) => {
            calls.push(`mysql:update:${id}`);
            return { id, ...patch };
        }),
        recordEvent: jest.fn(async event => calls.push(`event:${event.eventType}`))
    };
    const vectorIndex = {
        searchRelated: jest.fn(async () => []),
        upsertMemory: jest.fn(async () => calls.push('redis:upsert')),
        removeMemory: jest.fn(async id => calls.push(`redis:remove:${id}`))
    };

    Object.assign(store, overrides.store);
    Object.assign(vectorIndex, overrides.vectorIndex);
    return { calls, store, vectorIndex };
}

function persistArgs(dependencies, overrides = {}) {
    return {
        apiKeyHash: API_KEY_HASH,
        decision: acceptedDecision(),
        embedding: [1, 0, 0],
        requestId: 'req-1',
        config: BASE_CONFIG,
        store: dependencies.store,
        vectorIndex: dependencies.vectorIndex,
        ...overrides
    };
}

describe('memory persistence deduplication', () => {
    test('falls back to the existing vector search method', async () => {
        const dependencies = createDependencies();
        const search = jest.fn(async () => []);
        delete dependencies.vectorIndex.searchRelated;
        dependencies.vectorIndex.search = search;

        await expect(persistMemoryDecision(persistArgs(dependencies))).resolves.toEqual({
            outcome: 'created',
            memoryId: 22
        });
        expect(search).toHaveBeenCalledWith(expect.objectContaining({
            apiKeyHash: API_KEY_HASH,
            minScore: 0.96
        }));
    });

    test('continues with MySQL persistence when Redis deduplication search fails', async () => {
        const dependencies = createDependencies({
            vectorIndex: {
                searchRelated: jest.fn(async () => {
                    throw new Error('redis search unavailable');
                })
            }
        });

        await expect(persistMemoryDecision(persistArgs(dependencies))).resolves.toEqual({
            outcome: 'created',
            memoryId: 22
        });
        expect(dependencies.store.insertMemory).toHaveBeenCalledTimes(1);
        expect(dependencies.vectorIndex.upsertMemory).toHaveBeenCalledTimes(1);
    });

    test('uses the storage fingerprint algorithm for Unicode punctuation', async () => {
        const dependencies = createDependencies();
        const content = '我长期使用 Debian）';

        await persistMemoryDecision(persistArgs(dependencies, {
            decision: acceptedDecision({ content })
        }));

        expect(dependencies.store.findActiveByContentHash).toHaveBeenCalledWith(
            API_KEY_HASH,
            createStorageContentHash(content)
        );
    });

    test('skips an exact active duplicate, touches it, and records the skip', async () => {
        const dependencies = createDependencies({
            store: {
                findActiveByContentHash: jest.fn(async () => ({ id: 7, content: '我长期使用 Debian' }))
            }
        });

        await expect(persistMemoryDecision(persistArgs(dependencies))).resolves.toEqual({
            outcome: 'duplicate',
            memoryId: 7
        });

        expect(dependencies.store.findActiveByContentHash).toHaveBeenCalledWith(
            API_KEY_HASH,
            expectedContentHash('我长期使用 Debian')
        );
        expect(dependencies.store.touchMemories).toHaveBeenCalledWith([7]);
        expect(dependencies.store.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
            memoryId: 7,
            apiKeyHash: API_KEY_HASH,
            eventType: 'memory_duplicate_skipped',
            requestId: 'req-1',
            metadata: expect.objectContaining({ duplicateType: 'exact' })
        }));
        expect(dependencies.vectorIndex.searchRelated).not.toHaveBeenCalled();
        expect(dependencies.store.insertMemory).not.toHaveBeenCalled();
        expect(dependencies.vectorIndex.upsertMemory).not.toHaveBeenCalled();
    });

    test('skips a non-revision semantic duplicate at the 0.96 boundary', async () => {
        const dependencies = createDependencies({
            vectorIndex: {
                searchRelated: jest.fn(async () => [
                    { id: 14, content: '我的服务器长期运行 Debian', score: 0.96 },
                    { id: 13, content: '较低分记忆', score: 0.8 }
                ])
            }
        });

        const result = await persistMemoryDecision(persistArgs(dependencies));

        expect(result).toEqual({ outcome: 'duplicate', memoryId: 14 });
        expect(dependencies.vectorIndex.searchRelated).toHaveBeenCalledWith({
            apiKeyHash: API_KEY_HASH,
            embedding: [1, 0, 0],
            topK: 3,
            minScore: 0.96
        });
        expect(dependencies.store.touchMemories).toHaveBeenCalledWith([14]);
        expect(dependencies.store.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
            eventType: 'memory_duplicate_skipped',
            metadata: expect.objectContaining({ duplicateType: 'semantic', similarity: 0.96 })
        }));
        expect(dependencies.store.insertMemory).not.toHaveBeenCalled();
    });

    test('stores a related 0.95 memory as an additive memory', async () => {
        const dependencies = createDependencies({
            vectorIndex: {
                searchRelated: jest.fn(async () => [
                    { id: 18, content: '我使用 Debian 部署服务', score: 0.95 }
                ])
            }
        });

        const result = await persistMemoryDecision(persistArgs(dependencies, {
            decision: acceptedDecision({ content: '另外我使用 Docker Compose 管理容器' })
        }));

        expect(result).toEqual({ outcome: 'created', memoryId: 22 });
        expect(dependencies.store.insertMemory).toHaveBeenCalledTimes(1);
        expect(dependencies.vectorIndex.upsertMemory).toHaveBeenCalledTimes(1);
        expect(dependencies.store.setMemoryStatus).not.toHaveBeenCalled();
        expect(dependencies.vectorIndex.removeMemory).not.toHaveBeenCalled();
    });

    test('treats additive wording as new even when upstream flags revision intent', async () => {
        const dependencies = createDependencies({
            vectorIndex: {
                searchRelated: jest.fn(async () => [
                    { id: 18, content: '我使用 Debian 部署服务', score: 0.92 }
                ])
            }
        });

        const result = await persistMemoryDecision(persistArgs(dependencies, {
            decision: acceptedDecision({
                content: '补充：我同时使用 Docker Compose 管理容器',
                revisionIntent: true
            })
        }));

        expect(result).toEqual({ outcome: 'created', memoryId: 22 });
        expect(dependencies.store.setMemoryStatus).not.toHaveBeenCalled();
        expect(dependencies.vectorIndex.removeMemory).not.toHaveBeenCalled();
    });
});

describe('memory persistence revisions', () => {
    test('indexes the new memory before superseding and unlinking the old memory', async () => {
        const dependencies = createDependencies({
            vectorIndex: {
                searchRelated: jest.fn(async () => [
                    { id: 18, content: '后端长期使用 Python', score: 0.89, metadata: { retained: true } }
                ])
            }
        });
        const decision = acceptedDecision({
            content: '以后后端改为使用 Go',
            category: 'project_rule',
            revisionIntent: true
        });

        const result = await persistMemoryDecision(persistArgs(dependencies, {
            decision,
            requestId: 'req-revision'
        }));

        expect(result).toEqual({
            outcome: 'superseded',
            memoryId: 22,
            supersededMemoryId: 18
        });
        expect(dependencies.vectorIndex.searchRelated).toHaveBeenCalledWith(expect.objectContaining({
            minScore: 0.86
        }));
        expect(dependencies.store.insertMemory).toHaveBeenCalledWith(expect.objectContaining({
            metadata: expect.objectContaining({
                revisionIntent: true,
                supersedesMemoryId: 18,
                indexStatus: 'indexed'
            })
        }));
        expect(dependencies.store.setMemoryStatus).toHaveBeenCalledWith(18, 'superseded', {
            retained: true,
            supersededByMemoryId: 22
        });
        expect(dependencies.vectorIndex.removeMemory).toHaveBeenCalledWith(18);
        expect(dependencies.store.updateMemory).toHaveBeenCalledWith(22, {
            metadata: expect.objectContaining({
                supersedesMemoryId: 18,
                indexStatus: 'indexed'
            })
        });
        expect(dependencies.store.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
            memoryId: 22,
            eventType: 'memory_superseded',
            requestId: 'req-revision',
            metadata: expect.objectContaining({ supersededMemoryId: 18, similarity: 0.89 })
        }));

        const insertIndex = dependencies.calls.indexOf('mysql:insert');
        const upsertIndex = dependencies.calls.indexOf('redis:upsert');
        const statusIndex = dependencies.calls.indexOf('mysql:status:18:superseded');
        const removeIndex = dependencies.calls.indexOf('redis:remove:18');
        const linkIndex = dependencies.calls.indexOf('mysql:update:22');
        expect(insertIndex).toBeLessThan(upsertIndex);
        expect(upsertIndex).toBeLessThan(statusIndex);
        expect(statusIndex).toBeLessThan(removeIndex);
        expect(removeIndex).toBeLessThan(linkIndex);
    });

    test('does not supersede an old memory without explicit revision intent', async () => {
        const dependencies = createDependencies({
            vectorIndex: {
                searchRelated: jest.fn(async () => [
                    { id: 18, content: '后端长期使用 Python', score: 0.89 }
                ])
            }
        });

        const result = await persistMemoryDecision(persistArgs(dependencies, {
            decision: acceptedDecision({ content: '后端长期使用 Go', revisionIntent: false })
        }));

        expect(result).toEqual({ outcome: 'created', memoryId: 22 });
        expect(dependencies.store.setMemoryStatus).not.toHaveBeenCalled();
        expect(dependencies.vectorIndex.removeMemory).not.toHaveBeenCalled();
    });

    test('does not supersede when revision similarity is below 0.86', async () => {
        const dependencies = createDependencies({
            vectorIndex: {
                searchRelated: jest.fn(async () => [
                    { id: 18, content: '无关旧记忆', score: 0.85 }
                ])
            }
        });

        const result = await persistMemoryDecision(persistArgs(dependencies, {
            decision: acceptedDecision({ content: '以后后端改为使用 Go', revisionIntent: true })
        }));

        expect(result).toEqual({ outcome: 'created', memoryId: 22 });
        expect(dependencies.store.setMemoryStatus).not.toHaveBeenCalled();
        expect(dependencies.vectorIndex.removeMemory).not.toHaveBeenCalled();
    });

    test('marks stale Redis cleanup pending when removing a superseded memory fails', async () => {
        const dependencies = createDependencies({
            vectorIndex: {
                searchRelated: jest.fn(async () => [
                    { id: 18, content: '后端长期使用 Python', score: 0.89 }
                ]),
                removeMemory: jest.fn(async () => {
                    throw new Error('redis remove unavailable');
                })
            }
        });

        await expect(persistMemoryDecision(persistArgs(dependencies, {
            decision: acceptedDecision({
                content: '以后后端改为使用 Go',
                revisionIntent: true
            })
        }))).resolves.toEqual({
            outcome: 'superseded',
            memoryId: 22,
            supersededMemoryId: 18,
            cleanupPending: true
        });
        expect(dependencies.store.markIndexPending).toHaveBeenCalledWith(18, expect.objectContaining({
            indexStatus: 'pending',
            pendingOperation: 'remove'
        }));
    });
});

describe('memory persistence failure ordering and metadata', () => {
    test('propagates a MySQL insert failure without writing Redis', async () => {
        const dependencies = createDependencies({
            store: {
                insertMemory: jest.fn(async () => {
                    throw new Error('mysql unavailable');
                })
            }
        });

        await expect(persistMemoryDecision(persistArgs(dependencies))).rejects.toThrow('mysql unavailable');
        expect(dependencies.vectorIndex.upsertMemory).not.toHaveBeenCalled();
        expect(dependencies.store.markIndexPending).not.toHaveBeenCalled();
    });

    test('keeps MySQL data and marks it pending when Redis upsert fails', async () => {
        const dependencies = createDependencies({
            vectorIndex: {
                upsertMemory: jest.fn(async () => {
                    throw new Error('redis unavailable');
                })
            }
        });

        const result = await persistMemoryDecision(persistArgs(dependencies));

        expect(result).toEqual({ outcome: 'index_pending', memoryId: 22 });
        expect(dependencies.store.markIndexPending).toHaveBeenCalledWith(22, expect.objectContaining({
            indexStatus: 'pending'
        }));
        expect(dependencies.store.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
            memoryId: 22,
            apiKeyHash: API_KEY_HASH,
            eventType: 'memory_index_pending',
            requestId: 'req-1',
            metadata: expect.objectContaining({ errorName: 'Error' })
        }));
        expect(dependencies.store.setMemoryStatus).not.toHaveBeenCalled();
        expect(dependencies.vectorIndex.removeMemory).not.toHaveBeenCalled();
        expect(dependencies.calls.indexOf('mysql:insert')).toBeLessThan(dependencies.calls.indexOf('mysql:pending:22'));
    });

    test('stores complete decision metadata without API key plaintext', async () => {
        const dependencies = createDependencies();
        const decision = acceptedDecision({ apiKey: 'sk-plaintext-must-not-leak' });

        await persistMemoryDecision(persistArgs(dependencies, {
            decision,
            sourceText: '请记住我长期使用 Debian'
        }));

        const inserted = dependencies.store.insertMemory.mock.calls[0][0];
        expect(inserted).toMatchObject({
            apiKeyHash: API_KEY_HASH,
            content: decision.content,
            sourceText: '请记住我长期使用 Debian',
            trigger: '长期',
            embeddingModel: 'embedding-test',
            embeddingDim: 3,
            contentHash: expectedContentHash(decision.content)
        });
        expect(inserted.metadata).toEqual(expect.objectContaining({
            triggerSource: 'hybrid',
            semanticCategory: 'habit',
            matchedRegex: '长期',
            matchedPositiveAnchor: '长期工作习惯',
            matchedNegativeAnchor: '一次性任务',
            positiveScore: 0.91,
            negativeScore: 0.2,
            margin: 0.71,
            regexScore: 0.8,
            durabilityScore: 1,
            finalScore: 0.904,
            revisionIntent: false,
            indexStatus: 'indexed'
        }));
        expect(JSON.stringify(inserted.metadata)).not.toContain('sk-plaintext-must-not-leak');
        expect(dependencies.calls.indexOf('mysql:insert')).toBeLessThan(dependencies.calls.indexOf('redis:upsert'));
    });
});
