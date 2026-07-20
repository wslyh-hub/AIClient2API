import { createContentHash } from './storage.js';

const DEFAULT_DEDUP_SEMANTIC_SCORE = 0.96;
const DEFAULT_REVISION_MATCH_SCORE = 0.86;
const ADDITIVE_INTENT = /(?:补充|另外|还需要|同时)/u;

function finiteScore(value, fallback) {
    const score = Number(value);
    return Number.isFinite(score) ? score : fallback;
}

function assignDefined(target, key, value) {
    if (value !== undefined && value !== null) target[key] = value;
}

function createDecisionMetadata(decision, indexStatus = 'indexed') {
    const scores = decision?.scores || {};
    const metadata = {};

    assignDefined(metadata, 'triggerSource', decision?.triggerSource);
    assignDefined(metadata, 'semanticCategory', decision?.category ?? decision?.semanticCategory);
    assignDefined(metadata, 'matchedRegex', decision?.matchedRegex);
    assignDefined(metadata, 'matchedPositiveAnchor', decision?.matchedPositiveAnchor);
    assignDefined(metadata, 'matchedNegativeAnchor', decision?.matchedNegativeAnchor);
    assignDefined(metadata, 'positiveScore', scores.positive);
    assignDefined(metadata, 'negativeScore', scores.negative);
    assignDefined(metadata, 'margin', scores.margin);
    assignDefined(metadata, 'regexScore', scores.regex);
    assignDefined(metadata, 'durabilityScore', scores.durability);
    assignDefined(metadata, 'finalScore', scores.final);
    assignDefined(metadata, 'decisionReason', decision?.reason);
    metadata.revisionIntent = Boolean(decision?.revisionIntent);
    metadata.indexStatus = indexStatus;
    return metadata;
}

function bestRelatedMemory(memories) {
    return (Array.isArray(memories) ? memories : [])
        .filter(memory => memory?.id !== undefined && Number.isFinite(Number(memory.score)))
        .reduce((best, memory) => (
            !best || Number(memory.score) > Number(best.score) ? memory : best
        ), null);
}

function eventBase({ memoryId, apiKeyHash, eventType, requestId, metadata }) {
    return {
        memoryId,
        apiKeyHash,
        eventType,
        requestId,
        metadata
    };
}

function isAdditiveDecision(decision) {
    return ADDITIVE_INTENT.test(String(decision?.content || ''));
}

/**
 * Persist one accepted classifier decision while keeping MySQL authoritative.
 */
