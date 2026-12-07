// Multi-platform session switching (9 platforms), Add Account modal, Unified Launcher, and Kill All Launchers.
import {
    escapeHtml,
    hooks,
    isPlainObject,
    isSafeAccountName,
    state,
    tauriInvoke,
    tauriListen,
    textValue,
} from './core.js';
import { getCurrentLang, getDir, t } from './i18n.js';
import { savePlatformAccountsCatalog } from './backup.js';
import { filterAccounts } from './steam.js';
import { askConfirm, askText, clampPopupToViewport, showToast } from './ui.js';

export const PLATFORM_META = {
    epic: { name: 'Epic Games', icon: 'fa-solid fa-e', color: '#313131', iconColor: '#e5e5ea' },
    riot: { name: 'Riot Games', icon: 'fa-solid fa-r', color: '#eb0029' },
    ea: { name: 'EA App', icon: 'fa-solid fa-gamepad', color: '#ff4747' },
    ubisoft: { name: 'Ubisoft Connect', icon: 'fa-solid fa-u', color: '#0070ff' },
    battlenet: { name: 'Battle.net', icon: 'fa-brands fa-battle-net', color: '#00a4e4' },
    rockstar: { name: 'Rockstar Games', icon: 'fa-solid fa-star', color: '#f59e0b' },
    gog: { name: 'GOG Galaxy', icon: 'fa-solid fa-compact-disc', color: '#7e22ce' },
    discord: { name: 'Discord', icon: 'fa-brands fa-discord', color: '#5865F2' },
    discord_canary: { name: 'Discord Canary', icon: 'fa-brands fa-discord', color: '#eab308' },
};

export function launchPlatformApp(platform) {
    return tauriInvoke('launch_platform', { platform }).catch((e) => console.error(e));
}

export function mergePlatformAccountList(platform, diskAccounts) {
    if (!isPlainObject(state.platformAccountsCatalog)) state.platformAccountsCatalog = {};
    const catalog = Array.isArray(state.platformAccountsCatalog[platform]) ? state.platformAccountsCatalog[platform] : [];
    const merged = [...new Set([...catalog, ...diskAccounts])].filter(Boolean);
    state.platformAccountsCatalog[platform] = merged;
    savePlatformAccountsCatalog();
    return merged;
}

export function removeFromPlatformCatalog(platform, accName) {
    if (!Array.isArray(state.platformAccountsCatalog?.[platform])) return;
    state.platformAccountsCatalog[platform] = state.platformAccountsCatalog[platform].filter((n) => n !== accName);
    savePlatformAccountsCatalog();
}

async function getPlatformSessionInfo(platform) {
    const [running, activeState] = await Promise.all([
        tauriInvoke('is_platform_running', { platform }),
        tauriInvoke('get_platform_active_state'),
    ]);
    const lastActive = (activeState && activeState[platform]) || null;
    const activeAccount = running ? lastActive : null;
    return { running, activeAccount, lastActive };
}

function createPlatformAccountCard(platform, accName, meta, hasActiveSession, isCurrent) {
    const safeName = escapeHtml(accName);
    const pickMode = !hasActiveSession;
    let actionHtml;
    let loginHint = '';
    if (isCurrent) {
        actionHtml = `<button class="btn btn-switch disabled" disabled><i class="fa-solid fa-circle-check"></i> ${t('account.logged_in')}</button>`;
    } else if (!hasActiveSession) {
        actionHtml = `<button class="btn btn-login-acc platform-login-btn" data-platform="${platform}" data-account="${safeName}"><i class="fa-solid fa-right-to-bracket"></i> ${t('account.login')}</button>`;
        loginHint = `<p class="card-login-hint">${t('account.login_hint')}</p>`;
    } else {
        actionHtml = `<button class="btn btn-switch-acc platform-switch-btn" data-platform="${platform}" data-account="${safeName}"><i class="fa-solid fa-arrow-right-arrow-left"></i> ${t('account.switch')}</button>`;
    }

    const card = document.createElement('div');
    card.className = `account-card platform-session-card${pickMode ? ' account-card--pick' : ''}${hasActiveSession && !isCurrent ? ' account-card--other' : ''}${isCurrent ? ' active-account' : ''}`;
    card.setAttribute('data-search', `${accName} ${meta.name} ${platform}`.toLowerCase());
    card.innerHTML = `
        <div class="card-header">
            <div class="profile-pic placeholder-pic p-0" style="background: ${meta.color}; color: white;">
                <i class="${meta.icon} platform-card-glyph"></i>
            </div>
            ${isCurrent ? `<div class="account-status">${t('account.logged_in')}</div>` : ''}
        </div>
        <div class="card-body">
            <h3 dir="auto">${safeName}</h3>
            <p class="steam-id" dir="ltr">${meta.name}</p>
            ${loginHint}
        </div>
        <div class="card-actions">
            ${actionHtml}
            <button class="btn-icon platform-dropdown-btn" data-platform="${platform}" data-account="${safeName}">
                <i class="fa-solid fa-ellipsis-vertical"></i>
            </button>
        </div>`;
    return card;
}

