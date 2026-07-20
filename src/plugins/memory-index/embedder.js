export function createOpenAICompatibleEmbedder(config) {
    const baseUrl = String(config.embeddingBaseUrl || '').replace(/\/+$/, '');
    const apiKey = config.embeddingApiKey;
    const model = config.embeddingModel;

    return {
        async embed(input) {
            if (!baseUrl || !apiKey || !model) {
                throw new Error('Embedding endpoint is not configured');
            }

            const response = await fetch(`${baseUrl}/embeddings`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${apiKey}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    model,
                    input
                })
            });

            if (!response.ok) {
                const text = await response.text();
                throw new Error(`Embedding request failed: ${response.status} ${text.slice(0, 200)}`);
            }

            const payload = await response.json();
            const embedding = payload?.data?.[0]?.embedding;
            if (!Array.isArray(embedding)) {
                throw new Error('Embedding response did not include data[0].embedding');
            }

            return embedding.map(Number);
        }
    };
}
