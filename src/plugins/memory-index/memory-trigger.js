const COMMAND_WRAPPER = /^(?:请帮我记住|麻烦帮我记住|请记住|帮我记住)\s*[:：]?\s*/u;

const HARD_REJECTION_PATTERNS = [
    ['weather_or_status', /(?:天气|下雨|下雪|气温|温度|空气质量|当前状态|现在状态|目前状态|当前故障|临时故障)/u],
    ['transient_content', /(?:今天|明天|后天|今晚|今早|今晨|本周|下周|稍后|待会|\d{4}\s*[-年/]\s*\d{1,2}|\d{1,2}\s*[-月/]\s*\d{1,2}|(?:\d{1,2}|[一二三四五六七八九十两]+)\s*[点时](?:\d{1,2}\s*分)?)/u],
    ['one_time_request', /(?:这次|这一次|本次|当前这轮|仅本轮|临时|暂时|仅此次|只在这次)/u],
    ['hypothetical', /(?:假设|假如|如果说|例如|举例|虚构|比如说)/u],
    ['third_party', /(?:小[\p{Script=Han}]|(?:他|她|他们|她们|别人|同事|朋友|客户)(?:喜欢|偏好|习惯|是|使用|要求|希望))/u],
    ['question_not_statement', /(?:[？?]\s*$|(?:吗|什么|如何|为何|为什么|是否)\s*$)/u]
];

const STRONG_RULE = /(?:请帮我记住|麻烦帮我记住|请记住|帮我记住|(?:请|麻烦)?记住)/u;
const DURABLE_RULE = /(?:我的偏好是|我(?:通常|一直|喜欢|不喜欢)|通常|一直|长期|固定(?:使用|采用)?|项目约定|每次|每天|每周|一贯|始终|默认(?:使用|采用)?)/u;
const WEAK_RULE = /(?:以后|后续)/u;
const REVISION_RULE = /(?:改为|改成|不再|以后不要|取消之前的|更新为|从现在起)/u;

export const DEFAULT_POSITIVE_ANCHORS = Object.freeze({
    preference: Object.freeze([
        '我长期偏好简洁清晰的回答方式',
        '我一直喜欢使用固定的语言和表达风格',
        '这是我的长期个人偏好'
    ]),
    identity: Object.freeze([
        '这是关于我的长期身份职业或技术环境的信息',
        '我长期使用某种操作系统开发语言或工具',
        '这是稳定不变的个人背景信息'
    ]),
    habit: Object.freeze([
        '这是我反复执行的长期工作习惯',
        '我通常按照固定步骤处理问题',
        '我每次都会遵循这个习惯'
    ]),
    project_rule: Object.freeze([
        '这是项目中长期采用的技术约定',
        '项目固定使用某种架构数据库或命名规范',
        '团队后续都应遵循这个项目规则'
    ]),
    constraint: Object.freeze([
        '这是以后长期适用的限制或禁止事项',
        '后续回答必须始终遵守这个约束',
        '这是不能随意改变的长期要求'
    ])
});

export const DEFAULT_NEGATIVE_ANCHORS = Object.freeze({
    temporary_event: Object.freeze([
        '这是今天明天或具体时间发生的短期安排',
        '这是一个会很快失效的临时事件'
    ]),
    one_time_request: Object.freeze([
        '这个要求只适用于本次回答或当前任务',
        '这是一次性的临时指令'
    ]),
    weather_or_status: Object.freeze([
        '这是天气即时状态倒计时或临时故障',
        '这是很快会变化的当前状态'
    ]),
    hypothetical: Object.freeze([
        '这是假设举例或虚构的内容',
        '这句话并不陈述真实长期事实'
    ]),
    third_party: Object.freeze([
        '这是关于其他人的信息而不是用户本人',
        '这句话转述了第三方的偏好'
    ]),
    question: Object.freeze([
        '用户正在询问问题而不是陈述事实',
        '这是一句需要回答的疑问句'
    ])
});

function cleanEdges(value) {
    return String(value || '')
        .replace(/\s+/gu, ' ')
        .replace(/^[，,。.!！?？:：;；\s]+/u, '')
        .replace(/[。.!！?？;；\s]+$/u, '')
        .trim();
}

function numericOption(value, fallback, minimum = 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= minimum ? parsed : fallback;
}

function splitCandidateEntries(text, options = {}) {
    const maxSentences = Math.max(1, Math.floor(numericOption(options.maxSentences, 12, 1)));
    const minChars = Math.max(1, Math.floor(numericOption(options.minCandidateChars, 4, 1)));
    const maxChars = Math.max(minChars, Math.floor(numericOption(options.maxCandidateChars, 500, minChars)));

    return (String(text || '').match(/[^。！？!?；;\r\n]+[。！？!?；;]?/gu) || [])
        .map(source => {
            const rawSource = String(source).trim();
            const sourceText = /[？?]\s*$/u.test(rawSource) ? rawSource : cleanEdges(rawSource);
            return {
                sourceText,
                content: normalizeMemorySentence(sourceText)
            };
        })
        .filter(candidate => candidate.content.length >= minChars && candidate.content.length <= maxChars)
        .slice(0, maxSentences);
}

