# Memory Index Hybrid Trigger Design

## Summary

Enhance the `memory-index` plugin so long-term memory admission is decided by a hybrid of rule evidence and semantic vector classification. Rules remain useful signals, but no trigger phrase can bypass the long-term relevance checks. Natural long-term statements may be stored even when they do not match an explicit regular expression.

The feature must favor precision over recall. It stores only durable user preferences, identity facts, recurring habits, project conventions, and long-lived constraints. Temporary events, one-time instructions, weather or transient state, hypotheticals, questions, and third-party facts are rejected.

## Goals

- Combine regular-expression evidence with positive and negative semantic anchors.
- Preserve complete, self-contained memory statements instead of mechanically slicing text after a trigger word.
- Reject short-lived information even when the user says "remember".
- Detect semantic memory intent without requiring fixed trigger words.
- Avoid rescanning and reinserting historical user messages on every request.
- Add exact and semantic deduplication plus explicit memory revision behavior.
- Keep plugin failures from blocking the upstream model request.
- Expose decision details for threshold tuning without logging API keys or full user text.

## Non-Goals

- General-purpose reminder or calendar storage.
- Automatic extraction from model responses.
- LLM-based memory classification or summarization.
- Automatic merging of merely similar memories.
- Automatic deletion or expiration of memories.
- Cross-API-key memory sharing.

## Admission Pipeline

### Latest User Message

Memory admission inspects only the latest user message. Existing protocol extraction remains available for other uses, but the plugin adds separate helpers for the latest user text and conversation text.

- Admission query: latest user message only.
- Recall query: latest user message by default.
- Historical messages are not repeatedly treated as new memory candidates.

OpenAI Chat, OpenAI Responses, Claude, and Gemini request bodies must all resolve to the same latest-user-text behavior.

### Sentence Segmentation and Normalization

The latest message is split on sentence punctuation and line boundaries, with at most 12 eligible candidates. Each candidate must contain 4 to 500 characters by default.

Candidate normalization:

- Normalize repeated whitespace.
- Normalize terminal punctuation for fingerprinting.
- Lowercase Latin text for fingerprinting while preserving the stored sentence.
- Remove only unambiguous command wrappers such as `请记住：` and `帮我记住：`.
- Preserve trigger text when removing it would damage the proposition.
- Preserve the complete sentence for storage.

Examples:

| Input | Stored candidate |
|---|---|
| `请记住：我长期使用 Debian` | `我长期使用 Debian` |
| `以后的说明统一使用中文` | `以后的说明统一使用中文` |
| `以后回答统一使用中文` | `以后回答统一使用中文` |

The phrase `以后` is a weak signal, not a removable prefix and not an admission decision by itself.

### Hard Rejections

A candidate is rejected before final scoring when it is clearly one of the following:

- A temporary event with a finite date or time, such as today, tomorrow, this afternoon, or a specific date.
- A one-time or current-turn instruction, such as `这次先使用英文`.
- Weather, current status, countdown, or transient failure information.
- A question rather than a personal statement.
- A hypothetical or example.
- Information about a third party rather than the API-key owner.
- Content outside the configured length limits.

Recurring expressions such as `每天`, `每周`, `通常`, `一直`, and `长期` are durable evidence and are not rejected as temporary.

## Hybrid Scoring

For each eligible candidate, calculate:

- `P`: maximum cosine similarity to any positive long-term-memory anchor.
- `N`: maximum cosine similarity to any negative or transient anchor.
- `R`: regular-expression evidence score.
- `D`: durability evidence score.

Regular-expression evidence defaults:

| Evidence | Examples | R |
|---|---|---:|
| Strong explicit request | `请记住`, `帮我记住` | 1.00 |
| Durable statement | `我的偏好是`, `我通常`, `项目约定`, `一直使用` | 0.80 |
| Weak future signal | `以后`, `后续` | 0.25 |
| No rule match | Semantic-only candidate | 0.00 |

Durability defaults:

| Evidence | Examples | D |
|---|---|---:|
| Explicitly recurring or durable | `一直`, `长期`, `每次`, `每天`, `通常` | 1.00 |
| No explicit lifetime | `我使用 Debian 部署服务` | 0.60 |
| Explicitly temporary | `今天`, `明天`, `这一次`, `临时` | 0.00 and hard reject |

