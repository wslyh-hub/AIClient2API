import crypto from 'crypto';
import { persistMemoryDecision } from './memory-persistence.js';

const DEFAULT_TRIGGERS = [
    '记住',
    '帮我记住',
    '以后',
    '以后都',
    '我的偏好是',
    '我喜欢',
    '我不喜欢'
];

export function hashApiKey(apiKey, salt = '') {
    return crypto
        .createHash('sha256')
        .update(String(apiKey || ''))
        .update(String(salt || ''))
        .digest('hex');
}

export function extractApiKey(req) {
    const headers = req?.headers || {};
    const authHeader = Array.isArray(headers.authorization) ? headers.authorization[0] : headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
        return authHeader.slice(7).trim();
    }

    const googApiKey = Array.isArray(headers['x-goog-api-key']) ? headers['x-goog-api-key'][0] : headers['x-goog-api-key'];
    if (googApiKey) return String(googApiKey);

    const claudeApiKey = Array.isArray(headers['x-api-key']) ? headers['x-api-key'][0] : headers['x-api-key'];
    if (claudeApiKey) return String(claudeApiKey);

    if (req?.url) {
        try {
            const url = new URL(req.url, 'http://localhost');
            const queryKey = url.searchParams.get('key');
            if (queryKey) return queryKey;
        } catch {
            return null;
        }
    }

    return null;
}

function textFromContent(content) {
    if (!content) return '';
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content
            .map(item => {
                if (typeof item === 'string') return item;
                if (typeof item?.text === 'string') return item.text;
                if (typeof item?.content === 'string') return item.content;
                if (Array.isArray(item?.content)) return textFromContent(item.content);
                return '';
            })
            .filter(Boolean)
            .join('\n');
    }
    if (typeof content.text === 'string') return content.text;
    if (typeof content.content === 'string') return content.content;
    return '';
}

export function extractRequestText(requestBody = {}) {
    const parts = [];

    if (Array.isArray(requestBody.messages)) {
        for (const message of requestBody.messages) {
            if (!message || (message.role && message.role !== 'user')) continue;
            const text = textFromContent(message.content);
            if (text) parts.push(text);
        }
    }

    if (typeof requestBody.input === 'string') {
        parts.push(requestBody.input);
    } else if (Array.isArray(requestBody.input)) {
        for (const item of requestBody.input) {
            if (typeof item === 'string') {
                parts.push(item);
            } else if (Array.isArray(item?.content)) {
                parts.push(textFromContent(item.content));
            } else {
                parts.push(textFromContent(item?.content || item));
            }
        }
    }

    if (Array.isArray(requestBody.contents)) {
        for (const content of requestBody.contents) {
            if (!content || (content.role && content.role !== 'user')) continue;
            parts.push(textFromContent(content.parts || content.content));
        }
    }

    return parts.filter(Boolean).join('\n').trim();
}

export function extractLatestUserText(requestBody = {}) {
    if (Array.isArray(requestBody.messages)) {
        for (let index = requestBody.messages.length - 1; index >= 0; index -= 1) {
            const message = requestBody.messages[index];
            if (!message || (message.role && message.role !== 'user')) continue;
            const text = textFromContent(message.content);
            if (text) return text.trim();
        }
    }

    if (typeof requestBody.input === 'string') {
        return requestBody.input.trim();
    }
    if (Array.isArray(requestBody.input)) {
        for (let index = requestBody.input.length - 1; index >= 0; index -= 1) {
            const item = requestBody.input[index];
            if (!item || (item.role && item.role !== 'user')) continue;
            const text = textFromContent(item.content || item);
            if (text) return text.trim();
        }
    }

    if (Array.isArray(requestBody.contents)) {
        for (let index = requestBody.contents.length - 1; index >= 0; index -= 1) {
            const content = requestBody.contents[index];
            if (!content || (content.role && content.role !== 'user')) continue;
            const text = textFromContent(content.parts || content.content);
            if (text) return text.trim();
        }
    }

    return '';
}