export function normalizeMemorySentence(value) {
    const sentence = cleanEdges(value);
    const withoutWrapper = sentence.replace(COMMAND_WRAPPER, '').trim();
    return withoutWrapper || sentence;
}

export function splitCandidateSentences(text, options = {}) {
    return splitCandidateEntries(text, options).map(candidate => candidate.content);
}

export function detectHardRejection(text) {
    const source = String(text || '').trim();
    for (const [reason, pattern] of HARD_REJECTION_PATTERNS) {
        if (pattern.test(source)) return reason;
    }
    return null;
}

function evidence(pattern, text, score, strength) {
    const match = String(text || '').match(pattern);
    return match
        ? { score, match: match[0], strength }
        : null;
}

export function evaluateRuleEvidence(text) {
    return evidence(STRONG_RULE, text, 1, 'strong')
        || evidence(DURABLE_RULE, text, 0.8, 'durable')
        || evidence(WEAK_RULE, text, 0.25, 'weak')
        || { score: 0, match: null, strength: null };
}

export function evaluateDurabilityEvidence(text) {
    if (detectHardRejection(text)) return 0;
    return DURABLE_RULE.test(String(text || '')) ? 1 : 0.6;
}

export function hasRevisionIntent(text) {
    return REVISION_RULE.test(String(text || ''));
}

function flattenAnchors(anchorMap) {
    const flattened = [];
    for (const [category, texts] of Object.entries(anchorMap || {})) {
        if (!Array.isArray(texts)) continue;
        for (const text of texts) {
            const normalized = String(text || '').trim();
            if (normalized) flattened.push({ category, text: normalized });
        }
    }
    return flattened;
}

function validateAnchorVectors(vectors, expectedCount) {
    if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
        throw new Error(`Anchor embedding count mismatch: expected ${expectedCount}`);
    }
    let dimension = null;
    for (const vector of vectors) {
        if (!Array.isArray(vector) || vector.length === 0) {
            throw new Error('Anchor embedding must be a non-empty vector');
        }
        if (dimension === null) dimension = vector.length;
        if (vector.length !== dimension) {
            throw new Error('Anchor embedding dimension mismatch');
        }
        if (vector.some(value => !Number.isFinite(value))) {
            throw new Error('Anchor embedding values must be finite numbers');
        }
    }
}

export async function createSemanticAnchorIndex({
    embedder,
    positiveAnchors = DEFAULT_POSITIVE_ANCHORS,
    negativeAnchors = DEFAULT_NEGATIVE_ANCHORS
} = {}) {
    const positive = flattenAnchors(positiveAnchors);
    const negative = flattenAnchors(negativeAnchors);
    try {
        if (typeof embedder?.embedMany !== 'function') {
            throw new Error('embedder.embedMany is required');
        }
        const inputs = [...positive, ...negative];
        if (inputs.length === 0) throw new Error('At least one semantic anchor is required');
        const vectors = await embedder.embedMany(inputs.map(item => item.text));
        validateAnchorVectors(vectors, inputs.length);
        return {
            available: true,
            positive: positive.map((item, index) => ({ ...item, vector: vectors[index] })),
            negative: negative.map((item, index) => ({ ...item, vector: vectors[positive.length + index] }))
        };
    } catch (error) {
        return { available: false, positive: [], negative: [], error };
    }
}

export function cosineSimilarity(left, right) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length === 0 || right.length === 0) {
        throw new TypeError('cosineSimilarity requires non-empty vectors');
    }
    if (left.length !== right.length) {
        throw new RangeError(`Vector dimension mismatch: ${left.length} !== ${right.length}`);
    }
    if (left.some(value => !Number.isFinite(value)) || right.some(value => !Number.isFinite(value))) {
        throw new TypeError('Vector values must be finite numbers');
    }

    let dot = 0;
    let leftMagnitude = 0;
    let rightMagnitude = 0;
    for (let index = 0; index < left.length; index += 1) {
        dot += left[index] * right[index];
        leftMagnitude += left[index] ** 2;
        rightMagnitude += right[index] ** 2;
    }
    if (leftMagnitude === 0 || rightMagnitude === 0) return 0;
    return dot / (Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude));
}

function bestAnchor(vector, anchors) {
    let best = null;
    for (const anchor of anchors || []) {
        const score = cosineSimilarity(vector, anchor.vector);
        if (!best || score > best.score) best = { ...anchor, score };
    }
    return best;
}

function roundScore(value) {
    return Math.round((Number(value) + Number.EPSILON) * 1e6) / 1e6;
}

