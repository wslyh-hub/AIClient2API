import {
    cosineSimilarity,
    createMemoryTriggerClassifier,
    createSemanticAnchorIndex,
    detectHardRejection,
    evaluateDurabilityEvidence,
    evaluateRuleEvidence,
    hasRevisionIntent,
    normalizeMemorySentence,
    splitCandidateSentences
} from '../src/plugins/memory-index/memory-trigger.js';

describe('memory trigger candidate preparation', () => {
    test('preserves ambiguous future wording as a complete sentence', () => {
        expect(splitCandidateSentences('以后的说明统一使用中文。')).toEqual([
            '以后的说明统一使用中文'
        ]);
        expect(normalizeMemorySentence('以后的说明统一使用中文')).toBe('以后的说明统一使用中文');
    });

    test('removes only an unambiguous remember command wrapper', () => {
        expect(normalizeMemorySentence('请记住：我长期使用 Debian。')).toBe('我长期使用 Debian');
        expect(normalizeMemorySentence('帮我记住 我喜欢简洁回答！')).toBe('我喜欢简洁回答');
        expect(normalizeMemorySentence('以后回答统一使用中文。')).toBe('以后回答统一使用中文');
    });

    test('splits complete sentences and applies the default length range', () => {
        const overLimit = '长'.repeat(501);
        expect(splitCandidateSentences(`短。长期使用中文。${overLimit}。项目固定使用 MySQL。`)).toEqual([
            '长期使用中文',
            '项目固定使用 MySQL'
        ]);
    });

    test('limits eligible complete sentences to twelve by default', () => {
        const text = Array.from({ length: 15 }, (_, index) => `第${index + 1}项长期约定使用中文。`).join('');
        expect(splitCandidateSentences(text)).toHaveLength(12);
    });

    test('supports configured sentence and candidate length limits', () => {
        expect(splitCandidateSentences('四字内容。五字内容啊。第六字内容啊。', {
            minCandidateChars: 5,
            maxCandidateChars: 5,
            maxSentences: 1
        })).toEqual(['五字内容啊']);
    });

    test('preserves terminal question marks until hard rejection runs', () => {
        const classifier = createMemoryTriggerClassifier({
            anchorIndex: { available: false }
        });

        expect(classifier.prepare('我喜欢什么编程语言？')).toEqual([
            expect.objectContaining({
                sourceText: '我喜欢什么编程语言？',
                content: '我喜欢什么编程语言',
                hardRejection: 'question_not_statement'
            })
        ]);
    });
});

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

    test('gives weather precedence over weak future wording', () => {
        expect(detectHardRejection('以后可能会下雨')).toBe('weather_or_status');
    });

    test('does not reject recurring durable expressions as temporary', () => {
        expect(detectHardRejection('我每天都会检查服务状态')).toBeNull();
        expect(detectHardRejection('我每周固定备份数据库')).toBeNull();
    });

    test('scores strong, durable, weak, and absent regex evidence', () => {
        expect(evaluateRuleEvidence('请记住我长期使用 Debian')).toMatchObject({
            score: 1,
            strength: 'strong'
        });
        expect(evaluateRuleEvidence('我通常先查看容器日志')).toMatchObject({
            score: 0.8,
            strength: 'durable'
        });
        expect(evaluateRuleEvidence('以后回答统一使用中文')).toMatchObject({
            score: 0.25,
            strength: 'weak'
        });
        expect(evaluateRuleEvidence('容器服务运行在 Debian')).toEqual({
            score: 0,
            match: null,
            strength: null
        });
    });

    test('distinguishes durable repetition from temporary dates', () => {
        expect(evaluateDurabilityEvidence('每次部署前我都会备份配置')).toBe(1);
        expect(evaluateDurabilityEvidence('我使用 Debian 部署服务')).toBe(0.6);
        expect(evaluateDurabilityEvidence('明天部署这个服务')).toBe(0);
    });

    test('requires explicit replacement wording for revision', () => {
        expect(hasRevisionIntent('以后后端改为使用 Go')).toBe(true);
        expect(hasRevisionIntent('从现在起统一使用 PostgreSQL')).toBe(true);
        expect(hasRevisionIntent('另外后端也使用 Go')).toBe(false);
        expect(hasRevisionIntent('同时保留 MySQL')).toBe(false);
    });
});

