import { apiClient } from './auth.js';
import { copyToClipboard, escapeHtml, showToast } from './utils.js';
import { t } from './i18n.js';

let apiKeyState = { keys: [], providers: [], editingId: null };
const formatDate = value => value ? new Date(value).toLocaleString() : '—';

export function buildApiKeyRows(keys = []) {
    if (!keys.length) return `<div class="access-empty">${escapeHtml(t('access.keys.empty'))}</div>`;
    return keys.map(key => `
        <article class="api-key-row" data-key-id="${escapeHtml(key.id)}">
            <div class="api-key-main"><strong>${escapeHtml(key.name)}</strong><code>${escapeHtml(key.maskedKey)}</code></div>
            <div class="api-key-binding"><span>${escapeHtml(key.provider)}</span><small>${escapeHtml(key.accountUuid || t('access.keys.anyAccount'))}</small></div>
            <div class="api-key-usage">
                <span class="access-badge ${key.enabled ? 'default' : 'empty'}">${escapeHtml(t(key.enabled ? 'access.keys.enabled' : 'access.keys.disabled'))}</span>
                <small>${escapeHtml(t('access.keys.created'))} ${escapeHtml(formatDate(key.createdAt))}</small><small>${escapeHtml(t('access.keys.lastUsed'))} ${escapeHtml(formatDate(key.lastUsedAt))}</small>
            </div>
            <div class="api-key-actions">
                <button type="button" class="btn btn-outline btn-sm" data-key-action="edit">${escapeHtml(t('access.keys.edit'))}</button>
                <button type="button" class="btn btn-outline btn-sm" data-key-action="toggle">${escapeHtml(t(key.enabled ? 'access.keys.disable' : 'access.keys.enable'))}</button>
                <button type="button" class="btn btn-outline btn-sm" data-key-action="reset">${escapeHtml(t('access.keys.reset'))}</button>
                <button type="button" class="btn btn-danger btn-sm" data-key-action="delete">${escapeHtml(t('access.keys.delete'))}</button>
            </div>
        </article>`).join('');
}

export function buildAccountOptions(providers = [], providerId, selectedUuid = null) {
    const accounts = providers.find(item => item.id === providerId)?.accounts || [];
    return [`<option value="">${escapeHtml(t('access.keys.anyAccount'))}</option>`, ...accounts.map(account => {
        const status = t(account.isDisabled ? 'access.keys.disabled' : (account.isHealthy ? 'access.keys.healthy' : 'access.keys.unhealthy'));
        return `<option value="${escapeHtml(account.uuid)}" ${account.uuid === selectedUuid ? 'selected' : ''}>${escapeHtml(account.customName || account.uuid)} (${escapeHtml(status)})</option>`;
    })].join('');
}

function renderLegacyStatus(legacy) {
    const node = document.getElementById('apiKeysLegacyWarning');
    if (!node) return;
    node.hidden = !legacy?.configured;
    if (!legacy?.configured) return;
    node.className = `api-key-legacy ${legacy.bindingValid ? 'valid' : 'invalid'}`;
    node.textContent = legacy.unrestricted
        ? t('access.keys.systemUnrestricted')
        : legacy.bindingValid
        ? t('access.keys.legacyValid', { provider: legacy.provider, account: legacy.accountUuid ? ` / ${legacy.accountUuid}` : '' })
        : t('access.keys.legacyInvalid');
}

function renderApiKeys() {
    const list = document.getElementById('apiKeysList');
    if (list) list.innerHTML = buildApiKeyRows(apiKeyState.keys);
    const count = document.getElementById('apiKeysCount');
    if (count) count.textContent = String(apiKeyState.keys.length);
}

function populateAccountSelect(selectedUuid = null) {
    const provider = document.getElementById('apiKeyProvider')?.value;
    const select = document.getElementById('apiKeyAccount');
    if (select) select.innerHTML = buildAccountOptions(apiKeyState.providers, provider, selectedUuid);
}