function renderPlatformHero(heroEl, platform, meta, sessionInfo, activeAccount) {
    const hasActiveSession = sessionInfo.running && activeAccount;
    heroEl.innerHTML = '';
    const hero = document.createElement('div');
    hero.className = `session-hero ${hasActiveSession ? 'session-hero--active' : 'session-hero--idle'}`;

    if (hasActiveSession) {
        hero.innerHTML = `
            <div class="session-hero-bg"></div>
            <div class="session-hero-content">
                <div class="session-hero-avatar" style="border-color: ${meta.color}; box-shadow: 0 0 0 4px ${meta.color}33;">
                    <i class="${meta.icon} platform-hero-glyph"></i>
                </div>
                <div class="session-hero-info">
                    <span class="session-badge session-badge--online"><span class="pulse-dot"></span> ${t('account.logged_in')}</span>
                    <h2>${escapeHtml(activeAccount)}</h2>
                    <div class="session-hero-meta">
                        <span class="meta-item"><i class="${meta.icon}"></i> ${meta.name}</span>
                        <span class="meta-item">${t('platform.launcher_running')}</span>
                    </div>
                </div>
                <div class="session-hero-actions">
                    <button class="btn btn-primary platform-open-btn" type="button" data-platform="${platform}">
                        <i class="fa-solid fa-arrow-up-right-from-square"></i> ${t('platform.open_launcher')}
                    </button>
                </div>
            </div>`;
    } else {
        const statusLabel = sessionInfo.running ? t('platform.launcher_running') : t('platform.launcher_stopped');
        const accentColor = meta.iconColor || meta.color;
        hero.innerHTML = `
            <div class="session-hero-bg"></div>
            <div class="session-hero-content">
                <div class="session-hero-icon-wrap" style="color: ${accentColor};">
                    <i class="${meta.icon}"></i>
                </div>
                <div class="session-hero-info">
                    <span class="session-badge session-badge--login">${statusLabel}</span>
                    <h2>${t('platform.no_session_title')}</h2>
                    <p class="session-hero-desc">${t('platform.no_session_desc')}</p>
                </div>
                <div class="session-hero-actions">
                    <button class="btn btn-primary platform-open-btn" type="button" data-platform="${platform}">
                        <i class="fa-solid fa-play"></i> ${t('platform.open_launcher')}
                    </button>
                </div>
            </div>`;
    }
    heroEl.appendChild(hero);
    hero.querySelector('.platform-open-btn')?.addEventListener('click', () => launchPlatformApp(platform));
}