describe('semantic anchor initialization', () => {
    test('embeds all configured anchors in one stable batch', async () => {
        const calls = [];
        const embedder = {
            embedMany: async texts => {
                calls.push(texts);
                return texts.map((_, index) => [index + 1, 1]);
            }
        };
        const anchorIndex = await createSemanticAnchorIndex({
            embedder,
            positiveAnchors: {
                preference: ['长期偏好简洁回答'],
                habit: ['长期工作习惯']
            },
            negativeAnchors: {
                temporary_event: ['短期安排'],
                question: ['询问问题']
            }
        });

        expect(calls).toEqual([[
            '长期偏好简洁回答',
            '长期工作习惯',
            '短期安排',
            '询问问题'
        ]]);
        expect(anchorIndex).toEqual({
            available: true,
            positive: [
                { category: 'preference', text: '长期偏好简洁回答', vector: [1, 1] },
                { category: 'habit', text: '长期工作习惯', vector: [2, 1] }
            ],
            negative: [
                { category: 'temporary_event', text: '短期安排', vector: [3, 1] },
                { category: 'question', text: '询问问题', vector: [4, 1] }
            ]
        });
    });

    test('returns an unavailable index when anchor embedding fails', async () => {
        const error = new Error('embedding unavailable');
        const anchorIndex = await createSemanticAnchorIndex({
            embedder: { embedMany: async () => { throw error; } }
        });

        expect(anchorIndex).toEqual({
            available: false,
            positive: [],
            negative: [],
            error
        });
    });
});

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

    const config = {
        triggerSemanticWeight: 0.8,
        triggerRegexWeight: 0.12,
        triggerDurabilityWeight: 0.08,
        triggerSemanticMinScore: 0.7,
        triggerMinMargin: 0.045,
        triggerMinScore: 0.72
    };

    test('calculates cosine similarity with strict dimension validation', () => {
        expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
        expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);
        expect(() => cosineSimilarity([1, 0], [1, 0, 0])).toThrow(/dimension/i);
        expect(() => cosineSimilarity([1, Number.NaN], [1, 0])).toThrow(/finite/i);
    });

    test('prepare keeps strong evidence after removing the command wrapper', () => {
        const classifier = createMemoryTriggerClassifier({ anchorIndex, config });
        expect(classifier.prepare('请记住：我长期使用 Debian。')).toEqual([{
            content: '我长期使用 Debian',
            sourceText: '请记住：我长期使用 Debian',
            hardRejection: null,
            ruleEvidence: {
                score: 1,
                match: '请记住',
                strength: 'strong'
            },
            durability: 1,
            revisionIntent: false
        }]);
    });

    test('accepts durable memory from combined semantic and rule evidence', () => {
        const classifier = createMemoryTriggerClassifier({ anchorIndex, config });
        const decision = classifier.classify('我处理故障时通常先查看容器日志', [0.99, 0.01, 0]);

        expect(decision).toMatchObject({
            accepted: true,
            reason: 'accepted',
            category: 'habit',
            triggerSource: 'hybrid',
            matchedRegex: '通常',
            matchedPositiveAnchor: '长期工作习惯',
            matchedNegativeAnchor: '短期安排',
            revisionIntent: false
        });
        expect(decision.scores.final).toBeCloseTo(0.976, 3);
    });

    test('accepts semantic-only durable memory without a regex match', () => {
        const classifier = createMemoryTriggerClassifier({ anchorIndex, config });
        const decision = classifier.classify('处理容器故障时，我先查看后台日志', [0.99, 0.01, 0]);

        expect(decision.accepted).toBe(true);
        expect(decision.triggerSource).toBe('semantic');
        expect(decision.scores.regex).toBe(0);
    });

    test('hard rejection wins before semantic or regex scoring', () => {
        const classifier = createMemoryTriggerClassifier({ anchorIndex, config });
        const decision = classifier.classify('请记住我明天十点开会', [1, 0, 0]);

        expect(decision.accepted).toBe(false);
        expect(decision.reason).toBe('transient_content');
    });

    test('hard rejection also takes precedence over candidate length rejection', () => {
        const classifier = createMemoryTriggerClassifier({ anchorIndex, config });
        expect(classifier.classify('下雨', [1, 0, 0]).reason).toBe('weather_or_status');
    });

    test('returns stable semantic threshold rejection reasons', () => {
        const positiveClassifier = createMemoryTriggerClassifier({
            anchorIndex: {
                available: true,
                positive: [{ category: 'habit', text: '长期习惯', vector: [1, 0, 0] }],
                negative: [{ category: 'temporary_event', text: '短期事项', vector: [0, 1, 0] }]
            },
            config
        });

        expect(positiveClassifier.classify('容器运行在 Debian', [0.69, 0, Math.sqrt(1 - 0.69 ** 2)]).reason)
            .toBe('positive_score_too_low');
        expect(positiveClassifier.classify('容器运行在 Debian', [0.71, 0.70, 0]).reason)
            .toBe('semantic_margin_too_small');

        const negativeWins = createMemoryTriggerClassifier({
            anchorIndex: {
                available: true,
                positive: [{ category: 'habit', text: '长期习惯', vector: [1, 0] }],
                negative: [{ category: 'temporary_event', text: '短期事项', vector: [0, 1] }]
            },
            config
        });
        expect(negativeWins.classify('容器运行在 Debian', [0.6, 0.8]).reason).toBe('negative_anchor_won');

        const finalScoreClassifier = createMemoryTriggerClassifier({
            anchorIndex: {
                available: true,
                positive: [{ category: 'habit', text: '长期习惯', vector: [1, 0] }],
                negative: [{ category: 'temporary_event', text: '短期事项', vector: [0, -1] }]
            },
            config: { ...config, triggerMinScore: 0.9 }
        });
        expect(finalScoreClassifier.classify('容器运行在 Debian', [0.9, Math.sqrt(0.19)]).reason)
            .toBe('final_score_too_low');
    });

    test('accepts exact semantic and final score boundaries', () => {
        const thresholdClassifier = createMemoryTriggerClassifier({
            anchorIndex: {
                available: true,
                positive: [{ category: 'habit', text: '长期习惯', vector: [1, 0, 0] }],
                negative: [{ category: 'temporary_event', text: '短期事项', vector: [0, 1, 0] }]
            },
            config
        });
        const semanticBoundary = thresholdClassifier.classify(
            '我通常长期维护服务',
            [0.7, 0, Math.sqrt(1 - 0.7 ** 2)]
        );
        expect(semanticBoundary.accepted).toBe(true);
        expect(semanticBoundary.scores.positive).toBe(0.7);

        const finalBoundary = thresholdClassifier.classify(
            '服务部署运行于 Debian',
            [0.84, 0, Math.sqrt(1 - 0.84 ** 2)]
        );
        expect(finalBoundary.accepted).toBe(true);
        expect(finalBoundary.scores.final).toBe(0.72);
    });

    test('uses strict rule fallback only for explicit durable requests', () => {
        const classifier = createMemoryTriggerClassifier({
            anchorIndex: { positive: [], negative: [], available: false },
            config
        });
        const [strongCandidate] = classifier.prepare('请记住我长期使用 Debian');
        const [weakCandidate] = classifier.prepare('以后回答统一使用中文');

        expect(classifier.classify(strongCandidate, null)).toMatchObject({
            accepted: true,
            reason: 'accepted',
            triggerSource: 'regex'
        });
        expect(classifier.classify(weakCandidate, null)).toMatchObject({
            accepted: false,
            reason: 'embedding_unavailable'
        });
    });

    test('reports rounded decision metadata and explicit revision intent', () => {
        const classifier = createMemoryTriggerClassifier({ anchorIndex, config });
        const decision = classifier.classify('以后后端改为长期使用 Go', [0.987654321, 0.012345679, 0]);

        expect(decision.revisionIntent).toBe(true);
        for (const score of Object.values(decision.scores)) {
            expect(String(score).split('.')[1]?.length || 0).toBeLessThanOrEqual(6);
        }
    });
});
