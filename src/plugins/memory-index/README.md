# memory-index

Long-term memory plugin for AIClient2API. Memories are isolated by a salted API-key hash, persisted in MySQL, indexed by Redis Stack, and injected into later requests only when semantically relevant.

Admission uses rules and semantic anchors together. A trigger phrase is evidence, not an automatic write: transient, one-time, hypothetical, third-party, question, weather, and status content is rejected before scoring.

## Prerequisites

- MySQL 8.x or a compatible server. The database must exist before the plugin starts; tables and compatible schema migrations are created automatically.
- Redis Stack with the RediSearch module. Plain Redis is not sufficient.
- An OpenAI-compatible `/v1/embeddings` service.

Create the database and a least-privilege user before enabling the plugin:

```sql
CREATE DATABASE IF NOT EXISTS aiclient_memory
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER IF NOT EXISTS 'aiclient_memory'@'%' IDENTIFIED BY 'replace-with-a-strong-password';
GRANT ALL PRIVILEGES ON aiclient_memory.* TO 'aiclient_memory'@'%';
FLUSH PRIVILEGES;
```

When AIClient2API, MySQL, and Redis are containers, attach them to one Docker network and use container names in URLs. Do not use `127.0.0.1` for another container.

## Enable

Enable the plugin in `configs/plugins.json`:

```json
{
  "plugins": {
    "memory-index": {
      "enabled": true,
      "description": "API Key scoped long-term memory"
    }
  }
}
```

Provide the following values through environment variables or as same-named keys in `configs/config.json`:

```bash
MEMORY_INDEX_ENABLED=true
MEMORY_INDEX_MYSQL_URL=mysql://aiclient_memory:password@mysql:3306/aiclient_memory
MEMORY_INDEX_REDIS_URL=redis://:password@redis-stack:6379
MEMORY_INDEX_EMBEDDING_BASE_URL=https://api.siliconflow.cn/v1
MEMORY_INDEX_EMBEDDING_API_KEY=sk-...
MEMORY_INDEX_EMBEDDING_MODEL=BAAI/bge-m3
MEMORY_INDEX_EMBEDDING_DIM=1024
MEMORY_INDEX_TOP_K=5
MEMORY_INDEX_MIN_SCORE=0.72
MEMORY_INDEX_MAX_INJECT_CHARS=1200
MEMORY_INDEX_HASH_SALT=replace-with-a-long-random-secret
```

`MEMORY_INDEX_EMBEDDING_BASE_URL` is the API base, not the full `/embeddings` URL. The plugin appends `/embeddings`. URL-encode reserved characters in MySQL or Redis usernames and passwords.

## Hybrid Trigger

The default decision score is:

```text
final = 0.80 * positive semantic similarity
      + 0.12 * regex evidence
      + 0.08 * durability evidence
```

A candidate is stored only when all default gates pass:

- positive semantic similarity is at least `0.70`;
- positive minus negative similarity is at least `0.045`;
- final score is at least `0.72`;
- no hard rejection rule matched.

Trigger thresholds are independent from `MEMORY_INDEX_MIN_SCORE`, which controls recall of memories already stored.

Optional trigger, deduplication, resilience, and migration settings:

| Setting | Default | Purpose |
| --- | ---: | --- |
| `MEMORY_INDEX_TRIGGER_MODE` | `hybrid` | Only hybrid mode is currently supported. |
| `MEMORY_INDEX_TRIGGER_MIN_SCORE` | `0.72` | Minimum final admission score. |
| `MEMORY_INDEX_TRIGGER_SEMANTIC_MIN_SCORE` | `0.70` | Minimum positive-anchor similarity. |
| `MEMORY_INDEX_TRIGGER_MIN_MARGIN` | `0.045` | Minimum positive/negative anchor margin. |
| `MEMORY_INDEX_TRIGGER_SEMANTIC_WEIGHT` | `0.80` | Semantic component weight. |
| `MEMORY_INDEX_TRIGGER_REGEX_WEIGHT` | `0.12` | Rule-evidence component weight. |
| `MEMORY_INDEX_TRIGGER_DURABILITY_WEIGHT` | `0.08` | Long-term durability component weight. |
| `MEMORY_INDEX_TRIGGER_MAX_SENTENCES` | `12` | Maximum candidate sentences per request. |
| `MEMORY_INDEX_TRIGGER_MAX_CANDIDATE_CHARS` | `500` | Maximum characters per candidate. |
| `MEMORY_INDEX_TRIGGER_STORE_DECISION_METADATA` | `true` | Store scores, category, source, and matched anchors. |
| `MEMORY_INDEX_DEDUP_EXACT_ENABLED` | `true` | Skip exact duplicates by normalized content hash. |
| `MEMORY_INDEX_DEDUP_SEMANTIC_SCORE` | `0.96` | Skip near-duplicate memories above this score. |
| `MEMORY_INDEX_REVISION_ENABLED` | `true` | Supersede an older matching memory on explicit revision. |
| `MEMORY_INDEX_REVISION_MATCH_SCORE` | `0.86` | Minimum similarity for revision matching. |
| `MEMORY_INDEX_EMBEDDING_TIMEOUT_MS` | `8000` | Embedding request timeout. |
| `MEMORY_INDEX_EMBEDDING_FAILURE_THRESHOLD` | `3` | Failures before the circuit opens. |
| `MEMORY_INDEX_EMBEDDING_COOLDOWN_MS` | `60000` | Circuit-breaker cooldown. |
| `MEMORY_INDEX_MIGRATION_BATCH_SIZE` | `500` | Existing-row hash backfill batch size. |

Custom anchor sets are JSON objects whose keys are categories and values are non-empty arrays of example sentences:

```bash
MEMORY_INDEX_TRIGGER_POSITIVE_ANCHORS_JSON='{"preference":["我长期偏好简洁回答"],"project_rule":["这个项目一直使用 pnpm"]}'
MEMORY_INDEX_TRIGGER_NEGATIVE_ANCHORS_JSON='{"transient":["这次临时这样处理"],"question":["你能记住这个吗"]}'
```

If embedding initialization fails, admission falls back to strict rules: only strong explicit-memory evidence with durable content can be stored. The main model request remains fail-open.

## Deduplication And Revision

- Exact duplicates are ignored using a normalized SHA-256 content hash.
- Near duplicates above the semantic threshold are ignored.
- Explicit corrections such as "以后改成..." can supersede a related active memory. The old row remains available with status `superseded` for audit purposes.
- A Redis write failure does not lose the MySQL row. It is marked `indexStatus: pending` and can be repaired with reindex.

On the first startup after upgrading, the plugin adds and backfills `content_hash`. Backfill is resumable and processed in bounded ID-order batches.

## Management

Open `memory-index.html` after logging in to the AIClient2API Web UI. It uses the existing admin login token and follows the same management authentication flow as the built-in plugins.

The page can filter decision metadata and evaluate candidate text without writing it. The evaluation endpoint returns admission decisions only.

Management APIs:

- `POST /api/memory-index/evaluate`
- `GET /api/memory-index/memories`
- `GET /api/memory-index/memories/:id`
- `PATCH /api/memory-index/memories/:id`
- `DELETE /api/memory-index/memories/:id`
- `POST /api/memory-index/reindex`
- `GET /api/memory-index/stats`

Example no-write evaluation:

```bash
curl -X POST http://localhost:3000/api/memory-index/evaluate \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"text":"以后的技术说明统一使用中文"}'
```

## Optional Integration Test

Real-service tests stay disabled by default. Run them only with isolated test infrastructure and credentials:

```bash
MEMORY_INDEX_INTEGRATION_TEST=true
MEMORY_INDEX_EMBEDDING_BASE_URL=https://api.siliconflow.cn/v1
MEMORY_INDEX_EMBEDDING_API_KEY=...
MEMORY_INDEX_EMBEDDING_MODEL=BAAI/bge-m3
MEMORY_INDEX_EMBEDDING_DIM=1024
```