export async function persistMemoryDecision({
    apiKeyHash,
    decision,
    embedding,
    requestId,
    config = {},
    store,
    vectorIndex,
    sourceText
}) {
    const content = String(decision?.content || '').trim();
    const contentHash = createContentHash(content);
    const exactDedupEnabled = config.dedupExactEnabled !== false;
    const dedupSemanticScore = finiteScore(
        config.dedupSemanticScore,
        DEFAULT_DEDUP_SEMANTIC_SCORE
    );
    const revisionMatchScore = finiteScore(
        config.revisionMatchScore,
        DEFAULT_REVISION_MATCH_SCORE
    );
    const revisionEnabled = config.revisionEnabled !== false;
    const revisionIntent = revisionEnabled
        && Boolean(decision?.revisionIntent)
        && !isAdditiveDecision(decision);

    if (exactDedupEnabled) {
        const exactDuplicate = await store.findActiveByContentHash(apiKeyHash, contentHash);
        if (exactDuplicate) {
            await store.touchMemories([exactDuplicate.id]);
            await store.recordEvent(eventBase({
                memoryId: exactDuplicate.id,
                apiKeyHash,
                eventType: 'memory_duplicate_skipped',
                requestId,
                metadata: {
                    duplicateType: 'exact',
                    contentHash
                }
            }));
            return { outcome: 'duplicate', memoryId: exactDuplicate.id };
        }
    }

    const enabledThresholds = [dedupSemanticScore];
    if (revisionIntent) enabledThresholds.push(revisionMatchScore);
    const searchRelated = vectorIndex.searchRelated || vectorIndex.search;
    let related = [];
    try {
        related = await searchRelated.call(vectorIndex, {
            apiKeyHash,
            embedding,
            topK: 3,
            minScore: Math.min(...enabledThresholds)
        });
    } catch {
        related = [];
    }
    const bestRelated = bestRelatedMemory(related);

    if (!revisionIntent && bestRelated && Number(bestRelated.score) >= dedupSemanticScore) {
        await store.touchMemories([bestRelated.id]);
        await store.recordEvent(eventBase({
            memoryId: bestRelated.id,
            apiKeyHash,
            eventType: 'memory_duplicate_skipped',
            requestId,
            metadata: {
                duplicateType: 'semantic',
                similarity: Number(bestRelated.score),
                contentHash
            }
        }));
        return { outcome: 'duplicate', memoryId: bestRelated.id };
    }

    const supersededMemory = revisionIntent
        && bestRelated
        && Number(bestRelated.score) >= revisionMatchScore
        ? bestRelated
        : null;
    const metadata = createDecisionMetadata(decision);
    if (supersededMemory) metadata.supersedesMemoryId = supersededMemory.id;

    const memory = await store.insertMemory({
        apiKeyHash,
        content,
        sourceText: sourceText ?? decision?.sourceText ?? content,
        trigger: decision?.matchedRegex ?? decision?.trigger ?? null,
        embeddingModel: config.embeddingModel,
        embeddingDim: finiteScore(config.embeddingDim, embedding?.length || null),
        contentHash,
        metadata
    });

    try {
        await vectorIndex.upsertMemory({
            ...memory,
            apiKeyHash,
            embedding,
            metadata
        });
    } catch (error) {
        const pendingMetadata = {
            ...metadata,
            indexStatus: 'pending'
        };
        await store.markIndexPending(memory.id, pendingMetadata);
        await store.recordEvent(eventBase({
            memoryId: memory.id,
            apiKeyHash,
            eventType: 'memory_index_pending',
            requestId,
            metadata: {
                errorName: error?.name || 'Error',
                errorCode: error?.code || null
            }
        }));
        return { outcome: 'index_pending', memoryId: memory.id };
    }

    if (supersededMemory) {
        await store.setMemoryStatus(supersededMemory.id, 'superseded', {
            ...(supersededMemory.metadata || {}),
            supersededByMemoryId: memory.id
        });
        let cleanupPending = false;
        try {
            await vectorIndex.removeMemory(supersededMemory.id);
        } catch (error) {
            cleanupPending = true;
            await store.markIndexPending(supersededMemory.id, {
                indexStatus: 'pending',
                pendingOperation: 'remove',
                supersededByMemoryId: memory.id
            });
            await store.recordEvent(eventBase({
                memoryId: supersededMemory.id,
                apiKeyHash,
                eventType: 'memory_index_cleanup_pending',
                requestId,
                metadata: {
                    pendingOperation: 'remove',
                    errorName: error?.name || 'Error',
                    errorCode: error?.code || null
                }
            }));
        }
        await store.updateMemory(memory.id, { metadata });
        await store.recordEvent(eventBase({
            memoryId: memory.id,
            apiKeyHash,
            eventType: 'memory_superseded',
            requestId,
            metadata: {
                supersededMemoryId: supersededMemory.id,
                similarity: Number(supersededMemory.score)
            }
        }));
        return {
            outcome: 'superseded',
            memoryId: memory.id,
            supersededMemoryId: supersededMemory.id,
            ...(cleanupPending ? { cleanupPending: true } : {})
        };
    }

    await store.recordEvent(eventBase({
        memoryId: memory.id,
        apiKeyHash,
        eventType: 'memory_created',
        requestId,
        metadata: {
            contentHash,
            indexStatus: 'indexed'
        }
    }));
    return { outcome: 'created', memoryId: memory.id };
}
