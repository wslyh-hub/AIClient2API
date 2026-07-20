# Memory Index Hybrid Trigger Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace regex-only memory admission with a precise hybrid classifier that combines complete-sentence extraction, durable-memory rules, semantic anchors, deduplication, explicit revision, and fail-open operation.

**Architecture:** A new pure `memory-trigger.js` module prepares and scores candidates, while `embedder.js` owns batched vectors and resilience. `memory-utils.js` orchestrates one request-time embedding batch, recalls before current-turn indexing, and delegates persistence decisions to a focused `memory-persistence.js` helper. MySQL remains authoritative and Redis Stack remains a repairable vector index.

**Tech Stack:** Node.js ES modules, Jest 29, OpenAI-compatible embeddings, `mysql2`, `ioredis`, MySQL 8, Redis Stack/RediSearch, plain HTML/CSS/JavaScript admin UI.

---

## File Map

**Create**

- `src/plugins/memory-index/memory-trigger.js`: sentence preparation, rule evidence, hard rejections, anchor indexing, cosine scoring, revision intent, and stable decision reasons.
- `src/plugins/memory-index/memory-persistence.js`: exact duplicate, semantic duplicate, additive, revision, MySQL, and Redis coordination.
- `tests/memory-trigger.test.js`: pure candidate and classifier behavior.
- `tests/memory-index-embedder.test.js`: batch request, validation, timeout, and circuit breaker.
- `tests/memory-index-persistence.test.js`: duplicate and revision decisions.
- `tests/memory-index-runtime.test.js`: configuration defaults and runtime degradation.

**Modify**

- `src/plugins/memory-index/embedder.js`: add `embedMany()` and resilience state.
- `src/plugins/memory-index/memory-utils.js`: latest-user extraction and hybrid request orchestration.
- `src/plugins/memory-index/storage.js`: `content_hash`, migration, duplicate lookup, superseding, and index status helpers.
- `src/plugins/memory-index/vector-index.js`: explicit related-memory search contract and stable similarity handling.
- `src/plugins/memory-index/index.js`: new configuration, classifier initialization, and evaluate admin service.
- `src/plugins/memory-index/api-routes.js`: authenticated `POST /api/memory-index/evaluate` route and filters.
- `src/plugins/memory-index/memory-index.html`: trigger evaluator and decision metadata display.
- `src/plugins/memory-index/README.md`: configuration, migration, and behavior documentation.
- `tests/memory-index.test.js`: service integration and route coverage.

## Task 1: Preserve the Existing Plugin Baseline

**Files:**

- Existing implementation and tests already present in the working tree.
- Exclude: `deploy-aiclient2api-debian.sh`, `deploy-aiclient2api-docker.sh`, and `dist/`.

- [ ] **Step 1: Create the feature branch**

Run:

```powershell
git switch -c codex/memory-index-hybrid-trigger
```

Expected: Git reports a new branch named `codex/memory-index-hybrid-trigger`.

- [ ] **Step 2: Verify the existing baseline tests**

Run:

```powershell
npx jest tests/memory-index.test.js tests/request-body-cache.test.js --runInBand
```

Expected: 2 suites pass and 9 tests pass.

- [ ] **Step 3: Stage only the baseline plugin files**

Run:

```powershell
git add configs/plugins.json.example package.json package-lock.json
git add src/core/plugin-manager.js src/core/security-hardening.js src/core/plugin-network-permissions.js
git add src/ui-modules/auth.js src/utils/common.js
git add src/plugins/memory-index tests/memory-index.test.js tests/request-body-cache.test.js
git diff --cached --check
git diff --cached --name-only
```

Expected: no whitespace errors; deployment scripts and `dist/` are absent.

- [ ] **Step 4: Commit the tested baseline**

Run:

```powershell
git commit -m "feat(plugin): add memory index baseline"
```

Expected: one commit containing the existing plugin, core hook, request-body cache, security permission, dependencies, and tests.

## Task 2: Extract the Latest User Text and Preserve Complete Sentences

**Files:**

- Create: `src/plugins/memory-index/memory-trigger.js`
- Create: `tests/memory-trigger.test.js`
- Modify: `src/plugins/memory-index/memory-utils.js:67-145`
- Modify: `tests/memory-index.test.js:16-62`

- [ ] **Step 1: Write failing protocol and sentence tests**

Create `tests/memory-trigger.test.js` with:

```js
import {
    normalizeMemorySentence,
    splitCandidateSentences
} from '../src/plugins/memory-index/memory-trigger.js';
import { extractLatestUserText } from '../src/plugins/memory-index/memory-utils.js';

describe('memory trigger candidate preparation', () => {
    test('preserves ambiguous future wording as a complete sentence', () => {
        expect(splitCandidateSentences('以后的说明统一使用中文。')).toEqual([
            '以后的说明统一使用中文'
        ]);
        expect(normalizeMemorySentence('以后的说明统一使用中文')).toBe('以后的说明统一使用中文');
    });

    test('removes only an unambiguous remember command wrapper', () => {
        expect(normalizeMemorySentence('请记住：我长期使用 Debian。')).toBe('我长期使用 Debian');
        expect(normalizeMemorySentence('以后回答统一使用中文。')).toBe('以后回答统一使用中文');
    });

    test('limits eligible complete sentences', () => {
        const text = Array.from({ length: 15 }, (_, index) => `第${index + 1}项长期约定使用中文。`).join('');
        expect(splitCandidateSentences(text, { maxSentences: 12 })).toHaveLength(12);
    });
});

describe('latest user text extraction', () => {
    test('reads only the newest user message for every supported protocol', () => {
        expect(extractLatestUserText({ messages: [
            { role: 'user', content: '旧消息' },
            { role: 'assistant', content: '回复' },
            { role: 'user', content: '最新 OpenAI 消息' }
        ] })).toBe('最新 OpenAI 消息');

        expect(extractLatestUserText({ input: [
            { role: 'user', content: [{ type: 'input_text', text: '旧 Responses 消息' }] },
            { role: 'user', content: [{ type: 'input_text', text: '最新 Responses 消息' }] }
        ] })).toBe('最新 Responses 消息');

        expect(extractLatestUserText({ messages: [
            { role: 'user', content: [{ type: 'text', text: '最新 Claude 消息' }] }
        ] })).toBe('最新 Claude 消息');

        expect(extractLatestUserText({ contents: [
            { role: 'user', parts: [{ text: '旧 Gemini 消息' }] },
            { role: 'user', parts: [{ text: '最新 Gemini 消息' }] }
        ] })).toBe('最新 Gemini 消息');
    });
});
```