function prepareCandidate(input) {
    if (input && typeof input === 'object' && typeof input.content === 'string') {
        const sourceText = String(input.sourceText || input.content);
        return {
            content: normalizeMemorySentence(input.content),
            sourceText,
            hardRejection: input.hardRejection ?? detectHardRejection(sourceText),
            ruleEvidence: input.ruleEvidence || evaluateRuleEvidence(sourceText),
            durability: input.durability ?? evaluateDurabilityEvidence(sourceText),
            revisionIntent: input.revisionIntent ?? hasRevisionIntent(sourceText)
        };
    }

    const sourceText = cleanEdges(input);
    return {
        content: normalizeMemorySentence(sourceText),
        sourceText,
        hardRejection: detectHardRejection(sourceText),
        ruleEvidence: evaluateRuleEvidence(sourceText),
        durability: evaluateDurabilityEvidence(sourceText),
        revisionIntent: hasRevisionIntent(sourceText)
    };
}

function decisionBase(candidate, values = {}) {
    const scores = {
        positive: values.positive || 0,
        negative: values.negative || 0,
        margin: values.margin || 0,
        regex: candidate.ruleEvidence.score,
        durability: candidate.durability,
        final: values.final || 0
    };
    return {
        accepted: values.accepted || false,
        content: candidate.content,
        reason: values.reason || null,
        category: values.positiveAnchor?.category || null,
        triggerSource: candidate.ruleEvidence.score > 0 ? (values.semantic ? 'hybrid' : 'regex') : 'semantic',
        revisionIntent: candidate.revisionIntent,
        matchedRegex: candidate.ruleEvidence.match,
        matchedPositiveAnchor: values.positiveAnchor?.text || null,
        matchedNegativeAnchor: values.negativeAnchor?.text || null,
        scores: Object.fromEntries(Object.entries(scores).map(([key, value]) => [key, roundScore(value)]))
    };
}

export function createMemoryTriggerClassifier({ anchorIndex, config = {} } = {}) {
    const settings = {
        semanticWeight: numericOption(config.triggerSemanticWeight, 0.8),
        regexWeight: numericOption(config.triggerRegexWeight, 0.12),
        durabilityWeight: numericOption(config.triggerDurabilityWeight, 0.08),
        semanticMinScore: numericOption(config.triggerSemanticMinScore, 0.70),
        minMargin: numericOption(config.triggerMinMargin, 0.045),
        minScore: numericOption(config.triggerMinScore, 0.72),
        maxSentences: Math.max(1, Math.floor(numericOption(config.triggerMaxSentences, 12, 1))),
        minCandidateChars: Math.max(1, Math.floor(numericOption(config.triggerMinCandidateChars, 4, 1))),
        maxCandidateChars: Math.max(4, Math.floor(numericOption(config.triggerMaxCandidateChars, 500, 4)))
    };

    function prepare(text) {
        return splitCandidateEntries(text, {
            maxSentences: settings.maxSentences,
            minCandidateChars: settings.minCandidateChars,
            maxCandidateChars: settings.maxCandidateChars
        }).map(candidate => prepareCandidate(candidate));
    }

    function classify(input, vector) {
        const candidate = prepareCandidate(input);
        const rulePart = settings.regexWeight * candidate.ruleEvidence.score;
        const durabilityPart = settings.durabilityWeight * candidate.durability;

        if (candidate.hardRejection) {
            return decisionBase(candidate, {
                reason: candidate.hardRejection,
                final: rulePart + durabilityPart
            });
        }

        if (candidate.content.length < settings.minCandidateChars
            || candidate.content.length > settings.maxCandidateChars) {
            return decisionBase(candidate, {
                reason: 'candidate_too_short',
                final: rulePart + durabilityPart
            });
        }

        if (!anchorIndex?.available) {
            const accepted = candidate.ruleEvidence.strength === 'strong' && candidate.durability === 1;
            return decisionBase(candidate, {
                accepted,
                reason: accepted ? 'accepted' : 'embedding_unavailable',
                final: rulePart + durabilityPart
            });
        }

        if (!Array.isArray(vector) || vector.length === 0) {
            return decisionBase(candidate, {
                reason: 'embedding_unavailable',
                final: rulePart + durabilityPart
            });
        }

        const positiveAnchor = bestAnchor(vector, anchorIndex.positive);
        const negativeAnchor = bestAnchor(vector, anchorIndex.negative);
        if (!positiveAnchor) {
            return decisionBase(candidate, {
                reason: 'embedding_unavailable',
                final: rulePart + durabilityPart
            });
        }

        const positive = positiveAnchor.score;
        const negative = negativeAnchor?.score || 0;
        const margin = positive - negative;
        const final = settings.semanticWeight * positive + rulePart + durabilityPart;
        const common = {
            positive,
            negative,
            margin,
            final,
            positiveAnchor,
            negativeAnchor,
            semantic: true
        };

        if (negative >= positive) {
            return decisionBase(candidate, { ...common, reason: 'negative_anchor_won' });
        }
        if (positive < settings.semanticMinScore) {
            return decisionBase(candidate, { ...common, reason: 'positive_score_too_low' });
        }
        if (margin < settings.minMargin) {
            return decisionBase(candidate, { ...common, reason: 'semantic_margin_too_small' });
        }
        if (final < settings.minScore) {
            return decisionBase(candidate, { ...common, reason: 'final_score_too_low' });
        }
        return decisionBase(candidate, { ...common, accepted: true, reason: 'accepted' });
    }

    return { prepare, classify, config: settings };
}
