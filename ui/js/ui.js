// Shared UI primitives: Toast notifications, dark confirm/prompt dialogs, toggle helper, Escape handler.
import { escapeHtml, hooks, textValue } from './core.js';
import { t } from './i18n.js';

export function updateToggleButton(btn, isEnabled) {
    if (!btn) return;
    if (isEnabled) {
        btn.innerHTML = `<i class="fa-solid fa-toggle-on"></i> <span data-i18n="settings.enabled">${t('settings.enabled')}</span>`;
        btn.classList.add('active-acc-btn');
    } else {
        btn.innerHTML = `<i class="fa-solid fa-toggle-off"></i> <span data-i18n="settings.disabled">${t('settings.disabled')}</span>`;
        btn.classList.remove('active-acc-btn');
    }
}

export function showToast(message, type = 'info', options = {}) {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const { title = '', duration = 3500, icon = null } = options;
    const iconMap = {
        success: 'fa-circle-check',
        error: 'fa-circle-exclamation',
        warning: 'fa-triangle-exclamation',
        info: 'fa-circle-info',
    };
    const rawIcon = textValue(icon || iconMap[type] || iconMap.info);
    const iconClass = /^[\w\-\s]+$/.test(rawIcon) ? rawIcon : 'fa-circle-info';

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `
        <div class="toast-icon"><i class="fa-solid ${iconClass}"></i></div>
        <div class="toast-content">
            ${title ? `<div class="toast-title">${escapeHtml(title)}</div>` : ''}
            <div class="toast-message">${escapeHtml(message)}</div>
        </div>
        <button class="toast-close" aria-label="close"><i class="fa-solid fa-xmark"></i></button>
    `;
    container.appendChild(toast);

    const removeToast = () => {
        toast.classList.add('toast-hide');
        setTimeout(() => toast.remove(), 250);
    };
    toast.querySelector('.toast-close')?.addEventListener('click', removeToast);
    if (duration > 0) setTimeout(removeToast, duration);
    return toast;
}

export function askConfirm(message, { title = '', confirmText = '', danger = false } = {}) {
    return new Promise((resolve) => {
        document.getElementById('askConfirmOverlay')?.remove();
        const overlay = document.createElement('div');
        overlay.id = 'askConfirmOverlay';
        overlay.className = 'modal-overlay active';
        overlay.style.zIndex = '100002';
        const heading = title || t('modal.confirm');
        const okLabel = confirmText || t('modal.confirm');
        const iconClass = danger ? 'fa-triangle-exclamation' : 'fa-circle-question';
        const btnClass = danger ? 'btn btn-danger' : 'btn btn-primary';
        overlay.innerHTML = `
            <div class="modal modal-sm" role="dialog" aria-modal="true">
                <div class="confirm-modal-header">
                    <div class="confirm-modal-icon${danger ? ' confirm-modal-icon--danger' : ''}">
                        <i class="fa-solid ${iconClass}"></i>
                    </div>
                    <h2 class="confirm-modal-title">${escapeHtml(heading)}</h2>
                </div>
                <p class="confirm-modal-message">${escapeHtml(message)}</p>
                <div class="modal-actions">
                    <button class="btn" id="askConfirmCancel" type="button">${escapeHtml(t('modal.close'))}</button>
                    <button class="${btnClass}" id="askConfirmOk" type="button">${escapeHtml(okLabel)}</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        const finish = (value) => {
            document.removeEventListener('keydown', onKey, true);
            overlay.remove();
            resolve(value);
        };
        const onKey = (e) => {
            if (e.key === 'Escape') {
                e.stopImmediatePropagation();
                finish(false);
            }
        };
        document.addEventListener('keydown', onKey, true);
        overlay.querySelector('#askConfirmOk')?.addEventListener('click', () => finish(true));
        overlay.querySelector('#askConfirmCancel')?.addEventListener('click', () => finish(false));
        overlay.addEventListener('click', (e) => { if (e.target === overlay) finish(false); });
        setTimeout(() => overlay.querySelector('#askConfirmOk')?.focus(), 40);
    });
}

export function askText(message, defaultValue = '') {
    return new Promise((resolve) => {
        document.getElementById('askTextOverlay')?.remove();
        const overlay = document.createElement('div');
        overlay.id = 'askTextOverlay';
        overlay.className = 'modal-overlay active';
        overlay.style.zIndex = '100001';
        overlay.innerHTML = `
            <div class="modal modal-xs" role="dialog" aria-modal="true">
                <h2>${escapeHtml(message)}</h2>
                <div class="form-group">
                    <input type="text" id="askTextInput" autocomplete="off" spellcheck="false" value="${escapeHtml(defaultValue)}">
                </div>
                <div class="modal-actions">
                    <button class="btn" id="askTextCancel" type="button">${escapeHtml(t('modal.close'))}</button>
                    <button class="btn btn-primary" id="askTextOk" type="button">${escapeHtml(t('modal.ok'))}</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        const input = overlay.querySelector('#askTextInput');
        const finish = (value) => {
            document.removeEventListener('keydown', onKey, true);
            overlay.remove();
            resolve(value);
        };
        const onKey = (e) => {
            if (e.key === 'Escape') {
                e.stopImmediatePropagation();
                finish(null);
            }
        };
        document.addEventListener('keydown', onKey, true);
        overlay.querySelector('#askTextOk')?.addEventListener('click', () => finish(input.value));
        overlay.querySelector('#askTextCancel')?.addEventListener('click', () => finish(null));
        overlay.addEventListener('click', (e) => { if (e.target === overlay) finish(null); });
        input?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') finish(input.value);
        });
        setTimeout(() => { input?.focus(); input?.select(); }, 50);
    });
}