- [ ] **Step 2: Run the tests and verify the expected failure**

Run:

```powershell
npx jest tests/memory-trigger.test.js --runInBand
```

Expected: FAIL because `memory-trigger.js` and `extractLatestUserText` do not exist.

- [ ] **Step 3: Implement complete-sentence preparation**

Create `src/plugins/memory-index/memory-trigger.js` with these initial exports:

```js
const COMMAND_WRAPPER = /^(?:请|麻烦)?(?:帮我)?记住\s*[:：]?\s*/u;

function cleanEdges(value) {
    return String(value || '')
        .replace(/\s+/gu, ' ')
        .replace(/^[，,。.!！?？:：;；\s]+/u, '')
        .replace(/[。.!！?？;；\s]+$/u, '')
        .trim();
}

export function normalizeMemorySentence(value) {
    const sentence = cleanEdges(value);
    const withoutWrapper = sentence.replace(COMMAND_WRAPPER, '').trim();
    return withoutWrapper || sentence;
}

export function splitCandidateSentences(text, options = {}) {
    const maxSentences = Math.max(1, Number(options.maxSentences) || 12);
    const maxChars = Math.max(4, Number(options.maxCandidateChars) || 500);
    return String(text || '')
        .split(/(?<=[。！？!?；;])|\r?\n+/u)
        .map(normalizeMemorySentence)
        .filter(sentence => sentence.length >= 4 && sentence.length <= maxChars)
        .slice(0, maxSentences);
}
```

In `memory-utils.js`, export `extractLatestUserText(requestBody)` by walking `messages`, `input`, or `contents` from the end and reusing `textFromContent()` for the selected user item. A string `input` is already the latest user text.

- [ ] **Step 4: Run focused and baseline tests**

Run:

```powershell
npx jest tests/memory-trigger.test.js tests/memory-index.test.js --runInBand
```

Expected: both suites pass.

- [ ] **Step 5: Commit**

```powershell
git add src/plugins/memory-index/memory-trigger.js src/plugins/memory-index/memory-utils.js
git add tests/memory-trigger.test.js tests/memory-index.test.js
git commit -m "feat(memory): preserve complete latest-user candidates"
```

## Task 3: Add Rule Evidence, Hard Rejections, and Revision Intent

**Files:**

- Modify: `src/plugins/memory-index/memory-trigger.js`
- Modify: `tests/memory-trigger.test.js`

- [ ] **Step 1: Write failing rule tests**

Append:

```js
import {
    detectHardRejection,
    evaluateDurabilityEvidence,
    evaluateRuleEvidence,
    hasRevisionIntent
} from '../src/plugins/memory-index/memory-trigger.js';

describe('memory trigger rule evidence', () => {
    test.each([
        ['以后可能会下雨', 'weather_or_status'],
        ['请记住我明天十点开会', 'transient_content'],
        ['这次先用英文回答', 'one_time_request'],
        ['假设我喜欢使用 Go', 'hypothetical'],
        ['小王喜欢简洁回答', 'third_party'],
        ['我喜欢什么编程语言？', 'question_not_statement']
    ])('rejects %s as %s', (text, reason) => {
        expect(detectHardRejection(text)).toBe(reason);
    });

    test('scores strong, durable, weak, and absent regex evidence', () => {
        expect(evaluateRuleEvidence('请记住我长期使用 Debian').score).toBe(1);
        expect(evaluateRuleEvidence('我通常先查看容器日志').score).toBe(0.8);
        expect(evaluateRuleEvidence('以后回答统一使用中文').score).toBe(0.25);
        expect(evaluateRuleEvidence('容器服务运行在 Debian').score).toBe(0);
    });

    test('distinguishes durable repetition from temporary dates', () => {
        expect(evaluateDurabilityEvidence('每次部署前我都会备份配置')).toBe(1);
        expect(evaluateDurabilityEvidence('我使用 Debian 部署服务')).toBe(0.6);
        expect(evaluateDurabilityEvidence('明天部署这个服务')).toBe(0);
    });

    test('requires explicit replacement wording for revision', () => {
        expect(hasRevisionIntent('以后后端改为使用 Go')).toBe(true);
        expect(hasRevisionIntent('另外后端也使用 Go')).toBe(false);
    });
});
```

- [ ] **Step 2: Verify RED**

Run:

```powershell
npx jest tests/memory-trigger.test.js --runInBand
```

Expected: FAIL because the four evidence exports are missing.

- [ ] **Step 3: Implement minimal deterministic evidence**

Add named pattern groups and return stable reason codes. Use this precedence so a weather sentence containing `以后` is classified as weather rather than future intent:

```js
const HARD_REJECTION_PATTERNS = [
    ['weather_or_status', /(?:天气|下雨|下雪|气温|温度|空气质量|当前状态|现在状态)/u],
    ['transient_content', /(?:今天|明天|后天|今晚|本周|下周|\d{1,2}[点时]|\d{4}[-年/]\d{1,2})/u],
    ['one_time_request', /(?:这次|本次|当前这轮|临时|暂时|仅此次)/u],
    ['hypothetical', /(?:假设|假如|例如|举例|虚构)/u],
    ['third_party', /(?:小王|小李|他喜欢|她喜欢|他们偏好)/u],
    ['question_not_statement', /(?:吗|什么|如何|为何|为什么|是否)[？?]$/u]
];

const STRONG_RULE = /(?:请|麻烦)?(?:帮我)?记住/u;
const DURABLE_RULE = /(?:我的偏好是|我通常|我一直|长期|固定使用|项目约定|每次|每天|每周)/u;
const WEAK_RULE = /(?:以后|后续)/u;
const REVISION_RULE = /(?:改为|改成|不再|以后不要|取消之前的|更新为|从现在起)/u;

export function detectHardRejection(text) {
    const source = String(text || '').trim();
    for (const [reason, pattern] of HARD_REJECTION_PATTERNS) {
        if (pattern.test(source)) return reason;
    }
    return null;
}

export function evaluateRuleEvidence(text) {
    if (STRONG_RULE.test(text)) return { score: 1, match: 'remember_explicit' };
    if (DURABLE_RULE.test(text)) return { score: 0.8, match: 'durable_statement' };
    if (WEAK_RULE.test(text)) return { score: 0.25, match: 'future_weak' };
    return { score: 0, match: null };
}

export function evaluateDurabilityEvidence(text) {
    if (detectHardRejection(text)) return 0;
    return DURABLE_RULE.test(text) ? 1 : 0.6;
}

export function hasRevisionIntent(text) {
    return REVISION_RULE.test(String(text || ''));
}
```