function bindPlatformAccountActions(sectionEl) {
    sectionEl.querySelectorAll('.platform-login-btn, .platform-switch-btn').forEach((btn) => {
        btn.addEventListener('click', async function () {
            if (state.isSwitchingPlatform) return;
            const platform = this.getAttribute('data-platform');
            const accName = this.getAttribute('data-account');
            this.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin"></i> ${t('account.switching')}`;
            this.style.pointerEvents = 'none';
            state.isSwitchingPlatform = true;
            try {
                const res = await tauriInvoke('switch_platform_session', { platform, accountName: accName });
                if (res && res.success) {
                    await tauriInvoke('set_platform_active_state', { platform, accountName: accName });
                    if (res.needsNewLogin) {
                        showToast(t('toast.discord_switch_login').replace('{name}', accName), 'info', { duration: 7000 });
                    } else {
                        const waitMsg = platform === 'epic'
                            ? t('toast.epic_opening')
                            : `${t('toast.account_switched')}: ${accName}`;
                        showToast(waitMsg, 'success', { duration: platform === 'epic' ? 5000 : 3500 });
                    }
                    if (!res.launched) launchPlatformApp(platform);
                    const delays = platform === 'epic' ? [3000, 6000, 12000] : [1500, 4000, 8000];
                    for (const ms of delays) {
                        await new Promise((r) => setTimeout(r, ms));
                        await renderPlatformAccountsSections();
                    }
                } else {
                    showToast((res && res.error) || t('toast.account_switch_failed'), 'error');
                }
            } catch (e) {
                showToast(e.message || t('toast.account_switch_failed'), 'error');
            } finally {
                state.isSwitchingPlatform = false;
                await renderPlatformAccountsSections();
            }
        });
    });

    sectionEl.querySelectorAll('.platform-dropdown-btn').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const existing = document.querySelector('.dropdown-popup');
            if (existing) { existing.remove(); return; }

            const platform = btn.getAttribute('data-platform');
            const accName = btn.getAttribute('data-account');
            const btnRect = btn.getBoundingClientRect();
            const popup = document.createElement('div');
            popup.className = 'dropdown-popup';
            popup.dir = getDir();
            popup.innerHTML = `
                <button class="dropdown-item rename-platform-btn" data-platform="${platform}" data-account="${escapeHtml(accName)}">
                    <i class="fa-solid fa-pen"></i> ${t('account.rename')}
                </button>
                <button class="dropdown-item dropdown-item--danger delete-platform-btn" data-platform="${platform}" data-account="${escapeHtml(accName)}">
                    <i class="fa-solid fa-trash"></i> ${t('account.delete')}
                </button>`;
            document.body.appendChild(popup);
            clampPopupToViewport(popup, btnRect, { preferAbove: false });

            popup.querySelector('.rename-platform-btn')?.addEventListener('click', async () => {
                const newName = ((await askText(t('account.rename_prompt'), accName)) || '').trim();
                if (!newName || newName === accName) return;
                if (!isSafeAccountName(newName)) {
                    showToast(t('modal.invalid_name'), 'warning');
                    return;
                }
                const sessions = await tauriInvoke('get_platform_sessions');
                const taken = new Set([
                    ...(state.platformAccountsCatalog?.[platform] || []),
                    ...((sessions && sessions[platform]) || []),
                ]);
                if (taken.has(newName)) {
                    showToast(t('account.rename_exists'), 'warning');
                    return;
                }
                const renamed = await tauriInvoke('rename_platform_session', { platform, oldName: accName, newName });
                if (!renamed || !renamed.success) {
                    showToast((renamed && renamed.error) || t('account.rename_failed'), 'error');
                    return;
                }
                state.platformAccountsCatalog[platform] = (state.platformAccountsCatalog[platform] || []).map((n) => (n === accName ? newName : n));
                savePlatformAccountsCatalog();
                const activeState = await tauriInvoke('get_platform_active_state');
                if (activeState && activeState[platform] === accName) {
                    await tauriInvoke('set_platform_active_state', { platform, accountName: newName });
                }
                popup.remove();
                await hooks.loadSteamAccounts();
                await renderPlatformAccountsSections();
            });

            popup.querySelector('.delete-platform-btn')?.addEventListener('click', async () => {
                popup.remove();
                if (await askConfirm(t('account.delete_confirm'), { danger: true, confirmText: t('account.delete') })) {
                    await tauriInvoke('delete_platform_session', { platform, accountName: accName });
                    removeFromPlatformCatalog(platform, accName);
                    const activeState = await tauriInvoke('get_platform_active_state');
                    if (activeState && activeState[platform] === accName) {
                        await tauriInvoke('set_platform_active_state', { platform, accountName: null });
                    }
                    await hooks.loadSteamAccounts();
                    await renderPlatformAccountsSections();
                }
            });
        });
    });
}