// Clamps any fixed floating popup (dropdown / assign menu) inside all 4 viewport edges (RTL & LTR safe).
export function clampPopupToViewport(popup, anchorRect, { preferAbove = false, gap = 6 } = {}) {
    requestAnimationFrame(() => {
        const rect = popup.getBoundingClientRect();
        const pad = 8;
        let top = preferAbove ? anchorRect.top - rect.height - gap : anchorRect.bottom + gap;
        if (preferAbove && top < pad) {
            top = anchorRect.bottom + gap;
        } else if (!preferAbove && top + rect.height > window.innerHeight - pad) {
            top = anchorRect.top - rect.height - gap;
        }
        top = Math.max(pad, Math.min(top, window.innerHeight - rect.height - pad));

        let left = anchorRect.left;
        if (left + rect.width > window.innerWidth - pad) {
            left = anchorRect.right - rect.width;
        }
        left = Math.max(pad, Math.min(left, window.innerWidth - rect.width - pad));

        popup.style.top = `${Math.round(top)}px`;
        popup.style.left = `${Math.round(left)}px`;
        popup.style.transform = 'none';
    });
}

// Closes any open popup or modal cleanly when Escape is pressed.
export function initGlobalEscapeHandler() {
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if (document.getElementById('askConfirmOverlay') || document.getElementById('askTextOverlay')) return;

        const popup = document.querySelector('.dropdown-popup, .assign-popup');
        if (popup) {
            popup.remove();
            return;
        }
        const notesOverlay = document.getElementById('notesModalOverlay');
        if (notesOverlay) {
            notesOverlay.remove();
            return;
        }
        const gameInfoOverlay = document.getElementById('gameInfoOverlay');
        if (gameInfoOverlay) {
            gameInfoOverlay.remove();
            return;
        }
        const addModal = document.getElementById('addAccountModal');
        if (addModal?.classList.contains('active')) {
            hooks.closeAddAccountModal();
        }
    });
}

// Catches unhandled async rejections & runtime errors so failures never vanish silently.
export function initGlobalErrorHandlers() {
    let lastErrorToastAt = 0;
    const reportRuntimeError = (rawMsg) => {
        const msg = textValue(rawMsg).trim();
        if (/ResizeObserver loop/i.test(msg)) return;
        const now = Date.now();
        if (now - lastErrorToastAt < 4000) return;
        lastErrorToastAt = now;
        const display = msg && msg.length <= 160 ? msg : t('common.unexpected_error');
        showToast(display, 'error', { title: t('common.error'), duration: 4500 });
    };

    window.addEventListener('unhandledrejection', (event) => {
        const reason = event.reason;
        const msg = reason instanceof Error ? reason.message : (reason && reason.message) || String(reason || '');
        console.error('[UnhandledRejection]', reason);
        reportRuntimeError(msg);
    });

    window.addEventListener('error', (event) => {
        if (event.target && event.target !== window) return;
        console.error('[RuntimeError]', event.error || event.message);
        reportRuntimeError(event.message || event.error?.message);
    });
}