The final score is:

```text
C = 0.80 * P + 0.12 * R + 0.08 * D
```

Admission requires all of the following:

```text
no hard rejection
P >= 0.70
P - N >= 0.045
C >= 0.72
```

These defaults intentionally favor low false-positive rates. Trigger thresholds are separate from `MEMORY_INDEX_MIN_SCORE`, which continues to control recall only.

### Semantic Anchors

Positive anchors are grouped into:

- `preference`: durable language, style, and response preferences.
- `identity`: user identity, occupation, and durable technical environment.
- `habit`: recurring personal or working habits.
- `project_rule`: project conventions, architecture decisions, and naming rules.
- `constraint`: long-lived restrictions and prohibitions.

Negative anchors are grouped into:

- `temporary_event`
- `one_time_request`
- `weather_or_status`
- `hypothetical`
- `third_party`
- `question`

Each category contains multiple Chinese examples. The classifier records the category and the highest-scoring positive and negative anchors. Default anchors may be extended or replaced through JSON configuration.

Anchor vectors are generated in one batch during plugin initialization and cached in process memory. A model or anchor configuration change takes effect after plugin restart.

## Components

Add `memory-trigger.js` with focused, testable responsibilities:

```text
splitCandidateSentences()
evaluateRuleEvidence()
detectTransientContent()
createSemanticAnchorIndex()
scoreMemoryCandidate()
classifyMemoryCandidates()
```

Other changes:

- `embedder.js`: add `embedMany(texts)` and retain `embed(text)` compatibility.
- `memory-utils.js`: orchestrate extraction, recall, admission, injection, and persistence.
- `index.js`: resolve new configuration and initialize the classifier.
- `storage.js`: support content fingerprints, duplicate lookup, superseding, and migration.
- `vector-index.js`: continue to own Redis Stack persistence and search, not admission policy.
- `memory-index.html`: display decision metadata and provide a no-write evaluation tool.

## Request Data Flow

1. Extract the latest user message.
2. Split it into complete candidate sentences.
3. Apply length, question, temporary, hypothetical, and ownership filters.
4. Send one embedding request containing the recall query followed by all eligible candidate sentences.
5. Compare candidate vectors with cached positive and negative anchors.
6. Combine semantic, regex, and durability evidence.
7. Recall existing memories before indexing memories created in the current turn.
8. Inject recalled memories into the protocol-appropriate system context.
9. Deduplicate accepted candidates and persist them in MySQL.
10. Index persisted memories in Redis Stack.
11. Continue the upstream model request regardless of plugin-side failures.

Candidate vectors returned by the batch call are reused for persistence. A one-sentence request therefore does not need separate embedding calls for classification, recall, and insertion.

New memories are not indexed until existing-memory recall is complete, so the current statement is not immediately injected back into the same request.

## Deduplication and Revision

### Exact Deduplication

Normalize each accepted memory and calculate a SHA-256 `content_hash`. For the same API-key hash, an existing active record with the same fingerprint causes the new candidate to be skipped.

On a skip:

- Do not create a new row.
- Do not upsert Redis.
- Touch the existing memory's `last_used_at`.
- Record `memory_duplicate_skipped`.

### Semantic Deduplication

Before insertion, search active memories for the same API-key hash using the candidate vector.

- Similarity `>= 0.96`: treat as a near duplicate and skip.
- Similarity from `0.90` through `< 0.96`: consider it related but do not merge automatically.
- Similarity `< 0.90`: treat it as a new memory.

Vector similarity alone never rewrites existing content.

### Explicit Revision

Revision intent is recognized only through unambiguous phrases such as `改为`, `改成`, `不再`, `以后不要`, `取消之前的`, `更新为`, and `从现在起`.

When a new accepted candidate has revision intent and the closest active memory for the same API-key hash has similarity `>= 0.86`:

- Insert and index the new memory.
- Set the old memory status to `superseded`.
- Remove the old memory from Redis.
- Link the records through metadata.
- Record `memory_superseded`.

If no old memory reaches the revision threshold, insert the new memory normally and do not disable anything.