export async function renderPlatformAccountsSections() {
    const container = document.getElementById('platformAccountsContainer');
    if (!container) return;

    try {
        const sessions = await tauriInvoke('get_platform_sessions');
        const builtSections = [];
        const lang = getCurrentLang();

        for (const platform of Object.keys(PLATFORM_META)) {
            const meta = PLATFORM_META[platform];
            const diskAccounts = (sessions && sessions[platform]) || [];
            const accounts = mergePlatformAccountList(platform, diskAccounts);
            if (accounts.length === 0) continue;

            const sessionInfo = await getPlatformSessionInfo(platform);
            const activeAccount = sessionInfo.activeAccount;
            const hasActiveSession = !!(sessionInfo.running && activeAccount);

            const section = document.createElement('section');
            section.className = 'accounts-platform-block platform-section';
            section.dataset.platform = platform;
            const titleIconColor = meta.iconColor || meta.color;
            const isListView = localStorage.getItem('nexus_view_mode') === 'list';
            section.innerHTML = `
                <div class="accounts-platform-title">
                    <i class="${meta.icon}" style="color: ${titleIconColor};"></i>
                    <span>${meta.name}</span>
                    <button type="button" class="btn platform-save-session-btn" data-platform="${platform}">
                        <i class="fa-solid fa-floppy-disk"></i> ${t('platform.save_session_btn')}
                    </button>
                </div>
                <div class="platform-hero-slot"></div>
                <div class="accounts-section-label platform-section-label"></div>
                <div class="accounts-grid platform-accounts-grid${isListView ? ' list-view' : ''}"></div>`;

            const heroSlot = section.querySelector('.platform-hero-slot');
            const labelEl = section.querySelector('.platform-section-label');
            const grid = section.querySelector('.platform-accounts-grid');

            renderPlatformHero(heroSlot, platform, meta, sessionInfo, activeAccount);

            const sorted = [...accounts].sort((a, b) => {
                if (hasActiveSession) {
                    if (a === activeAccount) return -1;
                    if (b === activeAccount) return 1;
                }
                return textValue(a).localeCompare(textValue(b), lang);
            });

            if (labelEl) {
                labelEl.style.display = 'flex';
                labelEl.textContent = hasActiveSession ? t('account.all_accounts') : t('account.choose_account');
            }

            sorted.forEach((accName) => {
                const isCurrent = hasActiveSession && accName === activeAccount;
                grid.appendChild(createPlatformAccountCard(platform, accName, meta, hasActiveSession, isCurrent));
            });

            builtSections.push(section);
            section.querySelector('.platform-save-session-btn')?.addEventListener('click', () => {
                hooks.openAddAccountModal(platform);
            });
            bindPlatformAccountActions(section);
        }

        container.replaceChildren(...builtSections);
        filterAccounts();
        tauriInvoke('refresh_tray_menu').catch(() => {});
    } catch (e) {
        console.error('Error rendering platform accounts:', e);
    }
}

