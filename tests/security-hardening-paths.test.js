import { spawnSync } from 'node:child_process';
import path from 'node:path';

describe('plugin filesystem hardening', () => {
    test('allows recursive mkdir of the configs root', () => {
        const fixture = path.resolve(
            'tests/fixtures/src/plugins/security-test-plugin/mkdir-configs.js'
        );
        const result = spawnSync(process.execPath, [fixture], {
            cwd: process.cwd(),
            encoding: 'utf8'
        });

        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
    });
});
