import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import {
    ApiKeyManager,
    buildLegacyAccessPolicy,
    extractPresentedApiKey
} from '../src/auth/api-key-manager.js';

describe('ApiKeyManager', () => {
    let directory;
    let filePath;
    let now;
    let manager;

    beforeEach(async () => {
        directory = await mkdtemp(path.join(tmpdir(), 'a2a-api-keys-'));
        filePath = path.join(directory, 'api_keys.json');
        now = Date.parse('2026-07-20T08:00:00.000Z');
        manager = new ApiKeyManager(filePath, { now: () => now });
        await manager.initialize();
    });

    afterEach(async () => {
        await rm(directory, { recursive: true, force: true });
    });

    test('generates a high-entropy key and persists only its hash and mask', async () => {
        const created = await manager.createKey({
            name: 'Gemini client',
            provider: 'gemini-cli-oauth',
            accountUuid: null
        });

        expect(created.apiKey).toMatch(/^a2a_[A-Za-z0-9_-]{43}$/);
        expect(created.key.maskedKey).toMatch(/^a2a_.+\*{4}.{4}$/);

        const storedText = await readFile(filePath, 'utf8');
        expect(storedText).not.toContain(created.apiKey);
        const stored = JSON.parse(storedText);
        expect(stored.version).toBe(1);
        expect(stored.keys[0].keyHash).toMatch(/^sha256:[a-f0-9]{64}$/);
        expect(stored.keys[0]).not.toHaveProperty('apiKey');
    });

    test('authenticates, disables, updates, resets, and deletes a key', async () => {
        const created = await manager.createKey({
            name: 'Codex client',
            provider: 'openai-codex-oauth',
            accountUuid: 'account-1'
        });

        expect(await manager.authenticate(created.apiKey)).toMatchObject({
            keyId: created.key.id,
            provider: 'openai-codex-oauth',
            accountUuid: 'account-1',
            strictProvider: true,
            strictAccount: true
        });

        await manager.updateKey(created.key.id, { enabled: false, name: 'Paused' });
        expect(await manager.authenticate(created.apiKey)).toBeNull();

        await manager.updateKey(created.key.id, { enabled: true, accountUuid: null });
        const reset = await manager.resetKey(created.key.id);
        expect(reset.apiKey).not.toBe(created.apiKey);
        expect(await manager.authenticate(created.apiKey)).toBeNull();
        expect(await manager.authenticate(reset.apiKey)).toMatchObject({
            keyId: created.key.id,
            accountUuid: null,
            strictAccount: false
        });

        expect(await manager.deleteKey(created.key.id)).toBe(true);
        expect(await manager.authenticate(reset.apiKey)).toBeNull();
    });

    test('throttles lastUsedAt persistence to once per minute', async () => {
        const created = await manager.createKey({ name: 'Client', provider: 'claude-custom' });

        await manager.authenticate(created.apiKey);
        const first = JSON.parse(await readFile(filePath, 'utf8')).keys[0].lastUsedAt;
        expect(first).toBe('2026-07-20T08:00:00.000Z');

        now += 30_000;
        await manager.authenticate(created.apiKey);
        expect(JSON.parse(await readFile(filePath, 'utf8')).keys[0].lastUsedAt).toBe(first);

        now += 31_000;
        await manager.authenticate(created.apiKey);
        expect(JSON.parse(await readFile(filePath, 'utf8')).keys[0].lastUsedAt)
            .toBe('2026-07-20T08:01:01.000Z');
    });

    test('returns only masked records from listKeys', async () => {
        const created = await manager.createKey({ name: 'Client', provider: 'claude-custom' });
        const [listed] = manager.listKeys();

        expect(listed.maskedKey).toBe(created.key.maskedKey);
        expect(listed).not.toHaveProperty('keyHash');
        expect(listed).not.toHaveProperty('apiKey');
    });
});

describe('legacy binding and request key extraction', () => {
    test('accepts a legacy key only with a concrete valid provider and matching account', () => {
        const config = {
            REQUIRED_API_KEY: 'legacy-secret',
            REQUIRED_API_KEY_BINDING: {
                provider: 'gemini-cli-oauth',
                accountUuid: 'gemini-account'
            }
        };
        const policy = buildLegacyAccessPolicy(config, {
            isProviderValid: provider => provider === 'gemini-cli-oauth',
            accountBelongsToProvider: (provider, uuid) => provider === 'gemini-cli-oauth' && uuid === 'gemini-account'
        });

        expect(policy).toMatchObject({
            keyId: 'legacy',
            provider: 'gemini-cli-oauth',
            accountUuid: 'gemini-account',
            strictAccount: true
        });
    });

    test.each([
        [{ REQUIRED_API_KEY: 'key' }, 'missing binding'],
        [{ REQUIRED_API_KEY: 'key', REQUIRED_API_KEY_BINDING: { provider: 'auto' } }, 'auto binding'],
        [{ REQUIRED_API_KEY: 'key', REQUIRED_API_KEY_BINDING: { provider: 'unknown' } }, 'unknown provider'],
        [{ REQUIRED_API_KEY: 'key', REQUIRED_API_KEY_BINDING: { provider: 'gemini-cli-oauth', accountUuid: 'wrong' } }, 'wrong account']
    ])('rejects legacy key with %s', (config) => {
        expect(buildLegacyAccessPolicy(config, {
            isProviderValid: provider => provider === 'gemini-cli-oauth',
            accountBelongsToProvider: (provider, uuid) => provider === 'gemini-cli-oauth' && uuid === 'right'
        })).toBeNull();
    });

    test('extracts all supported client key transports', () => {
        expect(extractPresentedApiKey({ headers: { authorization: 'Bearer bearer-key' } }, new URL('http://localhost'))).toBe('bearer-key');
        expect(extractPresentedApiKey({ headers: { 'x-api-key': 'claude-key' } }, new URL('http://localhost'))).toBe('claude-key');
        expect(extractPresentedApiKey({ headers: { 'x-goog-api-key': 'google-key' } }, new URL('http://localhost'))).toBe('google-key');
        expect(extractPresentedApiKey({ headers: {} }, new URL('http://localhost?key=query-key'))).toBe('query-key');
    });
});
