import { readFileSync } from 'fs';
import path from 'path';

describe('api-potluck routing management UI', () => {
    const html = readFileSync(path.join(process.cwd(), 'static', 'potluck.html'), 'utf8');

    test('provides ordered provider bindings in create and edit dialogs', () => {
        expect(html).toContain('id="createProviderBindings"');
        expect(html).toContain('id="routingModal"');
        expect(html).toContain('id="editProviderBindings"');
        expect(html).toContain('addProviderBinding');
        expect(html).toContain('moveProviderBinding');
        expect(html).toContain('accountMode');
    });

    test('loads sanitized providers and persists routing bindings', () => {
        expect(html).toContain("apiRequest('/api/providers')");
        expect(html).toContain("/routing`");
        expect(html).toContain('providerBindings');
        expect(html).toContain('全部账号');
        expect(html).toContain('未绑定');
        expect(html).toContain('已失效');
    });
});
