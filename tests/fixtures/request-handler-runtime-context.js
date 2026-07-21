import assert from 'node:assert/strict';
import { createRequestHandler } from '../../src/handlers/request-handler.js';
import { getPluginManager } from '../../src/core/plugin-manager.js';

const pluginManager = getPluginManager();
const pluginName = 'request-context-test';
const providerPoolManager = { runtimeOnly: true };
let descriptor;

pluginManager.plugins.set(pluginName, {
    name: pluginName,
    _enabled: true,
    _priority: 1,
    routes: [{
        method: 'GET',
        path: '/request-context-test',
        handler: async (_method, _path, _req, res, config) => {
            descriptor = Object.getOwnPropertyDescriptor(config, '_providerPoolManager');
            res.writeHead(204);
            res.end();
            return true;
        }
    }]
});

const req = {
    method: 'GET',
    url: '/request-context-test',
    headers: { host: 'localhost:3000' },
    socket: { encrypted: false, remoteAddress: '127.0.0.1' }
};
const res = {
    setHeader() {},
    writeHead() {},
    end() {}
};

const handler = createRequestHandler({
    UI_ENABLED: false,
    MODEL_PROVIDER: 'openai-codex-oauth'
}, providerPoolManager);
await handler(req, res);

assert.equal(descriptor?.value, providerPoolManager);
assert.equal(descriptor?.enumerable, false);