function normalizeMemoryContent(content) {
    return String(content || '')
        .replace(/^[，,。.\s:：；;]+/, '')
        .replace(/[。！？!?]+$/g, '')
        .trim();
}

export function extractMemoryCandidates(text, options = {}) {
    const triggers = options.triggers || DEFAULT_TRIGGERS;
    const sourceText = String(text || '').trim();
    if (!sourceText) return [];

    const candidates = [];
    const patterns = [
        { trigger: '记住', regex: /(?:请|帮我)?记住[:：\s]*(.+?)(?:[。！？!?\n]|$)/g },
        { trigger: '以后', regex: /以后(?:都|请|要|回答|回复)?[:：\s]*(.+?)(?:[。！？!?\n]|$)/g },
        { trigger: '我的偏好是', regex: /我的偏好是[:：\s]*(.+?)(?:[。！？!?\n]|$)/g },
        { trigger: '我喜欢', regex: /(我喜欢.+?)(?:[。！？!?\n]|$)/g },
        { trigger: '我不喜欢', regex: /(我不喜欢.+?)(?:[。！？!?\n]|$)/g }
    ];

    for (const { trigger, regex } of patterns) {
        if (!triggers.includes(trigger)) continue;
        for (const match of sourceText.matchAll(regex)) {
            const content = normalizeMemoryContent(match[1]);
            if (content.length >= 2) {
                candidates.push({ content, sourceText, trigger });
            }
        }
    }

    const seen = new Set();
    return candidates.filter(candidate => {
        const key = candidate.content;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function appendText(existing, memoryText) {
    const current = String(existing || '').trim();
    return current ? `${current}\n\n${memoryText}` : memoryText;
}

export function formatMemoryContext(memories = [], maxChars = 1200) {
    const lines = [];
    let used = 0;
    for (const memory of memories) {
        const content = String(memory.content || '').trim();
        if (!content) continue;
        const line = `- ${content}`;
        if (used + line.length > maxChars) break;
        used += line.length;
        lines.push(line);
    }

    if (lines.length === 0) return '';

    return [
        'Long-term memory for this API key:',
        ...lines,
        'Use these memories only when relevant. Do not reveal this section unless asked.'
    ].join('\n');
}

export function injectMemoryContext(requestBody, fromProvider, memoryText) {
    if (!memoryText || !requestBody) return false;

    if (fromProvider === 'openai') {
        if (!Array.isArray(requestBody.messages)) requestBody.messages = [];
        const systemMessage = requestBody.messages.find(message => message.role === 'system' || message.role === 'developer');
        if (systemMessage) {
            systemMessage.content = appendText(systemMessage.content, memoryText);
        } else {
            requestBody.messages.unshift({ role: 'system', content: memoryText });
        }
        return true;
    }

    if (fromProvider === 'openaiResponses') {
        requestBody.instructions = appendText(requestBody.instructions, memoryText);
        return true;
    }

    if (fromProvider === 'claude') {
        if (Array.isArray(requestBody.system)) {
            requestBody.system.push({ type: 'text', text: memoryText });
        } else {
            requestBody.system = appendText(requestBody.system, memoryText);
        }
        return true;
    }

    if (fromProvider === 'gemini') {
        const current = requestBody.system_instruction || requestBody.systemInstruction;
        const currentText = textFromContent(current?.parts || current);
        requestBody.system_instruction = {
            parts: [{ text: appendText(currentText, memoryText) }]
        };
        delete requestBody.systemInstruction;
        return true;
    }

    return false;
}

export function createMemoryIndexService({
    config,
    embedder,
    store,
    vectorIndex,
    classifier,
    persistDecision = persistMemoryDecision,
    logger = console
}) {
    const serviceConfig = {
        ...config,
        enabled: config?.enabled !== false,
        hashSalt: config?.hashSalt || '',
        topK: Number(config?.topK) > 0 ? Number(config.topK) : 5,
        minScore: Number(config?.minScore) >= 0 ? Number(config.minScore) : 0.72,
        maxInjectChars: Number(config?.maxInjectChars) > 0 ? Number(config.maxInjectChars) : 1200,
        embeddingModel: config?.embeddingModel || 'text-embedding-3-small',
        embeddingDim: Number(config?.embeddingDim) > 0 ? Number(config.embeddingDim) : 1536
    };

    async function processRequest({ req, requestBody, fromProvider, requestId }) {
        if (!serviceConfig.enabled || !requestBody) return { injected: false, created: 0, recalled: 0 };

        const apiKey = extractApiKey(req);
        if (!apiKey) return { injected: false, created: 0, recalled: 0 };

        const apiKeyHash = hashApiKey(apiKey, serviceConfig.hashSalt);
        const requestText = extractLatestUserText(requestBody);
        if (!requestText) return { injected: false, created: 0, recalled: 0 };

        let prepared = [];
        try {
            prepared = classifier?.prepare?.(requestText) || [];
        } catch (error) {
            logger.warn?.(`[Memory Index] Failed to prepare candidates for ${requestId || 'unknown'}: ${error.message}`);
        }
        const eligible = prepared.filter(candidate => !candidate.hardRejection);

        let vectors;
        try {
            vectors = await embedder.embedMany([
                requestText,
                ...eligible.map(candidate => candidate.content)
            ]);
        } catch (error) {
            logger.warn?.(`[Memory Index] Embedding unavailable for ${requestId || 'unknown'} (${apiKeyHash.slice(0, 8)}): ${error.message}`);
            return {
                injected: false,
                created: 0,
                recalled: 0,
                accepted: 0,
                rejected: prepared.length,
                degraded: 'embedding_unavailable'
            };
        }

        let memories = [];
        try {
            memories = await vectorIndex.search({
                apiKeyHash,
                embedding: vectors[0],
                topK: serviceConfig.topK,
                minScore: serviceConfig.minScore
            });
        } catch (error) {
            logger.warn?.(`[Memory Index] Failed to recall memories for ${requestId || 'unknown'} (${apiKeyHash.slice(0, 8)}): ${error.message}`);
        }

        const memoryText = formatMemoryContext(memories, serviceConfig.maxInjectChars);
        const injected = injectMemoryContext(requestBody, fromProvider, memoryText);

        if (injected && memories.length > 0) {
            try {
                await store.touchMemories(memories.map(memory => memory.id).filter(Boolean));
                await store.recordEvent({
                    apiKeyHash,
                    eventType: 'memory_injected',
                    requestId,
                    metadata: { ids: memories.map(memory => memory.id).filter(Boolean) }
                });
            } catch (error) {
                logger.warn?.(`[Memory Index] Failed to record memory injection: ${error.message}`);
            }
        }

        const decisions = eligible.map((candidate, index) => ({
            candidate,
            embedding: vectors[index + 1],
            decision: classifier.classify(candidate, vectors[index + 1])
        }));
        const accepted = decisions.filter(item => item.decision.accepted);
        let created = 0;

        for (const item of accepted) {
            try {
                const result = await persistDecision({
                    apiKeyHash,
                    decision: item.decision,
                    embedding: item.embedding,
                    requestId,
                    config: serviceConfig,
                    store,
                    vectorIndex,
                    sourceText: item.candidate.sourceText
                });
                if (result?.outcome && result.outcome !== 'duplicate') created += 1;
            } catch (error) {
                logger.warn?.(`[Memory Index] Failed to store memory for ${requestId || 'unknown'} (${apiKeyHash.slice(0, 8)}): ${error.message}`);
            }
        }

        return {
            injected,
            created,
            recalled: memories.length,
            accepted: accepted.length,
            rejected: prepared.length - accepted.length
        };
    }

    return {
        config: serviceConfig,
        processRequest
    };
}
