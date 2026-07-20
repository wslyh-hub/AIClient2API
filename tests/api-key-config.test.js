import { mkdtemp, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { initializeConfig } from '../src/core/config-manager.js';

describe('provider-bound API key configuration', () => {
    let directory;
    let configPath;

    beforeEach(async () => {
        directory = await mkdtemp(path.join(tmpdir(), 'a2a-key-config-'));
        configPath = path.join(directory, 'config.json');
        await writeFile(configPath, JSON.stringify({ MODEL_PROVIDER: 'gemini-cli-oauth' }));
    });

    afterEach(async () => {
        await rm(directory, { recursive: true, force: true });
    });

    test('provides an API key store path and no implicit legacy binding', async () => {
        const config = await initializeConfig([], configPath);
        expect(config.API_KEYS_FILE_PATH).toBe('configs/api_keys.json');
        expect(config.REQUIRED_API_KEY_BINDING).toEqual({ provider: null, accountUuid: null });
    });

    test('parses explicit legacy provider and account binding flags', async () => {
        const config = await initializeConfig([
            '--api-key', 'legacy-secret',
            '--api-key-provider', 'claude-custom',
            '--api-key-account-uuid', 'account-7'
        ], configPath);

        expect(config.REQUIRED_API_KEY).toBe('legacy-secret');
        expect(config.REQUIRED_API_KEY_BINDING).toEqual({
            provider: 'claude-custom',
            accountUuid: 'account-7'
        });
    });
});
