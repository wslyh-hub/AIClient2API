import {
    createMemoryIndexService,
    extractMemoryCandidates,
    extractLatestUserText,
    extractRequestText,
    hashApiKey,
    injectMemoryContext
} from '../src/plugins/memory-index/memory-utils.js';
import {
    handleMemoryIndexRoutes,
    setAdminTokenChecker,
    setMemoryServiceGetter
} from '../src/plugins/memory-index/api-routes.js';
import { buildListMemoriesQuery } from '../src/plugins/memory-index/storage.js';
import { isPluginNetworkAllowed } from '../src/core/plugin-network-permissions.js';
import { Readable } from 'stream';

describe('memory-index plugin utilities', () => {
    test('hashApiKey creates stable non-plaintext user identifiers', () => {
        const first = hashApiKey('sk-user-secret', 'salt-a');
        const second = hashApiKey('sk-user-secret', 'salt-a');
        const otherSalt = hashApiKey('sk-user-secret', 'salt-b');

        expect(first).toBe(second);
        expect(first).not.toContain('sk-user-secret');
        expect(first).not.toBe('sk-user-secret');
        expect(otherSalt).not.toBe(first);
    });

    test('extractMemoryCandidates captures explicit long-term memory instructions', () => {
        const candidates = extractMemoryCandidates('请记住我喜欢简洁回答，以后回答不要太长。');

        expect(candidates.length).toBeGreaterThanOrEqual(1);
        expect(candidates.map(item => item.content).join('\n')).toContain('喜欢简洁回答');
    });

    test('extractRequestText reads OpenAI, Responses, Claude, and Gemini request text', () => {
        expect(extractRequestText({ messages: [{ role: 'user', content: 'hello openai' }] })).toContain('hello openai');
        expect(extractRequestText({ input: 'hello responses' })).toContain('hello responses');
        expect(extractRequestText({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hello claude' }] }] })).toContain('hello claude');
        expect(extractRequestText({ contents: [{ parts: [{ text: 'hello gemini' }] }] })).toContain('hello gemini');
    });

    test('extractLatestUserText reads only the newest user message across protocols', () => {
        expect(extractLatestUserText({
            messages: [
                { role: 'user', content: 'old openai' },
                { role: 'assistant', content: 'assistant reply' },
                { role: 'user', content: 'latest openai' }
            ]
        })).toBe('latest openai');

        expect(extractLatestUserText({
            input: [
                { role: 'user', content: [{ type: 'input_text', text: 'old responses' }] },
                { role: 'assistant', content: [{ type: 'output_text', text: 'reply' }] },
                { role: 'user', content: [{ type: 'input_text', text: 'latest responses' }] }
            ]
        })).toBe('latest responses');

        expect(extractLatestUserText({
            contents: [
                { role: 'user', parts: [{ text: 'old gemini' }] },
                { role: 'model', parts: [{ text: 'reply' }] },
                { role: 'user', parts: [{ text: 'latest gemini' }] }
            ]
        })).toBe('latest gemini');
    });

    test('injectMemoryContext adds memory as protocol-appropriate system context', () => {
        const memoryText = 'Long-term memory for this API key:\n- 用户喜欢简洁回答';

        const openaiBody = { messages: [{ role: 'user', content: '介绍一下' }] };
        injectMemoryContext(openaiBody, 'openai', memoryText);
        expect(openaiBody.messages[0].role).toBe('system');
        expect(openaiBody.messages[0].content).toContain('用户喜欢简洁回答');

        const responsesBody = { input: '介绍一下', instructions: 'Be helpful.' };
        injectMemoryContext(responsesBody, 'openaiResponses', memoryText);
        expect(responsesBody.instructions).toContain('Be helpful.');
        expect(responsesBody.instructions).toContain('用户喜欢简洁回答');

        const claudeBody = { messages: [{ role: 'user', content: '介绍一下' }] };
        injectMemoryContext(claudeBody, 'claude', memoryText);
        expect(claudeBody.system).toContain('用户喜欢简洁回答');

        const geminiBody = { contents: [{ parts: [{ text: '介绍一下' }] }] };
        injectMemoryContext(geminiBody, 'gemini', memoryText);
        expect(geminiBody.system_instruction.parts[0].text).toContain('用户喜欢简洁回答');
    });

    test('createMemoryIndexService stores explicit memories and injects recalled memories by API key', async () => {
        const inserted = [];
        const events = [];
        const upserts = [];
        const searchedHashes = [];
        const service = createMemoryIndexService({
            config: {
                enabled: true,
                hashSalt: 'test-salt',
                topK: 3,
                minScore: 0.5,
                maxInjectChars: 500,
                embeddingModel: 'embedding-test',
                embeddingDim: 3
            },
            embedder: {
                embed: async text => text.includes('简洁') ? [0.1, 0.2, 0.3] : [0.4, 0.5, 0.6]
            },
            store: {
                insertMemory: async memory => {
                    inserted.push(memory);
                    return { id: 7, ...memory };
                },
                recordEvent: async event => {
                    events.push(event);
                },
                touchMemories: async ids => {
                    events.push({ type: 'touch', ids });
                }
            },
            vectorIndex: {
                upsertMemory: async memory => {
                    upserts.push(memory);
                },
                search: async ({ apiKeyHash }) => {
                    searchedHashes.push(apiKeyHash);
                    return [{ id: 3, content: '用户喜欢简洁回答', score: 0.88 }];
                }
            }
        });

        const req = {
            headers: {
                authorization: 'Bearer sk-user-secret'
            }
        };
        const requestBody = {
            model: 'demo',
            messages: [{ role: 'user', content: '请记住我喜欢简洁回答。介绍一下这个方案。' }]
        };

        await service.processRequest({
            req,
            requestBody,
            fromProvider: 'openai',
            requestId: 'req-1'
        });

        expect(inserted).toHaveLength(1);
        expect(inserted[0].apiKeyHash).toBe(hashApiKey('sk-user-secret', 'test-salt'));
        expect(inserted[0].content).toContain('喜欢简洁回答');
        expect(upserts).toHaveLength(1);
        expect(searchedHashes).toEqual([hashApiKey('sk-user-secret', 'test-salt')]);
        expect(requestBody.messages[0].role).toBe('system');
        expect(requestBody.messages[0].content).toContain('用户喜欢简洁回答');
        expect(events.some(event => event.eventType === 'memory_created')).toBe(true);
    });
});

describe('memory-index plugin routes', () => {
    function makeResponse() {
        return {
            statusCode: null,
            headers: null,
            body: '',
            writeHead(statusCode, headers) {
                this.statusCode = statusCode;
                this.headers = headers;
            },
            end(body) {
                this.body = body || '';
            }
        };
    }

    test('accepts requests authorized by the admin login token checker', async () => {
        const authCalls = [];
        setAdminTokenChecker(async request => {
            authCalls.push(request);
            return true;
        });
        setMemoryServiceGetter(() => ({
            admin: {
                stats: async () => ({ active: 2 })
            }
        }));
        const req = {
            url: '/api/memory-index/stats',
            headers: {
                host: 'localhost',
                authorization: 'Bearer service-api-key'
            }
        };
        const res = makeResponse();

        await handleMemoryIndexRoutes('GET', '/api/memory-index/stats', req, res);

        expect(authCalls).toEqual([req]);
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual({
            success: true,
            configured: true,
            stats: { active: 2 }
        });

        setMemoryServiceGetter(() => null);
        setAdminTokenChecker(null);
    });

    test('evaluates trigger text through the authenticated admin service without persisting it', async () => {
        const evaluations = [];
        setAdminTokenChecker(async () => true);
        setMemoryServiceGetter(() => ({
            admin: {
                evaluate: async input => {
                    evaluations.push(input);
                    return {
                        accepted: true,
                        candidates: [{
                            accepted: true,
                            content: input.text,
                            category: 'constraint',
                            reason: 'accepted'
                        }]
                    };
                }
            }
        }));

        const req = Readable.from([JSON.stringify({ text: '以后的说明统一使用中文' })]);
        req.url = '/api/memory-index/evaluate';
        req.headers = { host: 'localhost', authorization: 'Bearer admin-token' };
        const res = makeResponse();

        await handleMemoryIndexRoutes('POST', '/api/memory-index/evaluate', req, res);

        expect(evaluations).toEqual([{ text: '以后的说明统一使用中文' }]);
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toMatchObject({
            success: true,
            result: { accepted: true }
        });

        setMemoryServiceGetter(() => null);
        setAdminTokenChecker(null);
    });

    test('rejects empty trigger evaluation text before calling the classifier', async () => {
        const evaluations = [];
        setAdminTokenChecker(async () => true);
        setMemoryServiceGetter(() => ({
            admin: {
                evaluate: async input => {
                    evaluations.push(input);
                    return { accepted: false, candidates: [] };
                }
            }
        }));

        const req = Readable.from([JSON.stringify({ text: '   ' })]);
        req.url = '/api/memory-index/evaluate';
        req.headers = { host: 'localhost', authorization: 'Bearer admin-token' };
        const res = makeResponse();

        await handleMemoryIndexRoutes('POST', '/api/memory-index/evaluate', req, res);

        expect(evaluations).toEqual([]);
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body).error.code).toBe('INVALID_TEXT');

        setMemoryServiceGetter(() => null);
        setAdminTokenChecker(null);
    });

    test('passes decision metadata filters to the memory list service', async () => {
        const listCalls = [];
        setAdminTokenChecker(async () => true);
        setMemoryServiceGetter(() => ({
            admin: {
                listMemories: async filters => {
                    listCalls.push(filters);
                    return [];
                }
            }
        }));
        const req = {
            url: '/api/memory-index/memories?status=active&category=habit&triggerSource=semantic&indexStatus=pending',
            headers: { host: 'localhost', authorization: 'Bearer admin-token' }
        };
        const res = makeResponse();

        await handleMemoryIndexRoutes('GET', '/api/memory-index/memories', req, res);

        expect(listCalls).toEqual([expect.objectContaining({
            status: 'active',
            category: 'habit',
            triggerSource: 'semantic',
            indexStatus: 'pending'
        })]);
        expect(res.statusCode).toBe(200);

        setMemoryServiceGetter(() => null);
        setAdminTokenChecker(null);
    });
});

describe('memory-index MySQL storage', () => {
    test('inlines sanitized LIMIT and OFFSET values for MySQL 8 prepared statement compatibility', () => {
        const query = buildListMemoriesQuery({
            status: 'active',
            q: '简洁',
            limit: '25',
            offset: '10'
        });

        expect(query.sql).toContain('LIMIT 25 OFFSET 10');
        expect(query.sql).not.toContain('LIMIT ? OFFSET ?');
        expect(query.params).toEqual(['active', '%简洁%', '%简洁%']);
    });
});

describe('memory-index security permissions', () => {
    test('allows network access only for the builtin memory-index plugin', () => {
        expect(isPluginNetworkAllowed({
            pluginDirType: 'plugins',
            pluginId: 'memory-index',
            isUserPlugin: false
        })).toBe(true);

        expect(isPluginNetworkAllowed({
            pluginDirType: 'plugins-user',
            pluginId: 'memory-index',
            isUserPlugin: true
        })).toBe(false);

        expect(isPluginNetworkAllowed({
            pluginDirType: 'plugins',
            pluginId: 'api-potluck',
            isUserPlugin: false
        })).toBe(false);
    });
});