Phrases such as `补充`, `另外`, `还需要`, and `同时` are additive and never trigger superseding.

Supported statuses become `active`, `disabled`, `superseded`, and `deleted`.

## Failure Handling

Plugin behavior must never block the upstream model request.

### Embedding Failure

- Skip semantic admission and vector recall for the request.
- Do not use weak rules to force admission.
- Do not store a strong explicit request without a vector and long-term validation.
- Continue the model request unchanged.

After three consecutive embedding failures, pause embedding calls for 60 seconds. A successful probe clears the failure count.

### Anchor Initialization Failure

Keep management, MySQL, and Redis functionality available. Admission enters `strict-rule-fallback` mode:

- Only a strong explicit instruction combined with explicit durable evidence may be admitted.
- Temporary hard rejections still apply.
- Weak phrases such as `以后` cannot admit a memory alone.

### Storage and Index Failures

- MySQL write failure: do not write Redis; continue the model request.
- Redis write failure: retain MySQL as the source of truth, mark `indexStatus: pending`, and record `memory_index_pending`.
- Redis recall failure: skip injection but allow admission and MySQL persistence to proceed.
- Reindex reconstructs Redis from active MySQL records.

Logs include request ID, the first eight characters of the API-key hash, stage, error type, and degradation mode. Logs do not include raw API keys, complete user text, or vectors.

## Configuration

New trigger settings:

```bash
MEMORY_INDEX_TRIGGER_MODE=hybrid
MEMORY_INDEX_TRIGGER_MIN_SCORE=0.72
MEMORY_INDEX_TRIGGER_SEMANTIC_MIN_SCORE=0.70
MEMORY_INDEX_TRIGGER_MIN_MARGIN=0.045
MEMORY_INDEX_TRIGGER_SEMANTIC_WEIGHT=0.80
MEMORY_INDEX_TRIGGER_REGEX_WEIGHT=0.12
MEMORY_INDEX_TRIGGER_DURABILITY_WEIGHT=0.08
MEMORY_INDEX_TRIGGER_MAX_SENTENCES=12
MEMORY_INDEX_TRIGGER_MAX_CANDIDATE_CHARS=500
MEMORY_INDEX_TRIGGER_STORE_DECISION_METADATA=true
MEMORY_INDEX_TRIGGER_POSITIVE_ANCHORS_JSON=
MEMORY_INDEX_TRIGGER_NEGATIVE_ANCHORS_JSON=
```

Deduplication and revision settings:

```bash
MEMORY_INDEX_DEDUP_EXACT_ENABLED=true
MEMORY_INDEX_DEDUP_SEMANTIC_SCORE=0.96
MEMORY_INDEX_REVISION_ENABLED=true
MEMORY_INDEX_REVISION_MATCH_SCORE=0.86
```

Resilience and migration settings:

```bash
MEMORY_INDEX_EMBEDDING_TIMEOUT_MS=8000
MEMORY_INDEX_EMBEDDING_FAILURE_THRESHOLD=3
MEMORY_INDEX_EMBEDDING_COOLDOWN_MS=60000
MEMORY_INDEX_MIGRATION_BATCH_SIZE=500
```

Invalid custom-anchor JSON produces a warning and falls back to built-in anchors. Numeric configuration is bounded and validated at initialization.

## Decision Metadata

Accepted memories store an explanation in `metadata_json`:

```json
{
  "triggerSource": "hybrid",
  "semanticCategory": "project_rule",
  "matchedRegex": "以后",
  "matchedPositiveAnchor": "项目中长期采用固定的技术约定",
  "matchedNegativeAnchor": "仅在本次任务中使用的临时要求",
  "positiveScore": 0.81,
  "negativeScore": 0.63,
  "margin": 0.18,
  "regexScore": 0.25,
  "durabilityScore": 1,
  "finalScore": 0.788,
  "indexStatus": "indexed"
}
```

Rejected candidate text is not persisted by default. The management evaluation endpoint provides on-demand explanations for threshold tuning without writing memory records.

## Management Interface

Add filters and columns for:

- Memory category
- Trigger source
- Final confidence
- Positive score and positive-negative margin
- Index status
- Memory status
- Superseded memory ID
- Created and updated timestamps