Keep patterns as evidence only. Semantic scoring in Task 5 remains the final admission gate.

- [ ] **Step 4: Verify GREEN**

Run:

```powershell
npx jest tests/memory-trigger.test.js --runInBand
```

Expected: all candidate and evidence tests pass.

- [ ] **Step 5: Commit**

```powershell
git add src/plugins/memory-index/memory-trigger.js tests/memory-trigger.test.js
git commit -m "feat(memory): classify durable and temporary rule evidence"
```

## Task 4: Add Batched Embeddings, Validation, and Circuit Breaking

**Files:**

- Modify: `src/plugins/memory-index/embedder.js`
- Create: `tests/memory-index-embedder.test.js`

- [ ] **Step 1: Write failing embedder tests**

Create `tests/memory-index-embedder.test.js`:

```js
import { createOpenAICompatibleEmbedder } from '../src/plugins/memory-index/embedder.js';

function responseWith(vectors) {
    return {
        ok: true,
        json: async () => ({ data: vectors.map((embedding, index) => ({ index, embedding })) })
    };
}

test('embeds multiple inputs in one ordered request', async () => {
    const calls = [];
    const embedder = createOpenAICompatibleEmbedder({
        embeddingBaseUrl: 'https://embedding.example/v1',
        embeddingApiKey: 'secret',
        embeddingModel: 'embedding-test',
        embeddingDim: 3
    }, {
        fetchImpl: async (url, options) => {
            calls.push({ url, body: JSON.parse(options.body) });
            return responseWith([[1, 0, 0], [0, 1, 0]]);
        }
    });

    await expect(embedder.embedMany(['query', 'candidate'])).resolves.toEqual([
        [1, 0, 0],
        [0, 1, 0]
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].body.input).toEqual(['query', 'candidate']);
});

test('opens the circuit after three failures and retries after cooldown', async () => {
    let now = 1000;
    let calls = 0;
    const embedder = createOpenAICompatibleEmbedder({
        embeddingBaseUrl: 'https://embedding.example/v1',
        embeddingApiKey: 'secret',
        embeddingModel: 'embedding-test',
        embeddingDim: 3,
        embeddingFailureThreshold: 3,
        embeddingCooldownMs: 60000
    }, {
        now: () => now,
        fetchImpl: async () => {
            calls += 1;
            throw new Error('offline');
        }
    });

    await expect(embedder.embedMany(['a'])).rejects.toThrow('offline');
    await expect(embedder.embedMany(['b'])).rejects.toThrow('offline');
    await expect(embedder.embedMany(['c'])).rejects.toThrow('offline');
    await expect(embedder.embedMany(['d'])).rejects.toMatchObject({ code: 'EMBEDDING_CIRCUIT_OPEN' });
    expect(calls).toBe(3);

    now += 60001;
    await expect(embedder.embedMany(['e'])).rejects.toThrow('offline');
    expect(calls).toBe(4);
});

test('rejects a response with the wrong embedding dimension', async () => {
    const embedder = createOpenAICompatibleEmbedder({
        embeddingBaseUrl: 'https://embedding.example/v1',
        embeddingApiKey: 'secret',
        embeddingModel: 'embedding-test',
        embeddingDim: 3
    }, {
        fetchImpl: async () => responseWith([[1, 0]])
    });
    await expect(embedder.embed('bad')).rejects.toThrow('dimension');
});

test('aborts an embedding request at the configured timeout', async () => {
    const embedder = createOpenAICompatibleEmbedder({
        embeddingBaseUrl: 'https://embedding.example/v1',
        embeddingApiKey: 'secret',
        embeddingModel: 'embedding-test',
        embeddingDim: 3,
        embeddingTimeoutMs: 10
    }, {
        fetchImpl: async (_url, options) => new Promise((resolve, reject) => {
            options.signal.addEventListener('abort', () => reject(options.signal.reason));
        })
    });
    await expect(embedder.embed('slow')).rejects.toThrow();
});
```

- [ ] **Step 2: Verify RED**

Run:

```powershell
npx jest tests/memory-index-embedder.test.js --runInBand
```

Expected: FAIL because `embedMany`, dependency injection, dimension validation, and circuit state are absent.

- [ ] **Step 3: Implement the embedder contract**

Refactor `createOpenAICompatibleEmbedder(config, dependencies = {})` so:

```js
const fetchImpl = dependencies.fetchImpl || globalThis.fetch;
const now = dependencies.now || Date.now;
const timeoutMs = Number(config.embeddingTimeoutMs) || 8000;
const failureThreshold = Number(config.embeddingFailureThreshold) || 3;
const cooldownMs = Number(config.embeddingCooldownMs) || 60000;
```

`embedMany(inputs)` must:

1. Throw an error with `code = 'EMBEDDING_CIRCUIT_OPEN'` when `now() < openUntil`.
2. Send one `{ model, input: inputs }` request using an `AbortController` timeout.
3. Sort response items by `index`.
4. Require one finite numeric vector per input.
5. Require every vector length to equal `embeddingDim`.
6. Reset consecutive failures after success.
7. Increment failures once per failed request and set `openUntil` at the threshold.
8. Implement `embed(input)` as `(await embedMany([input]))[0]`.

- [ ] **Step 4: Verify GREEN and compatibility**

Run:

```powershell
npx jest tests/memory-index-embedder.test.js tests/memory-index.test.js --runInBand
```

Expected: both suites pass.

- [ ] **Step 5: Commit**

```powershell
git add src/plugins/memory-index/embedder.js tests/memory-index-embedder.test.js
git commit -m "feat(memory): batch and protect embedding requests"
```

## Task 5: Build the Semantic Anchor Classifier

**Files:**

- Modify: `src/plugins/memory-index/memory-trigger.js`
- Modify: `tests/memory-trigger.test.js`

- [ ] **Step 1: Write failing scoring tests**

Append deterministic vector tests:

```js
import {
    createMemoryTriggerClassifier,
    cosineSimilarity
} from '../src/plugins/memory-index/memory-trigger.js';

describe('hybrid semantic scoring', () => {
    const anchorIndex = {
        positive: [
            { category: 'habit', text: '长期工作习惯', vector: [1, 0, 0] },
            { category: 'constraint', text: '长期约束', vector: [0.9, 0.1, 0] }
        ],
        negative: [
            { category: 'temporary_event', text: '短期安排', vector: [0, 1, 0] }
        ],
        available: true
    };

    test('calculates cosine similarity without dimension coercion', () => {
        expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
        expect(() => cosineSimilarity([1, 0], [1, 0, 0])).toThrow('dimension');
    });

    test('accepts durable memory from combined semantic and rule evidence', () => {
        const classifier = createMemoryTriggerClassifier({
            anchorIndex,
            config: {
                triggerSemanticWeight: 0.8,
                triggerRegexWeight: 0.12,
                triggerDurabilityWeight: 0.08,
                triggerSemanticMinScore: 0.7,
                triggerMinMargin: 0.045,
                triggerMinScore: 0.72
            }
        });
        const decision = classifier.classify('我处理故障时通常先查看容器日志', [0.99, 0.01, 0]);
        expect(decision.accepted).toBe(true);
        expect(decision.category).toBe('habit');
        expect(decision.triggerSource).toBe('hybrid');
    });

    test('accepts semantic-only durable memory without a regex match', () => {
        const classifier = createMemoryTriggerClassifier({
            anchorIndex,
            config: {
                triggerSemanticWeight: 0.8,
                triggerRegexWeight: 0.12,
                triggerDurabilityWeight: 0.08,
                triggerSemanticMinScore: 0.7,
                triggerMinMargin: 0.045,
                triggerMinScore: 0.72
            }
        });
        const decision = classifier.classify('处理容器故障时，我先查看后台日志', [0.99, 0.01, 0]);
        expect(decision.accepted).toBe(true);
        expect(decision.triggerSource).toBe('semantic');
        expect(decision.scores.regex).toBe(0);
    });

    test('rejects when the negative anchor wins despite a trigger word', () => {
        const classifier = createMemoryTriggerClassifier({ anchorIndex, config: {} });
        const decision = classifier.classify('以后可能会下雨', [0.05, 0.95, 0]);
        expect(decision.accepted).toBe(false);
        expect(decision.reason).toBe('weather_or_status');
    });

    test('uses strict rule fallback only for explicit durable requests', () => {
        const classifier = createMemoryTriggerClassifier({
            anchorIndex: { positive: [], negative: [], available: false },
            config: {}
        });
        expect(classifier.classify('请记住我长期使用 Debian', [1, 0, 0]).accepted).toBe(true);
        expect(classifier.classify('以后回答统一使用中文', [1, 0, 0]).accepted).toBe(false);
    });
});
```

- [ ] **Step 2: Verify RED**

Run:

```powershell
npx jest tests/memory-trigger.test.js --runInBand
```

Expected: FAIL because cosine scoring and classifier creation are missing.

- [ ] **Step 3: Implement anchor initialization and scoring**

Add built-in anchor maps, flatten them in stable order, and expose:

```js
export async function createSemanticAnchorIndex({ embedder, positiveAnchors, negativeAnchors }) {
    const positive = flattenAnchors(positiveAnchors || DEFAULT_POSITIVE_ANCHORS);
    const negative = flattenAnchors(negativeAnchors || DEFAULT_NEGATIVE_ANCHORS);
    try {
        const vectors = await embedder.embedMany([...positive, ...negative].map(item => item.text));
        return {
            available: true,
            positive: positive.map((item, index) => ({ ...item, vector: vectors[index] })),
            negative: negative.map((item, index) => ({ ...item, vector: vectors[positive.length + index] }))
        };
    } catch (error) {
        return { available: false, positive: [], negative: [], error };
    }
}
```

`classify(content, vector)` must return:

```js
{
    accepted,
    content,
    reason,
    category,
    triggerSource,
    revisionIntent,
    matchedRegex,
    matchedPositiveAnchor,
    matchedNegativeAnchor,
    scores: {
        positive,
        negative,
        margin,
        regex,
        durability,
        final
    }
}
```

The classifier must also expose `prepare(text)`, implemented as complete sentence splitting followed by rule evidence, durability evidence, revision intent, and hard-rejection annotation for each candidate:

```js
prepare(text) {
    return splitCandidateSentences(text, {
        maxSentences: config.triggerMaxSentences,
        maxCandidateChars: config.triggerMaxCandidateChars
    }).map(content => ({
        content,
        hardRejection: detectHardRejection(content),
        ruleEvidence: evaluateRuleEvidence(content),
        durability: evaluateDurabilityEvidence(content),
        revisionIntent: hasRevisionIntent(content)
    }));
}
```

Apply hard rejection first, then require `P >= 0.70`, `P - N >= 0.045`, and `C >= 0.72`. Round reported scores to six decimal places but compare unrounded values.

- [ ] **Step 4: Verify GREEN**

Run:

```powershell
npx jest tests/memory-trigger.test.js --runInBand
```

Expected: all trigger tests pass.

- [ ] **Step 5: Commit**

```powershell
git add src/plugins/memory-index/memory-trigger.js tests/memory-trigger.test.js
git commit -m "feat(memory): score semantic long-term intent"
```

## Task 6: Integrate One-Batch Classification and Recall

**Files:**

- Modify: `src/plugins/memory-index/memory-utils.js:209-295`
- Modify: `tests/memory-index.test.js:64-131`

- [ ] **Step 1: Replace the old service test with failing hybrid-flow tests**

Add tests that construct `createMemoryIndexService()` with a fake classifier and assert:

```js
test('embeds recall and candidates once, recalls before current-turn indexing, and scans only the latest user text', async () => {
    const order = [];
    const embeddedInputs = [];
    const service = createMemoryIndexService({
        config: { enabled: true, hashSalt: 'salt', topK: 5, minScore: 0.72 },
        embedder: {
            embedMany: async inputs => {
                embeddedInputs.push(inputs);
                return inputs.map((_, index) => [1, index, 0]);
            }
        },
        classifier: {
            prepare: text => [{ content: text, hardRejection: null }],
            classify: content => ({
                accepted: true,
                content,
                category: 'habit',
                triggerSource: 'semantic',
                revisionIntent: false,
                scores: { positive: 0.9, negative: 0.2, margin: 0.7, regex: 0, durability: 0.6, final: 0.768 }
            })
        },
        store: {
            insertMemory: async memory => {
                order.push('insert');
                return { id: 10, status: 'active', ...memory };
            },
            recordEvent: async () => {},
            touchMemories: async () => {}
        },
        vectorIndex: {
            search: async () => {
                order.push('recall');
                return [];
            },
            upsertMemory: async () => order.push('upsert')
        }
    });

    await service.processRequest({
        req: { headers: { authorization: 'Bearer sk-test' } },
        requestBody: { messages: [
            { role: 'user', content: '旧的长期内容' },
            { role: 'assistant', content: '回复' },
            { role: 'user', content: '我通常先查看容器日志' }
        ] },
        fromProvider: 'openai',
        requestId: 'req-hybrid'
    });

    expect(embeddedInputs).toEqual([[
        '我通常先查看容器日志',
        '我通常先查看容器日志'
    ]]);
    expect(order.indexOf('recall')).toBeLessThan(order.indexOf('upsert'));
});
```

Add another test where `embedMany()` throws and assert the method resolves with `{ injected: false, created: 0, recalled: 0 }` and does not call MySQL or Redis mutation methods.

- [ ] **Step 2: Verify RED**

Run:

```powershell
npx jest tests/memory-index.test.js --runInBand
```

Expected: FAIL because the service still calls `embed()` per candidate, scans all user messages, and writes before recall.

- [ ] **Step 3: Implement the new orchestration order**

Update `createMemoryIndexService` to accept `classifier`. In `processRequest`:

```js
const requestText = extractLatestUserText(requestBody);
const prepared = classifier.prepare(requestText);
const eligible = prepared.filter(candidate => !candidate.hardRejection);
let vectors;
try {
    vectors = await embedder.embedMany([requestText, ...eligible.map(candidate => candidate.content)]);
} catch (error) {
    logger.warn?.(`[Memory Index] Embedding unavailable for request ${requestId || 'unknown'}: ${error.message}`);
    return { injected: false, created: 0, recalled: 0, degraded: 'embedding_unavailable' };
}

const queryEmbedding = vectors[0];
const decisions = eligible.map((candidate, index) =>
    classifier.classify(candidate.content, vectors[index + 1])
);
```

Search and inject existing memories using `queryEmbedding` before persisting accepted decisions. Reuse `vectors[index + 1]` for each accepted memory. Return accepted, rejected, created, recalled, injected, and degraded counts without including raw API keys.

Wrap Redis recall independently: on search failure, log the request ID and stage, use an empty recalled-memory list, and continue classifying and persisting accepted candidates. Wrap each candidate persistence independently so a MySQL failure skips only that candidate and never escapes `processRequest()`.

- [ ] **Step 4: Verify GREEN and all protocol injection tests**

Run:

```powershell
npx jest tests/memory-index.test.js tests/memory-trigger.test.js tests/request-body-cache.test.js --runInBand
```

Expected: all suites pass.

- [ ] **Step 5: Commit**

```powershell
git add src/plugins/memory-index/memory-utils.js tests/memory-index.test.js
git commit -m "feat(memory): batch classification before persistence"
```

## Task 7: Migrate MySQL and Add Exact Deduplication

**Files:**

- Modify: `src/plugins/memory-index/storage.js`
- Create: `tests/memory-index-storage.test.js`

- [ ] **Step 1: Write failing fingerprint and migration tests**

Create `tests/memory-index-storage.test.js`:

```js
import {
    createContentHash,
    migrateContentHashes
} from '../src/plugins/memory-index/storage.js';

test('creates the same fingerprint across punctuation whitespace and Latin case', () => {
    expect(createContentHash('我长期使用 Debian。')).toBe(createContentHash('  我长期使用   debian '));
});

test('backfills missing hashes with an id cursor', async () => {
    const selectedCursors = [];
    const updates = [];
    const pool = {
        execute: async (sql, params) => {
            if (sql.includes('content_hash IS NULL')) {
                const lastId = params[0];
                selectedCursors.push(lastId);
                return [lastId === 0 ? [
                    { id: 1, content: '我长期使用 Debian。' },
                    { id: 2, content: '我通常使用 Docker。' }
                ] : []];
            }
            if (sql.startsWith('UPDATE memory_entries SET content_hash')) {
                updates.push(params);
                return [{ affectedRows: 1 }];
            }
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    };

    await migrateContentHashes(pool, { batchSize: 2 });
    expect(selectedCursors).toEqual([0, 2]);
    expect(updates).toHaveLength(2);
    expect(updates[0][0]).toBe(createContentHash('我长期使用 Debian。'));
});
```

Add a store-contract test for `findActiveByContentHash(apiKeyHash, contentHash)` returning a normalized memory.

- [ ] **Step 2: Verify RED**

Run:

```powershell
npx jest tests/memory-index-storage.test.js --runInBand
```

Expected: FAIL because fingerprint and migration exports are missing.

- [ ] **Step 3: Implement idempotent migration and lookup**

Add `contentHash` to `normalizeMemory()`. Implement `createContentHash()` using SHA-256 over text normalized by whitespace collapse, terminal punctuation removal, trim, and Latin lowercase.

During `init()`:

1. Query `information_schema.columns` for `memory_entries.content_hash` in `DATABASE()`.
2. Run `ALTER TABLE memory_entries ADD COLUMN content_hash CHAR(64) NULL` only when absent.
3. Backfill rows where `content_hash IS NULL AND id > ?` in ID order, using the last processed ID as the cursor and an inlined, bounded `MEMORY_INDEX_MIGRATION_BATCH_SIZE`.
4. Query `information_schema.statistics` for `idx_memory_api_content_hash`.
5. Run this exact non-unique index statement only when absent:

```sql
CREATE INDEX idx_memory_api_content_hash
ON memory_entries (api_key_hash, content_hash, status)
```

Add these store methods:

```js
findActiveByContentHash(apiKeyHash, contentHash)
setMemoryStatus(id, status, metadata)
markIndexPending(id, metadata)
```

Include `content_hash` in `insertMemory()`.

- [ ] **Step 4: Verify GREEN**

Run:

```powershell
npx jest tests/memory-index-storage.test.js tests/memory-index.test.js --runInBand
```

Expected: both suites pass.

- [ ] **Step 5: Commit**

```powershell
git add src/plugins/memory-index/storage.js tests/memory-index-storage.test.js
git commit -m "feat(memory): migrate and fingerprint stored memories"
```

## Task 8: Implement Duplicate, Additive, and Revision Persistence

