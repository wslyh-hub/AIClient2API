import { Readable } from 'stream';
import {
    buildApiKeyOptions,
    handleCreateApiKey,
    handleGetApiKeys,
    validateApiKeyInput
} from '../src/ui-modules/api-keys-api.js';

function createRequest(body) {
    const req = Readable.from([JSON.stringify(body)]);
    req.headers = { 'content-type': 'application/json' };
    return req;
}

function createResponse() {
    return {
        statusCode: null,
        headers: null,
        body: '',
        writeHead(status, headers) {
            this.statusCode = status;
            this.headers = headers;
        },
        end(chunk = '') {
            this.body += chunk;
        }
    };
}

const providerPoolManager = {
    providerStatus: {
        'gemini-cli-oauth': [
            { uuid: 'account-1', config: { uuid: 'account-1', customName: 'Gemini 1', isHealthy: true, isDisabled: false } }
        ]
    }
};

describe('API key management API', () => {
    test('reports REQUIRED_API_KEY as an unrestricted system key', async () => {
        const res = createResponse();
        await handleGetApiKeys(
            {},
            res,
            { REQUIRED_API_KEY: 'system-secret' },
            providerPoolManager,
            {
                manager: { listKeys: () => [] },
                registeredProviders: ['gemini-cli-oauth']
            }
        );

        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body).legacy).toEqual({
            configured: true,
            bindingValid: true,
            system: true,
            unrestricted: true,
            provider: null,
            accountUuid: null
        });
    });

    test('validates concrete providers and account ownership', () => {
        expect(validateApiKeyInput({ name: '', provider: 'gemini-cli-oauth' }, providerPoolManager, ['gemini-cli-oauth']))
            .toMatchObject({ code: 'INVALID_KEY_NAME' });
        expect(validateApiKeyInput({ name: 'Auto', provider: 'auto' }, providerPoolManager, ['gemini-cli-oauth']))
            .toMatchObject({ code: 'INVALID_KEY_PROVIDER' });
        expect(validateApiKeyInput({ name: 'Wrong', provider: 'gemini-cli-oauth', accountUuid: 'missing' }, providerPoolManager, ['gemini-cli-oauth']))
            .toMatchObject({ code: 'INVALID_KEY_ACCOUNT' });
        expect(validateApiKeyInput({ name: 'Good', provider: 'gemini-cli-oauth', accountUuid: 'account-1' }, providerPoolManager, ['gemini-cli-oauth']))
            .toBeNull();
    });

    test('builds sanitized provider and account options', () => {
        expect(buildApiKeyOptions(providerPoolManager, ['gemini-cli-oauth', 'claude-custom'])).toEqual([
            {
                id: 'gemini-cli-oauth',
                accounts: [{ uuid: 'account-1', customName: 'Gemini 1', isHealthy: true, isDisabled: false }]
            },
            { id: 'claude-custom', accounts: [] }
        ]);
    });

    test('creates a key and returns its plaintext only in the create response', async () => {
        const manager = {
            createKey: jest.fn().mockResolvedValue({
                apiKey: 'a2a_one-time-secret',
                key: { id: 'key-1', name: 'Client', maskedKey: 'a2a_one****cret', provider: 'gemini-cli-oauth' }
            })
        };
        const res = createResponse();
        await handleCreateApiKey(
            createRequest({ name: 'Client', provider: 'gemini-cli-oauth' }),
            res,
            {},
            providerPoolManager,
            { manager, registeredProviders: ['gemini-cli-oauth'] }
        );

        expect(res.statusCode).toBe(201);
        expect(JSON.parse(res.body)).toMatchObject({
            success: true,
            apiKey: 'a2a_one-time-secret',
            key: { id: 'key-1', maskedKey: 'a2a_one****cret' }
        });
        expect(manager.createKey).toHaveBeenCalledWith({
            name: 'Client',
            provider: 'gemini-cli-oauth',
            accountUuid: null
        });
    });
});
