import { spawnSync } from 'node:child_process';
import path from 'node:path';

describe('request handler runtime context', () => {
    test('keeps the provider pool manager out of enumerable request config', () => {
        const fixture = path.resolve(
            'tests/fixtures/request-handler-runtime-context.js'
        );
        const result = spawnSync(process.execPath, [fixture], {
            cwd: process.cwd(),
            encoding: 'utf8'
        });

        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
    });
});