**Files:**

- Create: `src/plugins/memory-index/memory-persistence.js`
- Create: `tests/memory-index-persistence.test.js`
- Modify: `src/plugins/memory-index/memory-utils.js`
- Modify: `src/plugins/memory-index/vector-index.js`

- [ ] **Step 1: Write failing persistence-decision tests**

Create `tests/memory-index-persistence.test.js` with fake store and vector index cases for:

```js
import { persistMemoryDecision } from '../src/plugins/memory-index/memory-persistence.js';

test('skips an exact active duplicate', async () => {
    const events = [];
    const store = {
        findActiveByContentHash: async () => ({ id: 7, content: '我长期使用 Debian' }),
        touchMemories: async () => {},
        recordEvent: async event => events.push(event)
    };
    const result = await persistMemoryDecision({
        apiKeyHash: 'hash',
        decision: { accepted: true, content: '我长期使用 Debian', revisionIntent: false, scores: {} },
        embedding: [1, 0, 0],
        requestId: 'req-1',
        config: { dedupExactEnabled: true, dedupSemanticScore: 0.96 },
        store,
        vectorIndex: { search: async () => [], upsertMemory: async () => {} }
    });
    expect(result).toEqual({ outcome: 'duplicate', memoryId: 7 });
    expect(events[0].eventType).toBe('memory_duplicate_skipped');
});

test('supersedes a related memory only for explicit revision intent', async () => {
    const statuses = [];
    const removed = [];
    const store = {
        findActiveByContentHash: async () => null,
        insertMemory: async memory => ({ id: 22, status: 'active', ...memory }),
        setMemoryStatus: async (id, status) => statuses.push({ id, status }),
        recordEvent: async () => {}
    };
    const vectorIndex = {
        search: async () => [{ id: 18, content: '后端长期使用 Python', score: 0.89 }],
        upsertMemory: async () => {},
        removeMemory: async id => removed.push(id)
    };
    const result = await persistMemoryDecision({
        apiKeyHash: 'hash',
        decision: { accepted: true, content: '以后后端改为使用 Go', revisionIntent: true, scores: {} },
        embedding: [1, 0, 0],
        requestId: 'req-2',
        config: { dedupExactEnabled: true, dedupSemanticScore: 0.96, revisionEnabled: true, revisionMatchScore: 0.86 },
        store,
        vectorIndex
    });
    expect(result.outcome).toBe('superseded');
    expect(statuses).toEqual([{ id: 18, status: 'superseded' }]);
    expect(removed).toEqual([18]);
});
```

Add separate tests proving similarity `0.96` skips a near duplicate, similarity `0.95` inserts an additive memory, and a non-revision candidate never changes old status.

- [ ] **Step 2: Verify RED**

Run:

```powershell
npx jest tests/memory-index-persistence.test.js --runInBand
```

Expected: FAIL because `memory-persistence.js` does not exist.

- [ ] **Step 3: Implement persistence outcomes**

`persistMemoryDecision()` must return one of:

```js
{ outcome: 'created', memoryId }
{ outcome: 'duplicate', memoryId }
{ outcome: 'superseded', memoryId, supersededMemoryId }
{ outcome: 'index_pending', memoryId }
```

Processing order:

1. Compute `contentHash` and check the exact active duplicate.
2. Search related memories with `topK: 3` and `minScore` equal to the smaller enabled threshold.
3. Skip when the best score is at least `dedupSemanticScore` and there is no revision intent.
4. Insert MySQL with complete decision metadata.
5. Upsert Redis; on failure call `markIndexPending()` and record `memory_index_pending`.
6. For explicit revision with score at least `revisionMatchScore`, set the old row to `superseded`, remove it from Redis, and link both IDs in metadata.

Allow MySQL errors to reach the caller so `processRequest()` can log and skip that candidate. Do not attempt Redis insertion when MySQL insertion fails.

Update `memory-utils.js` to call this helper for every accepted decision. Add a `searchRelated()` alias in `vector-index.js` that delegates to `search()` with the same API-key filter.

- [ ] **Step 4: Verify GREEN**

Run:

```powershell
npx jest tests/memory-index-persistence.test.js tests/memory-index.test.js --runInBand
```

Expected: all persistence and service tests pass.

- [ ] **Step 5: Commit**

```powershell
git add src/plugins/memory-index/memory-persistence.js src/plugins/memory-index/memory-utils.js
git add src/plugins/memory-index/vector-index.js tests/memory-index-persistence.test.js tests/memory-index.test.js
git commit -m "feat(memory): deduplicate and revise long-term memories"
```

## Task 9: Wire Configuration, Anchor Startup, and Admin Evaluation

**Files:**

- Modify: `src/plugins/memory-index/index.js:16-181`
- Modify: `src/plugins/memory-index/api-routes.js:54-137`
- Create: `tests/memory-index-runtime.test.js`
- Modify: `tests/memory-index.test.js:133-182`

- [ ] **Step 1: Write failing configuration and route tests**

Create runtime tests asserting exact defaults:

```js
import { resolveConfig } from '../src/plugins/memory-index/index.js';

test('resolves independent trigger recall dedup and resilience defaults', () => {
    const config = resolveConfig({ MEMORY_INDEX_ENABLED: true }, {});
    expect(config).toMatchObject({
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

test('falls back to built-in anchors when custom JSON is invalid', () => {
    const warnings = [];
    const config = resolveConfig({
        MEMORY_INDEX_TRIGGER_POSITIVE_ANCHORS_JSON: '{invalid'
    }, {}, { warn: message => warnings.push(message) });
    expect(config.positiveAnchors).toBeUndefined();
    expect(warnings).toHaveLength(1);
});
```

In the existing route suite, add an authenticated `POST /api/memory-index/evaluate` test and assert the admin service receives `{ text: '以后的说明统一使用中文' }` and the response contains the decision without creating memory.

- [ ] **Step 2: Verify RED**

Run:

```powershell
npx jest tests/memory-index-runtime.test.js tests/memory-index.test.js --runInBand
```

Expected: FAIL because the config fields, classifier startup, and evaluate route are absent.

- [ ] **Step 3: Implement bounded configuration and runtime initialization**

Extend `resolveConfig(config, env, configLogger = logger)` with all accepted settings. Parse custom anchor JSON only as an object whose values are arrays of non-empty strings. Clamp weights and scores to `[0, 1]`, sentence limits to `[1, 50]`, candidate characters to `[50, 4000]`, timeout to `[1000, 60000]`, and migration batch size to `[10, 5000]`.

