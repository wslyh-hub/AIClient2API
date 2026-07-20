import { PassThrough } from 'stream';
import { getRequestBody } from '../src/utils/common.js';

function makeJsonRequest(payload) {
    const raw = JSON.stringify(payload);
    const req = new PassThrough();
    req.headers = {
        'content-length': Buffer.byteLength(raw).toString()
    };
    process.nextTick(() => {
        req.end(raw);
    });
    return req;
}

describe('getRequestBody request cache', () => {
    test('returns the same parsed object when body is read more than once', async () => {
        const req = makeJsonRequest({ message: 'hello' });

        const first = await getRequestBody(req);
        first.injected = true;
        const second = await Promise.race([
            getRequestBody(req),
            new Promise(resolve => setTimeout(() => resolve('timed-out'), 50))
        ]);

        expect(second).not.toBe('timed-out');
        expect(second).toBe(first);
        expect(second).toEqual({ message: 'hello', injected: true });
    });
});
