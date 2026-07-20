import { readFile } from 'fs/promises';
import vm from 'vm';

async function loadUiHelpers() {
    let source = await readFile(new URL('../static/app/api-keys-manager.js', import.meta.url), 'utf8');
    source = source.replace(/^import .*$/gm, '').replace(/export /g, '');
    const context = {
        escapeHtml: value => String(value)
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;')
            .replaceAll('"', '&quot;'),
        apiClient: {},
        copyToClipboard: async () => true,
        showToast: () => {},
        t: key => key,
        document: {},
        window: {},
        confirm: () => true,
        globalThis: null
    };
    context.globalThis = context;
    vm.createContext(context);
    vm.runInContext(`${source}\nglobalThis.__helpers = { buildApiKeyRows, buildAccountOptions };`, context);
    return context.__helpers;
}

describe('API key management UI helpers', () => {
    test('renders masked metadata without exposing hashes or executable names', async () => {
        const { buildApiKeyRows } = await loadUiHelpers();
        const html = buildApiKeyRows([{
            id: 'key-1',
            name: '<img src=x onerror=alert(1)>',
            maskedKey: 'a2a_abcd****wxyz',
            provider: 'gemini-cli-oauth',
            accountUuid: null,
            enabled: true,
            keyHash: 'must-not-render',
            createdAt: '2026-07-20T08:00:00.000Z',
            lastUsedAt: null
        }]);

        expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(html).toContain('a2a_abcd****wxyz');
        expect(html).not.toContain('must-not-render');
    });

    test('limits account options to the selected provider', async () => {
        const { buildAccountOptions } = await loadUiHelpers();
        const options = buildAccountOptions([
            { id: 'gemini-cli-oauth', accounts: [{ uuid: 'g-1', customName: 'Gemini one' }] },
            { id: 'claude-custom', accounts: [{ uuid: 'c-1', customName: 'Claude one' }] }
        ], 'gemini-cli-oauth');

        expect(options).toContain('g-1');
        expect(options).not.toContain('c-1');
    });
});