export function initAddAccountModal() {
    hooks.renderPlatformAccountsSections = renderPlatformAccountsSections;

    const addAccountBtn = document.getElementById('addAccountBtn');
    const addAccountModal = document.getElementById('addAccountModal');
    const addAccountModalPanel = document.getElementById('addAccountModalPanel');
    const platformSelectBtns = document.querySelectorAll('.platform-select-btn');
    const steamAddInstructions = document.getElementById('steamAddInstructions');
    const otherAddInstructions = document.getElementById('otherAddInstructions');
    const addAccountNameGroup = document.getElementById('addAccountNameGroup');
    const addModalStepHint = document.getElementById('addModalStepHint');
    const addModalBusyText = document.getElementById('addModalBusyText');
    const otherAccountNameInput = document.getElementById('otherAccountNameInput');
    const saveSessionBtn = document.getElementById('saveSessionBtn');
    const openLauncherFromAddModalBtn = document.getElementById('openLauncherFromAddModalBtn');
    const epicNewLoginBtn = document.getElementById('epicNewLoginBtn');
    const epicNewLoginInstructions = document.getElementById('epicNewLoginInstructions');
    const okAddModalBtn = document.getElementById('okAddModalBtn');
    const cancelAddModalBtn = document.getElementById('cancelAddModalBtn');

    let selectedAddPlatform = 'epic';
    let isSavingPlatformSession = false;

    const generateAutoName = (platform) => {
        const base = PLATFORM_META?.[platform]?.name || platform;
        const existing = Array.isArray(state.platformAccountsCatalog?.[platform]) ? state.platformAccountsCatalog[platform] : [];
        let i = 1;
        while (existing.includes(`${base} ${i}`)) i++;
        return `${base} ${i}`;
    };

    const resetSaveSessionUi = () => {
        isSavingPlatformSession = false;
        if (saveSessionBtn) {
            saveSessionBtn.disabled = false;
            saveSessionBtn.innerHTML = `<i class="fa-solid fa-floppy-disk"></i> <span>${t('modal.save_session')}</span>`;
        }
        addAccountModalPanel?.classList.remove('add-account-modal--busy');
        if (addModalBusyText) addModalBusyText.style.display = 'none';
        if (otherAccountNameInput) {
            otherAccountNameInput.disabled = false;
            otherAccountNameInput.readOnly = false;
        }
    };

    const setAddModalPlatform = (plat) => {
        selectedAddPlatform = plat;
        platformSelectBtns.forEach((b) => {
            b.classList.toggle('active', b.getAttribute('data-plat') === plat);
        });
        const isSteam = plat === 'steam';
        if (steamAddInstructions) steamAddInstructions.style.display = isSteam ? 'block' : 'none';
        if (otherAddInstructions) otherAddInstructions.style.display = isSteam ? 'none' : 'block';
        if (addAccountNameGroup) addAccountNameGroup.style.display = isSteam ? 'none' : 'block';
        if (addModalStepHint) addModalStepHint.style.display = isSteam ? 'none' : 'block';
        if (saveSessionBtn) saveSessionBtn.style.display = isSteam ? 'none' : 'inline-flex';
        if (openLauncherFromAddModalBtn) openLauncherFromAddModalBtn.style.display = isSteam ? 'none' : 'inline-flex';
        if (epicNewLoginBtn) epicNewLoginBtn.style.display = isSteam ? 'none' : 'inline-flex';
        if (epicNewLoginInstructions) epicNewLoginInstructions.style.display = isSteam ? 'none' : 'block';
        if (okAddModalBtn) okAddModalBtn.style.display = isSteam ? 'inline-flex' : 'none';
        if (!isSteam && otherAccountNameInput) {
            setTimeout(() => {
                otherAccountNameInput.focus();
                otherAccountNameInput.select();
            }, 80);
        }
    };

    const openAddAccountModal = (plat = 'epic') => {
        if (!addAccountModal) return;
        document.getElementById('notesModalOverlay')?.remove();
        document.getElementById('gameInfoOverlay')?.remove();
        addAccountModal.style.zIndex = '100000';
        resetSaveSessionUi();
        setAddModalPlatform(plat);
        addAccountModal.classList.add('active');
    };

    const closeAddAccountModal = () => {
        if (isSavingPlatformSession) return;
        addAccountModal?.classList.remove('active');
        resetSaveSessionUi();
    };

    hooks.openAddAccountModal = openAddAccountModal;
    hooks.closeAddAccountModal = closeAddAccountModal;

    addAccountBtn?.addEventListener('click', () => openAddAccountModal('epic'));
    addAccountModal?.addEventListener('click', (e) => { if (e.target === addAccountModal) closeAddAccountModal(); });
    addAccountModalPanel?.addEventListener('click', (e) => e.stopPropagation());
    cancelAddModalBtn?.addEventListener('click', closeAddAccountModal);
    okAddModalBtn?.addEventListener('click', closeAddAccountModal);
    document.querySelectorAll('#addAccountModal .close-modal').forEach((btn) => btn.addEventListener('click', closeAddAccountModal));

    openLauncherFromAddModalBtn?.addEventListener('click', () => {
        launchPlatformApp(selectedAddPlatform);
        showToast(t('modal.open_launcher_hint'), 'info', { duration: 3500 });
        setTimeout(() => otherAccountNameInput?.focus(), 200);
    });

    epicNewLoginBtn?.addEventListener('click', async () => {
        if (isSavingPlatformSession || selectedAddPlatform === 'steam') return;
        const origHtml = epicNewLoginBtn.innerHTML;
        epicNewLoginBtn.disabled = true;
        epicNewLoginBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${t('common.loading')}`;
        if (addModalBusyText) {
            addModalBusyText.style.display = 'block';
            addModalBusyText.textContent = t('modal.epic_new_login_working');
        }
        try {
            const res = await tauriInvoke('platform_prepare_new_account', { platform: selectedAddPlatform });
            if (res && res.success) {
                showToast(t('modal.epic_new_login_done'), 'info', { duration: 7000 });
            } else {
                showToast((res && res.error) || t('modal.epic_new_login_failed'), 'error');
            }
        } catch (e) {
            showToast(e.message || t('modal.epic_new_login_failed'), 'error');
        } finally {
            epicNewLoginBtn.disabled = false;
            epicNewLoginBtn.innerHTML = origHtml;
            if (addModalBusyText) addModalBusyText.style.display = 'none';
            setTimeout(() => otherAccountNameInput?.focus(), 200);
        }
    });

    platformSelectBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            const plat = btn.getAttribute('data-plat');
            setAddModalPlatform(plat);
            if (plat !== 'steam' && otherAccountNameInput && !otherAccountNameInput.value.trim()) {
                otherAccountNameInput.value = '';
            }
        });
    });

    tauriListen('platform-session-progress', (_e, data) => {
        if (!addModalBusyText || !data) return;
        addModalBusyText.style.display = 'block';
        addModalBusyText.textContent = t('modal.saving_session');
    });

    saveSessionBtn?.addEventListener('click', async () => {
        if (isSavingPlatformSession) return;
        let accName = (otherAccountNameInput?.value || '').trim();
        if (!accName) {
            accName = generateAutoName(selectedAddPlatform);
            if (otherAccountNameInput) otherAccountNameInput.value = accName;
        }
        if (!isSafeAccountName(accName)) {
            showToast(t('modal.invalid_name'), 'warning');
            return;
        }

        isSavingPlatformSession = true;
        saveSessionBtn.disabled = true;
        saveSessionBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${t('common.loading')}`;
        addAccountModalPanel?.classList.add('add-account-modal--busy');
        if (addModalBusyText) {
            addModalBusyText.style.display = 'block';
            addModalBusyText.textContent = t('modal.saving_session');
        }

        let saved = false;
        try {
            const res = await tauriInvoke('save_platform_session', { platform: selectedAddPlatform, accountName: accName });
            if (res && res.success) {
                mergePlatformAccountList(selectedAddPlatform, [accName]);
                if (res.needsNewLogin) {
                    showToast(t('toast.discord_new_login').replace('{name}', accName), 'info', { duration: 7000 });
                } else {
                    const saveMsg = selectedAddPlatform === 'epic' ? t('platform.epic_save_hint') : t('toast.session_saved');
                    showToast(saveMsg, 'success', { duration: selectedAddPlatform === 'epic' ? 6000 : 3500 });
                }
                saved = true;
                await hooks.loadSteamAccounts();
                await renderPlatformAccountsSections();
            } else {
                showToast((res && res.error) || t('common.error'), 'error');
            }
        } catch (e) {
            showToast(e.message, 'error');
        } finally {
            resetSaveSessionUi();
        }
        if (saved) closeAddAccountModal();
    });
}