Use this exact environment-to-runtime mapping:

| Environment/config key | Runtime property | Default |
|---|---|---:|
| `MEMORY_INDEX_ENABLED` | `enabled` | `false` |
| `MEMORY_INDEX_MYSQL_URL` | `mysqlUrl` | required |
| `MEMORY_INDEX_REDIS_URL` | `redisUrl` | required |
| `MEMORY_INDEX_EMBEDDING_BASE_URL` | `embeddingBaseUrl` | required |
| `MEMORY_INDEX_EMBEDDING_API_KEY` | `embeddingApiKey` | required |
| `MEMORY_INDEX_EMBEDDING_MODEL` | `embeddingModel` | `text-embedding-3-small` |
| `MEMORY_INDEX_EMBEDDING_DIM` | `embeddingDim` | `1536` |
| `MEMORY_INDEX_TOP_K` | `topK` | `5` |
| `MEMORY_INDEX_MIN_SCORE` | `minScore` | `0.72` |
| `MEMORY_INDEX_MAX_INJECT_CHARS` | `maxInjectChars` | `1200` |
| `MEMORY_INDEX_HASH_SALT` | `hashSalt` | required |
| `MEMORY_INDEX_TRIGGER_MODE` | `triggerMode` | `hybrid` |
| `MEMORY_INDEX_TRIGGER_MIN_SCORE` | `triggerMinScore` | `0.72` |
| `MEMORY_INDEX_TRIGGER_SEMANTIC_MIN_SCORE` | `triggerSemanticMinScore` | `0.70` |
| `MEMORY_INDEX_TRIGGER_MIN_MARGIN` | `triggerMinMargin` | `0.045` |
| `MEMORY_INDEX_TRIGGER_SEMANTIC_WEIGHT` | `triggerSemanticWeight` | `0.80` |
| `MEMORY_INDEX_TRIGGER_REGEX_WEIGHT` | `triggerRegexWeight` | `0.12` |
| `MEMORY_INDEX_TRIGGER_DURABILITY_WEIGHT` | `triggerDurabilityWeight` | `0.08` |
| `MEMORY_INDEX_TRIGGER_MAX_SENTENCES` | `triggerMaxSentences` | `12` |
| `MEMORY_INDEX_TRIGGER_MAX_CANDIDATE_CHARS` | `triggerMaxCandidateChars` | `500` |
| `MEMORY_INDEX_TRIGGER_STORE_DECISION_METADATA` | `triggerStoreDecisionMetadata` | `true` |
| `MEMORY_INDEX_TRIGGER_POSITIVE_ANCHORS_JSON` | `positiveAnchors` | built-in anchors |
| `MEMORY_INDEX_TRIGGER_NEGATIVE_ANCHORS_JSON` | `negativeAnchors` | built-in anchors |
| `MEMORY_INDEX_DEDUP_EXACT_ENABLED` | `dedupExactEnabled` | `true` |
| `MEMORY_INDEX_DEDUP_SEMANTIC_SCORE` | `dedupSemanticScore` | `0.96` |
| `MEMORY_INDEX_REVISION_ENABLED` | `revisionEnabled` | `true` |
| `MEMORY_INDEX_REVISION_MATCH_SCORE` | `revisionMatchScore` | `0.86` |
| `MEMORY_INDEX_EMBEDDING_TIMEOUT_MS` | `embeddingTimeoutMs` | `8000` |
| `MEMORY_INDEX_EMBEDDING_FAILURE_THRESHOLD` | `embeddingFailureThreshold` | `3` |
| `MEMORY_INDEX_EMBEDDING_COOLDOWN_MS` | `embeddingCooldownMs` | `60000` |
| `MEMORY_INDEX_MIGRATION_BATCH_SIZE` | `migrationBatchSize` | `500` |

Accept only `hybrid` for `triggerMode` in this version; warn and fall back to `hybrid` for any other value.

In `buildRuntime()`:

```js
const embedder = createOpenAICompatibleEmbedder(config);
const anchorIndex = await createSemanticAnchorIndex({
    embedder,
    positiveAnchors: config.positiveAnchors,
    negativeAnchors: config.negativeAnchors
});
const classifier = createMemoryTriggerClassifier({ anchorIndex, config });
```

When `anchorIndex.available` is false, log one initialization warning and expose runtime degradation state `strict-rule-fallback`; do not fail the whole plugin.

Expose `prepare(text)` and `classify(content, vector)` on the classifier. Then expose:

```js
admin.evaluate = async ({ text }) => {
    const prepared = classifier.prepare(text);
    if (prepared.length === 0) return { accepted: false, reason: 'candidate_too_short', candidates: [] };
    const eligible = prepared.filter(candidate => !candidate.hardRejection);
    const vectors = eligible.length
        ? await embedder.embedMany(eligible.map(candidate => candidate.content))
        : [];
    let vectorIndex = 0;
    const candidates = prepared.map(candidate => {
        if (candidate.hardRejection) return classifier.classify(candidate.content, null);
        const decision = classifier.classify(candidate.content, vectors[vectorIndex]);
        vectorIndex += 1;
        return decision;
    });
    return { accepted: candidates.some(candidate => candidate.accepted), candidates };
};
```

Add the authenticated route before the generic memory-ID route. Validate that `text` is a non-empty string no longer than 8000 characters; otherwise return HTTP 400.

- [ ] **Step 4: Verify GREEN**

Run:

```powershell
npx jest tests/memory-index-runtime.test.js tests/memory-index.test.js --runInBand
```

Expected: both suites pass.

- [ ] **Step 5: Commit**

```powershell
git add src/plugins/memory-index/index.js src/plugins/memory-index/api-routes.js
git add tests/memory-index-runtime.test.js tests/memory-index.test.js
git commit -m "feat(memory): configure and evaluate hybrid triggers"
```

## Task 10: Expose Decision Data in the Management Page

**Files:**

- Modify: `src/plugins/memory-index/memory-index.html:120-337`
- Modify: `src/plugins/memory-index/api-routes.js`
- Modify: `src/plugins/memory-index/storage.js`
- Modify: `tests/memory-index.test.js`

- [ ] **Step 1: Write failing API filter tests**

Add a route test that calls:

```text
/api/memory-index/memories?status=active&category=habit&triggerSource=semantic&indexStatus=pending
```

