import crypto from 'crypto';
import path from 'path';
import { promises as fs } from 'fs';
import { atomicWriteFile, withFileLock } from '../utils/file-lock.js';

const STORE_VERSION = 1;
const LAST_USED_WRITE_INTERVAL_MS = 60_000;

function hashApiKey(apiKey) {
    return `sha256:${crypto.createHash('sha256').update(apiKey).digest('hex')}`;
}

function timingSafeHashEqual(left, right) {
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);
    return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function generateApiKey() {
    return `a2a_${crypto.randomBytes(32).toString('base64url')}`;
}

function maskApiKey(apiKey) {
    return `${apiKey.slice(0, 12)}****${apiKey.slice(-4)}`;
}

function publicRecord(record) {
    const { keyHash, ...safe } = record;
    return { ...safe };
}

function cloneStore(store) {
    return JSON.parse(JSON.stringify(store));
}

export function extractPresentedApiKey(req, requestUrl) {
    const authHeader = req?.headers?.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
        return authHeader.substring(7);
    }
    return req?.headers?.['x-api-key'] ||
        req?.headers?.['x-goog-api-key'] ||
        requestUrl?.searchParams?.get('key') ||
        null;
}

export function buildLegacyAccessPolicy(config, validators = {}) {
    if (!config?.REQUIRED_API_KEY) return null;
    const binding = config.REQUIRED_API_KEY_BINDING;
    const provider = binding?.provider;
    const accountUuid = binding?.accountUuid || null;
    if (!provider || provider === 'auto' || !validators.isProviderValid?.(provider)) return null;
    if (accountUuid && !validators.accountBelongsToProvider?.(provider, accountUuid)) return null;
    return {
        keyId: 'legacy',
        provider,
        accountUuid,
        strictProvider: true,
        strictAccount: Boolean(accountUuid),
        legacy: true
    };
}

export class ApiKeyManager {
    constructor(filePath = 'configs/api_keys.json', options = {}) {
        this.filePath = path.resolve(filePath);
        this.now = options.now || (() => Date.now());
        this.store = { version: STORE_VERSION, keys: [] };
        this.initialized = false;
        this.lastUsedWrites = new Map();
    }

    async initialize() {
        await fs.mkdir(path.dirname(this.filePath), { recursive: true });
        try {
            const parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
            this.store = {
                version: STORE_VERSION,
                keys: Array.isArray(parsed.keys) ? parsed.keys : []
            };
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            await this._persist(this.store);
        }
        this.initialized = true;
        return this;
    }

    async _ensureInitialized() {
        if (!this.initialized) await this.initialize();
    }

    async _persist(store) {
        await atomicWriteFile(this.filePath, JSON.stringify(store, null, 2), {
            encoding: 'utf8',
            mode: 0o600
        });
    }

    async _mutate(mutator) {
        await this._ensureInitialized();
        return withFileLock(this.filePath, async checkValidity => {
            const next = cloneStore(this.store);
            const result = await mutator(next);
            checkValidity();
            await this._persist(next);
            this.store = next;
            return result;
        });
    }

    listKeys() {
        return this.store.keys.map(publicRecord);
    }

    async createKey(input) {
        const apiKey = generateApiKey();
        const timestamp = new Date(this.now()).toISOString();
        const record = {
            id: `key_${crypto.randomUUID()}`,
            name: input.name,
            keyHash: hashApiKey(apiKey),
            maskedKey: maskApiKey(apiKey),
            provider: input.provider,
            accountUuid: input.accountUuid || null,
            enabled: true,
            createdAt: timestamp,
            updatedAt: timestamp,
            lastUsedAt: null
        };
        await this._mutate(store => store.keys.push(record));
        return { apiKey, key: publicRecord(record) };
    }

    async updateKey(id, changes) {
        let updated;
        await this._mutate(store => {
            const record = store.keys.find(item => item.id === id);
            if (!record) return false;
            for (const field of ['name', 'provider', 'accountUuid', 'enabled']) {
                if (Object.prototype.hasOwnProperty.call(changes, field)) {
                    record[field] = field === 'accountUuid' ? (changes[field] || null) : changes[field];
                }
            }
            record.updatedAt = new Date(this.now()).toISOString();
            updated = publicRecord(record);
            return true;
        });
        return updated || null;
    }

    async resetKey(id) {
        const apiKey = generateApiKey();
        let reset;
        await this._mutate(store => {
            const record = store.keys.find(item => item.id === id);
            if (!record) return false;
            record.keyHash = hashApiKey(apiKey);
            record.maskedKey = maskApiKey(apiKey);
            record.updatedAt = new Date(this.now()).toISOString();
            record.lastUsedAt = null;
            this.lastUsedWrites.delete(id);
            reset = publicRecord(record);
            return true;
        });
        return reset ? { apiKey, key: reset } : null;
    }

    async deleteKey(id) {
        let deleted = false;
        await this._mutate(store => {
            const index = store.keys.findIndex(item => item.id === id);
            if (index < 0) return false;
            store.keys.splice(index, 1);
            deleted = true;
            return true;
        });
        this.lastUsedWrites.delete(id);
        return deleted;
    }

    async authenticate(apiKey) {
        await this._ensureInitialized();
        if (typeof apiKey !== 'string' || !apiKey) return null;
        const candidateHash = hashApiKey(apiKey);
        const record = this.store.keys.find(item => timingSafeHashEqual(item.keyHash, candidateHash));
        if (!record || !record.enabled) return null;

        const now = this.now();
        const lastWrite = this.lastUsedWrites.get(record.id) ?? -Infinity;
        if (now - lastWrite >= LAST_USED_WRITE_INTERVAL_MS) {
            await this._mutate(store => {
                const current = store.keys.find(item => item.id === record.id);
                if (current) current.lastUsedAt = new Date(now).toISOString();
            });
            this.lastUsedWrites.set(record.id, now);
        }

        return {
            keyId: record.id,
            provider: record.provider,
            accountUuid: record.accountUuid || null,
            strictProvider: true,
            strictAccount: Boolean(record.accountUuid)
        };
    }
}

const managers = new Map();

export async function getApiKeyManager(config = {}) {
    const filePath = path.resolve(config.API_KEYS_FILE_PATH || 'configs/api_keys.json');
    if (!managers.has(filePath)) {
        const manager = new ApiKeyManager(filePath);
        managers.set(filePath, manager);
        await manager.initialize();
    }
    return managers.get(filePath);
}

export function clearApiKeyManagerCache() {
    managers.clear();
}