Add an authenticated no-write evaluation endpoint:

```http
POST /api/memory-index/evaluate
Content-Type: application/json

{"text":"以后的说明统一使用中文"}
```

The response reports sentence-level acceptance, normalized content, category, trigger source, all component scores, matched anchors, and one of these stable reason codes:

```text
accepted
transient_content
one_time_request
weather_or_status
hypothetical
third_party
question_not_statement
negative_anchor_won
positive_score_too_low
semantic_margin_too_small
final_score_too_low
candidate_too_short
embedding_unavailable
```

This route uses the existing backend login authentication and does not write MySQL or Redis.

## Database Migration

Add a nullable `content_hash CHAR(64)` column and a non-unique index on `(api_key_hash, content_hash, status)`.

At initialization:

1. Inspect `information_schema.columns` for `content_hash`.
2. Add the column when absent.
3. Read existing records in batches of 500 by default.
4. Calculate hashes with the production normalization routine.
5. Backfill missing hashes.
6. Inspect `information_schema.statistics` for the index.
7. Add the non-unique index when absent.

The migration never deletes or rewrites memory content and cannot fail because historical duplicates exist. Older plugin versions ignore the extra column. Redis schema does not change.

## Test Plan

### Admission Cases

Must be accepted:

| Input | Expected category or behavior |
|---|---|
| `以后的说明统一使用中文` | Preserve full sentence; `constraint` |
| `我处理故障时通常先查看容器日志` | Semantic admission without an explicit trigger |
| `这个项目数据库固定使用 MySQL 8` | `project_rule` |
| `我一直不喜欢冗长的回答` | `preference` |
| `每次部署前我都会备份配置` | `habit` |

Must be rejected:

| Input | Expected reason |
|---|---|
| `以后可能会下雨` | `weather_or_status` |
| `请记住我明天十点开会` | `transient_content` |
| `这次先用英文回答` | `one_time_request` |
| `假设我喜欢使用 Go` | `hypothetical` |
| `小王喜欢简洁回答` | `third_party` |
| `我喜欢什么编程语言？` | `question_not_statement` |

### Unit and Service Tests

- Preserve complete sentences around ambiguous trigger words.
- Validate exact threshold boundaries for `P`, `P-N`, and `C`.
- Prove that a high regex score cannot bypass a hard rejection.
- Admit a high-semantic-score sentence with no regex evidence.
- Analyze only the latest user message for all supported protocols.
- Make one batch embedding call per ordinary request.
- Reuse candidate vectors for Redis insertion.
- Recall before indexing current-turn memories.
- Isolate admission, deduplication, revision, and recall by API-key hash.
- Skip exact duplicates and near duplicates at the configured threshold.
- Preserve additive memories.
- Supersede only with explicit revision intent and a sufficient match score.
- Verify embedding timeout, circuit breaker, and recovery.
- Verify MySQL and Redis failure degradation independently.
- Verify migration of an existing schema and idempotent restart.

Tests use deterministic fake vectors and do not call an external embedding provider in CI.

### Optional Integration Test

An opt-in test may use SiliconFlow and real MySQL/Redis Stack:

```bash
MEMORY_INDEX_INTEGRATION_TEST=true
MEMORY_INDEX_EMBEDDING_BASE_URL=https://api.siliconflow.cn/v1
MEMORY_INDEX_EMBEDDING_API_KEY=...
MEMORY_INDEX_EMBEDDING_MODEL=BAAI/bge-m3
MEMORY_INDEX_EMBEDDING_DIM=1024
```

## Acceptance Criteria

- Temporary information is not stored even when an explicit remember phrase is present.
- Durable semantic statements can be stored without fixed trigger words.
- `以后的说明统一使用中文` remains grammatically complete after extraction.
- A normal request requires at most one request-time batch embedding call.
- Current-turn memories are not injected back into the same turn.
- Duplicate and revision behavior is isolated by API-key hash.
- API keys remain hashed and never appear in logs, MySQL, or Redis in plaintext.
- Any plugin-side failure leaves the upstream model request operational.
- Existing databases migrate without destructive changes.