Assert `listMemories()` receives all four filters. Add `buildListMemoriesQuery()` assertions that JSON metadata filters use `JSON_UNQUOTE(JSON_EXTRACT(metadata_json, '$.semanticCategory'))`, `$.triggerSource`, and `$.indexStatus` with bound parameters.

- [ ] **Step 2: Verify RED**

Run:

```powershell
npx jest tests/memory-index.test.js --runInBand
```

Expected: FAIL because route and SQL helpers ignore decision filters.

- [ ] **Step 3: Implement management filters and evaluator UI**

Extend `buildListMemoriesQuery` and the route with `category`, `triggerSource`, and `indexStatus` filters.

In `memory-index.html`:

- Add `superseded` to status options and statistics.
- Add category, trigger source, and index status selects.
- Add columns for category, source, confidence, margin, and index status.
- Read decision values from `memory.metadata` and escape every rendered string.
- Add a full-width evaluator section with a textarea, evaluate button, and result `<pre>`.
- Call `POST /api/memory-index/evaluate` with `{ text }` and render `accepted`, `reason`, category, scores, and matched anchors.
- Do not add a save action to the evaluator.

Use this result formatter:

```js
function formatDecision(candidate = {}) {
  return JSON.stringify({
    accepted: Boolean(candidate.accepted),
    reason: candidate.reason || '',
    normalizedContent: candidate.content || '',
    category: candidate.category || '',
    triggerSource: candidate.triggerSource || '',
    scores: candidate.scores || {},
    matchedPositiveAnchor: candidate.matchedPositiveAnchor || '',
    matchedNegativeAnchor: candidate.matchedNegativeAnchor || ''
  }, null, 2);
}
```

- [ ] **Step 4: Verify API tests and inspect the page**

Run:

```powershell
npx jest tests/memory-index.test.js --runInBand
node --check src/plugins/memory-index/api-routes.js
node --check src/plugins/memory-index/storage.js
```

Expected: tests and syntax checks pass.

Start the application and use the logged-in management page to evaluate all accepted and rejected examples from the design. Verify the table remains usable at desktop and narrow mobile widths.

- [ ] **Step 5: Commit**

```powershell
git add src/plugins/memory-index/memory-index.html src/plugins/memory-index/api-routes.js
git add src/plugins/memory-index/storage.js tests/memory-index.test.js
git commit -m "feat(memory): expose trigger decisions in admin UI"
```

## Task 11: Document Configuration and Run Final Verification

**Files:**

- Modify: `src/plugins/memory-index/README.md`
- Modify: `configs/plugins.json.example` only if its existing memory-index description needs correction.
- Test: all memory-index and request-body tests.

- [ ] **Step 1: Update operator documentation**

Document:

- Trigger settings and their defaults.
- Distinction between trigger score and `MEMORY_INDEX_MIN_SCORE` recall score.
- Default anchor categories and custom-anchor JSON format.
- Exact and semantic deduplication.
- Explicit revision and `superseded` status.
- `content_hash` automatic migration.
- Strict-rule fallback, embedding timeout, and circuit breaker.
- `POST /api/memory-index/evaluate` behavior.
- SiliconFlow example using base URL `https://api.siliconflow.cn/v1`, model `BAAI/bge-m3`, and dimension `1024`.
- Optional real-service tests enabled only by `MEMORY_INDEX_INTEGRATION_TEST=true`.

- [ ] **Step 2: Run all focused tests**

Run:

```powershell
npx jest tests/memory-trigger.test.js tests/memory-index-embedder.test.js tests/memory-index-persistence.test.js tests/memory-index-runtime.test.js tests/memory-index-storage.test.js tests/memory-index.test.js tests/request-body-cache.test.js --runInBand
```

Expected: all suites pass with no unhandled promise rejection, Redis error event, or open timer warning.

- [ ] **Step 3: Run syntax and diff checks**

Run:

```powershell
node --check src/plugins/memory-index/memory-trigger.js
node --check src/plugins/memory-index/memory-persistence.js
node --check src/plugins/memory-index/embedder.js
node --check src/plugins/memory-index/memory-utils.js
node --check src/plugins/memory-index/storage.js
node --check src/plugins/memory-index/vector-index.js
node --check src/plugins/memory-index/index.js
node --check src/plugins/memory-index/api-routes.js
git diff --check
```

Expected: every command exits successfully and `git diff --check` prints nothing.

- [ ] **Step 4: Run the complete Jest suite**

Run:

```powershell
npm test -- --runInBand
```

Expected: all repository suites pass. If a pre-existing unrelated suite fails, record its exact suite and error separately; do not weaken memory-index assertions.

- [ ] **Step 5: Perform Docker integration verification**

With MySQL 8, Redis Stack, and embedding configuration available, verify:

```text
以后的说明统一使用中文                 -> accepted, complete sentence
我处理故障时通常先查看容器日志         -> accepted without explicit trigger
以后可能会下雨                         -> rejected
请记住我明天十点开会                   -> rejected
以后后端改为使用 Go                    -> supersedes a sufficiently similar old memory
```

Confirm in MySQL that the API key is hashed, `content_hash` is populated, decision metadata is present, and temporary examples have no row. Confirm Redis contains only active indexed memories.

- [ ] **Step 6: Commit documentation and final corrections**

```powershell
git add src/plugins/memory-index/README.md configs/plugins.json.example
git add src/plugins/memory-index/memory-trigger.js src/plugins/memory-index/memory-persistence.js
git add src/plugins/memory-index/embedder.js src/plugins/memory-index/memory-utils.js
git add src/plugins/memory-index/storage.js src/plugins/memory-index/vector-index.js
git add src/plugins/memory-index/index.js src/plugins/memory-index/api-routes.js
git add src/plugins/memory-index/memory-index.html
git add tests/memory-trigger.test.js tests/memory-index-embedder.test.js
git add tests/memory-index-persistence.test.js tests/memory-index-runtime.test.js
git add tests/memory-index-storage.test.js tests/memory-index.test.js tests/request-body-cache.test.js
git commit -m "docs(memory): document hybrid trigger operation"
```

- [ ] **Step 7: Review the branch for PR scope**

Run:

```powershell
git status --short
git log --oneline origin/main..HEAD
git diff --stat origin/main...HEAD
```

Expected: only the memory-index plugin, required core extension, dependencies, tests, and design/plan docs are in branch commits. Deployment scripts and `dist/` remain untracked and outside the PR.
