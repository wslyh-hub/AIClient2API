/**
 * 默认认证插件 - 内置插件
 *
 * 提供基于 API Key 的默认认证机制
 * 支持多种认证方式：
 * 1. Authorization: Bearer <key>
 * 2. x-api-key: <key>
 * 3. x-goog-api-key: <key>
 * 4. URL query: ?key=<key>
 */

import crypto from 'crypto';
import logger from '../../utils/logger.js';
import {
    buildLegacyAccessPolicy,
    extractPresentedApiKey,
    getApiKeyManager
} from '../../auth/api-key-manager.js';

/** Constant-time comparison for the legacy plaintext compatibility key. */
function timingSafeStringEqual(left, right) {
    if (typeof left !== 'string' || typeof right !== 'string') return false;
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);
    return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function defaultAccountBelongsToProvider(config, provider, uuid) {
    const pool = config?._providerPoolManager?.providerStatus?.[provider];
    return Array.isArray(pool) && pool.some(item => item.uuid === uuid);
}

export async function authenticateClientKey(req, requestUrl, config, dependencies = {}) {
    const presentedKey = extractPresentedApiKey(req, requestUrl);
    if (!presentedKey) return null;

    const manager = dependencies.manager || await getApiKeyManager(config);
    const managedPolicy = await manager.authenticate(presentedKey);
    if (managedPolicy) return Object.freeze({ ...managedPolicy });

    if (!config?.REQUIRED_API_KEY || !config?.REQUIRED_API_KEY_BINDING?.provider) return null;
    const isProviderValid = dependencies.isProviderValid ||
        (await import('../../providers/adapter.js')).isRegisteredProvider;
    const legacyPolicy = buildLegacyAccessPolicy(config, {
        isProviderValid,
        accountBelongsToProvider: dependencies.accountBelongsToProvider ||
            ((provider, uuid) => defaultAccountBelongsToProvider(config, provider, uuid))
    });
    if (!legacyPolicy || !timingSafeStringEqual(presentedKey, config.REQUIRED_API_KEY)) return null;
    return Object.freeze({ ...legacyPolicy });
}

/**
 * 默认认证插件定义
 */
const defaultAuthPlugin = {
    name: 'default-auth',
    version: '1.0.0',
    description: '默认 API Key 认证插件',
    
    // 插件类型：认证插件
    type: 'auth',
    
    // 标记为内置插件，优先级最低（最后执行）
    _builtin: true,
    _priority: 9999,

    /**
     * 认证方法 - 默认 API Key 认证
     * @param {http.IncomingMessage} req - HTTP 请求
     * @param {http.ServerResponse} res - HTTP 响应
     * @param {URL} requestUrl - 解析后的 URL
     * @param {Object} config - 服务器配置
     * @returns {Promise<{handled: boolean, authorized: boolean|null}>}
     */
    async authenticate(req, res, requestUrl, config) {
        const accessPolicy = await authenticateClientKey(req, requestUrl, config);
        if (accessPolicy) {
            return {
                handled: false,
                authorized: true,
                data: { ACCESS_POLICY: accessPolicy }
            };
        }

        // 认证失败，记录日志但不发送响应（由 request-handler 统一处理）
        logger.info(`[Default Auth] Unauthorized request. Headers: Authorization=${req.headers['authorization'] ? 'present' : 'N/A'}, x-api-key=${req.headers['x-api-key'] || 'N/A'}, x-goog-api-key=${req.headers['x-goog-api-key'] || 'N/A'}`);
        
        // 返回 null 表示此插件不授权，让其他插件或默认逻辑处理
        return { handled: false, authorized: null };
    }
};

export default defaultAuthPlugin;