function populateProviderSelect(selectedProvider = null, selectedUuid = null) {
    const select = document.getElementById('apiKeyProvider');
    if (!select) return;
    select.innerHTML = apiKeyState.providers.map(provider =>
        `<option value="${escapeHtml(provider.id)}" ${provider.id === selectedProvider ? 'selected' : ''}>${escapeHtml(provider.id)}</option>`
    ).join('');
    populateAccountSelect(selectedUuid);
}

function openEditor(key = null) {
    apiKeyState.editingId = key?.id || null;
    document.getElementById('apiKeyDialogTitle').textContent = t(key ? 'access.keys.editTitle' : 'access.keys.createTitle');
    document.getElementById('apiKeyName').value = key?.name || '';
    document.getElementById('apiKeyEditorModal').hidden = false;
    populateProviderSelect(key?.provider || apiKeyState.providers[0]?.id, key?.accountUuid || null);
}

function closeEditor() {
    document.getElementById('apiKeyEditorModal').hidden = true;
    apiKeyState.editingId = null;
}

function showOneTimeSecret(apiKey) {
    document.getElementById('apiKeySecretValue').textContent = apiKey;
    document.getElementById('apiKeySecretModal').hidden = false;
}

function closeOneTimeSecret() {
    document.getElementById('apiKeySecretValue').textContent = '';
    document.getElementById('apiKeySecretModal').hidden = true;
}

export async function loadApiKeys() {
    const [keyData, optionData] = await Promise.all([apiClient.get('/api-keys'), apiClient.get('/api-keys/options')]);
    apiKeyState.keys = keyData.keys || [];
    apiKeyState.providers = optionData.providers || [];
    renderLegacyStatus(keyData.legacy);
    renderApiKeys();
}

async function submitEditor(event) {
    event.preventDefault();
    const payload = {
        name: document.getElementById('apiKeyName').value.trim(),
        provider: document.getElementById('apiKeyProvider').value,
        accountUuid: document.getElementById('apiKeyAccount').value || null
    };
    const result = apiKeyState.editingId
        ? await apiClient.put(`/api-keys/${encodeURIComponent(apiKeyState.editingId)}`, payload)
        : await apiClient.post('/api-keys', payload);
    closeEditor();
    if (result.apiKey) showOneTimeSecret(result.apiKey);
    await loadApiKeys();
}

async function handleListAction(event) {
    const button = event.target.closest('[data-key-action]');
    if (!button) return;
    const key = apiKeyState.keys.find(item => item.id === button.closest('[data-key-id]')?.dataset.keyId);
    if (!key) return;
    if (button.dataset.keyAction === 'edit') return openEditor(key);
    if (button.dataset.keyAction === 'toggle') {
        await apiClient.put(`/api-keys/${encodeURIComponent(key.id)}`, { ...key, enabled: !key.enabled });
    } else if (button.dataset.keyAction === 'reset') {
        if (!confirm(`Reset ${key.name}? The old key will stop working immediately.`)) return;
        showOneTimeSecret((await apiClient.post(`/api-keys/${encodeURIComponent(key.id)}/reset`)).apiKey);
    } else if (button.dataset.keyAction === 'delete') {
        if (!confirm(`Delete ${key.name}? This cannot be undone.`)) return;
        await apiClient.delete(`/api-keys/${encodeURIComponent(key.id)}`);
    }
    await loadApiKeys();
}

export function initApiKeysManager() {
    document.getElementById('createApiKey')?.addEventListener('click', () => openEditor());
    document.getElementById('apiKeyProvider')?.addEventListener('change', () => populateAccountSelect());
    document.getElementById('apiKeyEditorForm')?.addEventListener('submit', event => submitEditor(event).catch(error => showToast(t('common.error'), error.message, 'error')));
    document.getElementById('cancelApiKeyEditor')?.addEventListener('click', closeEditor);
    document.getElementById('apiKeysList')?.addEventListener('click', event => handleListAction(event).catch(error => showToast(t('common.error'), error.message, 'error')));
    document.getElementById('closeApiKeySecret')?.addEventListener('click', closeOneTimeSecret);
    document.getElementById('copyApiKeySecret')?.addEventListener('click', async () => {
        if (await copyToClipboard(document.getElementById('apiKeySecretValue').textContent)) {
            showToast(t('common.success'), t('common.copy.success'), 'success');
        }
    });
}
