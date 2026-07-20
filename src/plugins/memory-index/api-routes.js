import logger from '../../utils/logger.js';
import { getRequestBody } from '../../utils/common.js';
import { checkAuth } from '../../ui-modules/auth.js';

let memoryServiceGetter = () => null;
let adminTokenChecker = checkAuth;

export function setMemoryServiceGetter(getter) {
    memoryServiceGetter = getter;
}

export function setAdminTokenChecker(checker) {
    adminTokenChecker = checker || checkAuth;
}

function sendJson(res, statusCode, payload) {
    res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    });
    res.end(JSON.stringify(payload));
}

function parseId(path) {
    const match = path.match(/^\/api\/memory-index\/memories\/(\d+)$/);
    return match ? Number(match[1]) : null;
}

async function checkAdminAuth(req) {
    try {
        return await adminTokenChecker(req);
    } catch (error) {
        logger.error('[Memory Index] Auth check error:', error.message);
        return false;
    }
}

async function requireAdmin(req, res) {
    const ok = await checkAdminAuth(req);
    if (!ok) {
        sendJson(res, 401, {
            success: false,
            error: {
                message: '未授权：请先登录',
                code: 'UNAUTHORIZED'
            }
        });
        return false;
    }
    return true;
}

export async function handleMemoryIndexRoutes(method, path, req, res) {
    if (!(await requireAdmin(req, res))) return true;

    const service = memoryServiceGetter();
    if (!service?.admin) {
        sendJson(res, 503, {
            success: false,
            configured: false,
            error: {
                message: 'memory-index plugin is not configured or failed to initialize'
            }
        });
        return true;
    }

    try {
        const url = new URL(req.url, 'http://localhost');

        if (method === 'GET' && path === '/api/memory-index/stats') {
            sendJson(res, 200, {
                success: true,
                configured: true,
                stats: await service.admin.stats()
            });
            return true;
        }

        if (method === 'POST' && path === '/api/memory-index/reindex') {
            const body = await getRequestBody(req).catch(() => ({}));
            const result = await service.admin.reindex(body || {});
            sendJson(res, 200, {
                success: true,
                result
            });
            return true;
        }

        if (method === 'POST' && path === '/api/memory-index/evaluate') {
            const body = await getRequestBody(req).catch(() => ({}));
            const text = typeof body?.text === 'string' ? body.text.trim() : '';
            if (!text || text.length > 8000) {
                sendJson(res, 400, {
                    success: false,
                    error: {
                        message: 'text must be a non-empty string with at most 8000 characters',
                        code: 'INVALID_TEXT'
                    }
                });
                return true;
            }
            const result = await service.admin.evaluate({ text });
            sendJson(res, 200, {
                success: true,
                result
            });
            return true;
        }

        if (method === 'GET' && path === '/api/memory-index/memories') {
            const memories = await service.admin.listMemories({
                apiKeyHash: url.searchParams.get('apiKeyHash') || undefined,
                status: url.searchParams.get('status') || undefined,
                category: url.searchParams.get('category') || undefined,
                triggerSource: url.searchParams.get('triggerSource') || undefined,
                indexStatus: url.searchParams.get('indexStatus') || undefined,
                q: url.searchParams.get('q') || undefined,
                limit: Number(url.searchParams.get('limit')) || 50,
                offset: Number(url.searchParams.get('offset')) || 0
            });
            sendJson(res, 200, {
                success: true,
                memories
            });
            return true;
        }

        const id = parseId(path);
        if (id && method === 'GET') {
            const memory = await service.admin.getMemory(id);
            if (!memory) {
                sendJson(res, 404, { success: false, error: { message: 'Memory not found' } });
                return true;
            }
            sendJson(res, 200, { success: true, memory });
            return true;
        }

        if (id && method === 'PATCH') {
            const body = await getRequestBody(req);
            const memory = await service.admin.updateMemory(id, body || {});
            sendJson(res, 200, { success: true, memory });
            return true;
        }

        if (id && method === 'DELETE') {
            await service.admin.deleteMemory(id);
            sendJson(res, 200, { success: true });
            return true;
        }

        sendJson(res, 404, { success: false, error: { message: 'Memory index endpoint not found' } });
        return true;
    } catch (error) {
        sendJson(res, 500, {
            success: false,
            error: {
                message: error.message
            }
        });
        return true;
    }
}
