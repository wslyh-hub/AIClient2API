# memory-index

Long-term memory plugin for AIClient2API. It stores explicit user memories by API key hash, persists them in MySQL, indexes vectors in Redis Stack, and injects relevant memories into future AI requests.

## Enable

Set the plugin to enabled in `configs/plugins.json`, then configure:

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

Required runtime config can be provided in `configs/config.json` or environment variables:

```bash
MEMORY_INDEX_ENABLED=true
MEMORY_INDEX_MYSQL_URL=mysql://user:pass@mysql:3306/aiclient_memory
MEMORY_INDEX_REDIS_URL=redis://redis-stack:6379
MEMORY_INDEX_EMBEDDING_BASE_URL=https://example.com/v1
MEMORY_INDEX_EMBEDDING_API_KEY=sk-...
MEMORY_INDEX_EMBEDDING_MODEL=text-embedding-3-small
MEMORY_INDEX_EMBEDDING_DIM=1536
MEMORY_INDEX_TOP_K=5
MEMORY_INDEX_MIN_SCORE=0.72
MEMORY_INDEX_MAX_INJECT_CHARS=1200
MEMORY_INDEX_HASH_SALT=change-this-secret
```

Redis must be Redis Stack with RediSearch enabled.

## Management

Open `memory-index.html` after logging in to the AIClient2API Web UI. The page uses the existing admin token from `localStorage`.

Management APIs:

- `GET /api/memory-index/memories`
- `GET /api/memory-index/memories/:id`
- `PATCH /api/memory-index/memories/:id`
- `DELETE /api/memory-index/memories/:id`
- `POST /api/memory-index/reindex`
- `GET /api/memory-index/stats`