export function initUnifiedLauncher() {
    document.querySelectorAll('.launch-platform-btn').forEach((btn) => {
        const launchLabel = btn.getAttribute('data-i18n-label') ? t(btn.getAttribute('data-i18n-label')) : t('launcher.launch');
        btn.setAttribute('data-launch-label', launchLabel);
        btn.textContent = launchLabel;
        btn.addEventListener('click', () => {
            const platform = btn.getAttribute('data-platform');
            btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${t('launcher.launching')}`;
            launchPlatformApp(platform);
            setTimeout(() => {
                btn.innerHTML = btn.getAttribute('data-launch-label') || t('launcher.launch');
            }, 2000);
        });
    });
}

export function initKillAllLaunchers() {
    const formatMsg = (res) => {
        const closed = Array.isArray(res?.closedLaunchers) ? res.closedLaunchers : [];
        if (closed.length === 0) return { text: t('header.kill_launchers_none'), type: 'info' };
        const names = closed.join(', ');
        const freed = Number(res?.freedMB || 0);
        const tpl = freed > 0 ? t('header.kill_launchers_freed') : t('header.kill_launchers_done');
        return {
            text: tpl.replace('{count}', String(closed.length)).replace('{names}', names).replace('{freed}', String(freed)),
            type: 'success',
        };
    };

    const killBtn = document.getElementById('killAllLaunchersBtn');
    killBtn?.addEventListener('click', async () => {
        const ok = await askConfirm(t('header.kill_launchers_confirm'), {
            title: t('header.kill_launchers'),
            confirmText: t('header.kill_launchers'),
            danger: true,
        });
        if (!ok) return;
        const origHtml = killBtn.innerHTML;
        killBtn.disabled = true;
        killBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>${escapeHtml(t('header.kill_launchers_working'))}</span>`;
        try {
            const res = await tauriInvoke('kill_all_launchers');
            const { text, type } = formatMsg(res);
            showToast(text, type, { title: t('header.kill_launchers'), duration: 5000 });
            await hooks.checkSteamStatus();
            await hooks.loadSteamAccounts();
            await renderPlatformAccountsSections();
            tauriInvoke('refresh_tray_menu').catch(() => {});
        } catch (e) {
            showToast(e.message || t('common.error'), 'error');
        } finally {
            killBtn.innerHTML = origHtml;
            killBtn.disabled = false;
        }
    });

    tauriListen('tray-launchers-killed', async (_e, res) => {
        if (!res) return;
        const { text, type } = formatMsg(res);
        showToast(text, type, { title: t('header.kill_launchers'), duration: 4500 });
        await hooks.checkSteamStatus();
        await hooks.loadSteamAccounts();
        await renderPlatformAccountsSections();
    });
}
