// Steam account catalog, VDF switching, ownership map, notes modal, search filter, and status indicator.
import {
    asPlainObject,
    escapeHtml,
    hooks,
    normalizeSteamUsers,
    state,
    tauriInvoke,
    textValue,
} from './core.js';
import { getCurrentLang, getDir, t } from './i18n.js';
import { saveAccountNotes, saveSteamAccountsCatalog } from './backup.js';
import { askConfirm, clampPopupToViewport, showToast } from './ui.js';

let accountsRenderSeq = 0;
let dropdownCloseHandler = null;

export function filterAccounts() {
    const input = document.getElementById('accountSearchInput');
    const query = (input ? input.value : '').trim().toLowerCase();
    const steamBlock = document.getElementById('steamAccountsBlock');
    const steamCards = document.querySelectorAll('#accountsGrid .account-card');
    let totalVisible = 0;

    let steamVisible = 0;
    steamCards.forEach((card) => {
        const hay = (card.getAttribute('data-search') || card.innerText || '').toLowerCase();
        const match = !query || hay.includes(query);
        card.style.display = match ? '' : 'none';
        if (match) steamVisible++;
    });
    if (steamBlock) {
        steamBlock.style.display = (!query || steamVisible > 0) ? '' : 'none';
    }
    totalVisible += steamVisible;

    document.querySelectorAll('#platformAccountsContainer .platform-section').forEach((sec) => {
        const cards = sec.querySelectorAll('.platform-session-card');
        let secVisible = 0;
        cards.forEach((card) => {
            const hay = (card.getAttribute('data-search') || card.innerText || '').toLowerCase();
            const match = !query || hay.includes(query);
            card.style.display = match ? '' : 'none';
            if (match) secVisible++;
        });
        sec.style.display = (!query || secVisible > 0) ? '' : 'none';
        totalVisible += secVisible;
    });

    const emptyEl = document.getElementById('accountsSearchEmpty');
    if (emptyEl) {
        emptyEl.style.display = (query && totalVisible === 0) ? 'flex' : 'none';
    }
}

export async function getCurrentSteamAccount() {
    try {
        return await tauriInvoke('get_current_steam_account');
    } catch (_) {
        return null;
    }
}

function findAccountNameInUsers(users, accountName) {
    if (!accountName) return null;
    const target = textValue(accountName).toLowerCase();
    for (const steamId of Object.keys(users)) {
        const name = textValue(users[steamId] && users[steamId].AccountName);
        if (name && name.toLowerCase() === target) return name;
    }
    return null;
}

async function getActiveSteamSession(users) {
    const steamRunning = await tauriInvoke('is_process_running', { processName: 'steam.exe' });
    if (!steamRunning) {
        return { active: false, accountName: null, steamRunning: false, personaName: null };
    }

    let accountName = findAccountNameInUsers(users, await getCurrentSteamAccount());
    if (!accountName) {
        for (const steamId of Object.keys(users)) {
            if (textValue(users[steamId].MostRecent) === '1') {
                accountName = users[steamId].AccountName;
                break;
            }
        }
    }

    let personaName = null;
    if (accountName) {
        for (const steamId of Object.keys(users)) {
            if (users[steamId].AccountName === accountName) {
                personaName = users[steamId].PersonaName || accountName;
                break;
            }
        }
    }

    return { active: !!accountName, accountName, personaName, steamRunning: true };
}

export async function buildGameOwnershipMap() {
    const idsKey = Object.keys(state.loginUsers || {}).sort().join(',');
    const cacheKey = `${state.steamPath || ''}|${idsKey}`;
    if (cacheKey === state.ownershipMapCacheKey) return;

    state.gameOwnershipMap = {};
    state.accountStats = {};
    if (!state.steamPath || Object.keys(state.loginUsers).length === 0) return;

    const idToAccount = {};
    for (const steamId of Object.keys(state.loginUsers)) {
        if (state.loginUsers[steamId] && state.loginUsers[steamId].AccountName) {
            idToAccount[steamId] = state.loginUsers[steamId].AccountName;
        }
    }

    try {
        const res = await tauriInvoke('build_game_ownership_map', { idToAccount });
        if (res && typeof res === 'object') {
            state.gameOwnershipMap = asPlainObject(res.ownershipMap);
            state.accountStats = asPlainObject(res.accountStats);
        }
    } catch (e) {
        console.error('[Ownership Map] Rust scan failed:', e);
    }
    state.ownershipMapCacheKey = cacheKey;
}

export function resolveGameAccount(gameId, ownerId) {
    if (state.gameAccounts[gameId]) return state.gameAccounts[gameId];

    if (ownerId && ownerId !== '0' && ownerId !== 'null' && ownerId !== '') {
        if (state.loginUsers[ownerId]) return state.loginUsers[ownerId].AccountName;
        try {
            const steamId64 = BigInt(ownerId) > BigInt('76561197960265728')
                ? ownerId
                : (BigInt(ownerId) + BigInt('76561197960265728')).toString();
            if (state.loginUsers[steamId64]) return state.loginUsers[steamId64].AccountName;
        } catch (_) {}
    }

    return state.gameOwnershipMap[gameId] || null;
}

function persistCatalogFromUsers(users) {
    let changed = false;
    for (const steamId of Object.keys(users)) {
        const u = users[steamId];
        if (!u || !u.AccountName) continue;
        if (!state.steamAccountsCatalog[steamId]) {
            state.steamAccountsCatalog[steamId] = {};
            changed = true;
        }
        const prev = JSON.stringify(state.steamAccountsCatalog[steamId]);
        const accountName = textValue(u.AccountName).trim();
        state.steamAccountsCatalog[steamId] = {
            ...state.steamAccountsCatalog[steamId],
            AccountName: accountName,
            PersonaName: textValue(u.PersonaName).trim() || state.steamAccountsCatalog[steamId].PersonaName || accountName,
            MostRecent: u.MostRecent,
            RememberPassword: u.RememberPassword,
            AllowAutoLogin: u.AllowAutoLogin,
        };
        if (JSON.stringify(state.steamAccountsCatalog[steamId]) !== prev) changed = true;
    }
    if (changed) saveSteamAccountsCatalog();
}

function buildDisplayUsers(freshUsers) {
    persistCatalogFromUsers(freshUsers);
    const display = JSON.parse(JSON.stringify(state.steamAccountsCatalog));
    for (const steamId of Object.keys(freshUsers)) {
        display[steamId] = { ...display[steamId], ...freshUsers[steamId] };
    }
    if (Object.keys(display).length === 0 && Object.keys(freshUsers).length > 0) {
        return { ...freshUsers };
    }
    return display;
}

function snapshotSteamAccountsBeforeSwitch() {
    persistCatalogFromUsers(state.loginUsers);
    hooks.runAutoBackup({ includeSteam: false }).catch(() => {});
}

async function reloadAccountsAfterSwitch() {
    try {
        for (const ms of [1500, 4000, 8000, 12000]) {
            await new Promise((r) => setTimeout(r, ms));
            await loadSteamAccounts();
            await hooks.renderPlatformAccountsSections();
        }
    } finally {
        state.isSwitchingAccount = false;
    }
}

export async function loadSteamAccounts() {
    state.steamPath = await tauriInvoke('get_steam_path');
    const accountsGrid = document.getElementById('accountsGrid');
    if (!state.steamPath) {
        if (accountsGrid) accountsGrid.innerHTML = `<div class="info-box"><p>${t('steam.path_not_found')}</p></div>`;
        return;
    }

    let freshUsers = {};
    try {
        freshUsers = normalizeSteamUsers(await tauriInvoke('load_steam_vdf_users'));
    } catch (error) {
        console.error('Error reading loginusers.vdf:', error);
    }

    state.loginUsers = buildDisplayUsers(freshUsers);
    try {
        state.steamAvatars = asPlainObject(
            await tauriInvoke('get_steam_avatars', { steamIds: Object.keys(state.loginUsers) })
        );
    } catch (_) {
        state.steamAvatars = {};
    }
    await renderAccountsGrid(state.loginUsers);
}

function getAccountAvatarHtml(steamId, personaName) {
    const initial = (textValue(personaName) || '?').charAt(0).toUpperCase();
    const dataUrl = state.steamAvatars[steamId];
    if (dataUrl && typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
        return `<img src="${dataUrl}" alt="">`;
    }
    return `<span>${escapeHtml(initial)}</span>`;
}

function renderSessionHero(heroEl, session, users, hasActiveSession, accountCount = 0) {
    if (!heroEl) return;

    if (hasActiveSession) {
        let activeSteamId = null;
        let activeUser = null;
        for (const steamId of Object.keys(users)) {
            if (users[steamId].AccountName === session.accountName) {
                activeSteamId = steamId;
                activeUser = users[steamId];
                break;
            }
        }
        if (!activeUser) return;

        const personaName = activeUser.PersonaName || activeUser.AccountName;
        const stats = state.accountStats[activeSteamId] || { gameCount: 0, walletBalance: null };
        const avatarHtml = getAccountAvatarHtml(activeSteamId, personaName);
        let walletLine = '';
        const walletCents = parseInt(stats.walletBalance, 10);
        if (!Number.isNaN(walletCents)) {
            walletLine = `<span class="meta-item"><i class="fa-solid fa-wallet"></i> ${(walletCents / 100).toFixed(2)}</span>`;
        }

        heroEl.innerHTML = `
            <div class="session-hero session-hero--active">
                <div class="session-hero-bg"></div>
                <div class="session-hero-content">
                    <div class="session-hero-avatar">${avatarHtml}</div>
                    <div class="session-hero-info">
                        <span class="session-badge session-badge--online"><span class="pulse-dot"></span> ${t('account.logged_in')}</span>
                        <h2>${escapeHtml(personaName)}</h2>
                        <div class="session-hero-meta">
                            <span class="meta-item"><i class="fa-solid fa-user"></i> ${escapeHtml(activeUser.AccountName)}</span>
                            <span class="meta-item"><i class="fa-solid fa-gamepad"></i> ${stats.gameCount} ${t('account.games_owned')}</span>
                            ${walletLine}
                            <span class="meta-item"><i class="fa-brands fa-steam"></i> ${t('steam.steam_online')}</span>
                        </div>
                    </div>
                    <div class="session-hero-actions">
                        <button class="btn btn-primary" id="openSteamProfileBtn" type="button">
                            <i class="fa-solid fa-arrow-up-right-from-square"></i> ${t('account.open_profile')}
                        </button>
                    </div>
                </div>
            </div>`;
        document.getElementById('openSteamProfileBtn')?.addEventListener('click', () => {
            const profileId = textValue(activeSteamId).replace(/[^\d]/g, '');
            if (profileId) tauriInvoke('open_external', { url: `https://steamcommunity.com/profiles/${profileId}/` });
        });
        return;
    }

    const steamStatus = session.steamRunning ? t('steam.steam_online') : t('steam.steam_offline');
    const badgeClass = session.steamRunning ? 'session-badge--login' : 'session-badge--offline';
    const compactClass = accountCount > 0 ? ' session-hero--compact' : '';
    const idleDesc = accountCount > 0
        ? t('steam.offline_pick_account').replace('{n}', String(accountCount))
        : t('steam.no_session_desc');
    const ctaHtml = accountCount > 0
        ? `<button class="btn btn-primary" id="scrollToAccountsBtn" type="button"><i class="fa-solid fa-arrow-down"></i> ${t('steam.show_accounts')}</button>`
        : `<button class="btn btn-primary" id="openSteamLoginBtn" type="button"><i class="fa-brands fa-steam"></i> ${t('steam.open_steam_login')}</button>`;

    heroEl.innerHTML = `
        <div class="session-hero session-hero--idle${compactClass}">
            <div class="session-hero-bg"></div>
            <div class="session-hero-content">
                <div class="session-hero-icon-wrap"><i class="fa-brands fa-steam"></i></div>
                <div class="session-hero-info">
                    <span class="session-badge ${badgeClass}">${steamStatus}</span>
                    <h2>${t('steam.no_session_title')}</h2>
                    <p class="session-hero-desc">${idleDesc}</p>
                </div>
                <div class="session-hero-actions">${ctaHtml}</div>
            </div>
        </div>`;
    document.getElementById('openSteamLoginBtn')?.addEventListener('click', () => tauriInvoke('launch_platform', { platform: 'steam' }));
    document.getElementById('scrollToAccountsBtn')?.addEventListener('click', () => {
        const label = document.getElementById('accountsSectionLabel');
        const target = label && label.style.display !== 'none' ? label : document.getElementById('accountsGrid');
        target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
}

function createAccountCard(steamId, user, { hasActiveSession, isCurrent, pickMode }) {
    const personaName = user.PersonaName || user.AccountName;
    const safePersona = escapeHtml(personaName);
    const safeAccount = escapeHtml(user.AccountName);
    const safeSteamId = escapeHtml(steamId);
    const stats = state.accountStats[steamId] || { gameCount: 0, walletBalance: null };
    const noteText = state.accountNotes[steamId];
    const hasNotes = typeof noteText === 'string' && noteText.trim().length > 0;
    const avatarHtml = getAccountAvatarHtml(steamId, personaName);

    let walletHtml = '';
    const walletCents = parseInt(stats.walletBalance, 10);
    if (!Number.isNaN(walletCents)) {
        walletHtml = `<span class="stat-pill" title="${t('account.wallet_balance')}"><i class="fa-solid fa-wallet"></i> ${(walletCents / 100).toFixed(2)}</span>`;
    }

    let actionHtml;
    let loginHint = '';
    if (isCurrent) {
        actionHtml = `<button class="btn btn-switch disabled" disabled><i class="fa-solid fa-circle-check"></i> ${t('account.logged_in')}</button>`;
    } else if (!hasActiveSession) {
        actionHtml = `<button class="btn btn-login-acc login-acc-btn" data-account="${safeAccount}"><i class="fa-solid fa-right-to-bracket"></i> ${t('account.login')}</button>`;
        loginHint = `<p class="card-login-hint">${t('account.login_hint')}</p>`;
    } else {
        actionHtml = `<button class="btn btn-switch-acc switch-acc-btn" data-account="${safeAccount}"><i class="fa-solid fa-arrow-right-arrow-left"></i> ${t('account.switch')}</button>`;
    }

    const card = document.createElement('div');
    card.className = `account-card${pickMode ? ' account-card--pick' : ''}${hasActiveSession && !isCurrent ? ' account-card--other' : ''}${isCurrent ? ' active-account' : ''}`;
    card.setAttribute('data-search', `${personaName} ${user.AccountName} ${steamId} steam ${noteText || ''}`.toLowerCase());

    card.innerHTML = `
        <div class="card-header">
            <div class="profile-pic placeholder-pic p-0">${avatarHtml}</div>
            <button class="btn-icon notes-btn${hasNotes ? ' has-notes' : ''}" data-steamid="${safeSteamId}" data-persona="${safePersona}" title="${t('account.notes')}">
                <i class="fa-solid ${hasNotes ? 'fa-note-sticky' : 'fa-pen-to-square'}"></i>
            </button>
        </div>
        <div class="card-body">
            <h3 dir="auto">${safePersona}</h3>
            <p class="steam-id" dir="ltr">${safeAccount}</p>
            <div class="card-stats">
                <span class="stat-pill"><i class="fa-solid fa-gamepad"></i> ${stats.gameCount} ${t('account.games_owned')}</span>
                ${walletHtml}
            </div>
            ${loginHint}
        </div>
        <div class="card-actions">
            ${actionHtml}
            <button class="btn-icon dropdown-toggle" data-steamid="${safeSteamId}">
                <i class="fa-solid fa-ellipsis-vertical"></i>
            </button>
        </div>`;
    return card;
}

export async function renderAccountsGrid(users) {
    const renderSeq = ++accountsRenderSeq;
    const grid = document.getElementById('accountsGrid');
    if (!grid) return;
    const heroEl = document.getElementById('accountsHero');
    const sectionLabel = document.getElementById('accountsSectionLabel');
    const headerDesc = document.querySelector('.header-text p');

    grid.innerHTML = '';
    if (heroEl) heroEl.innerHTML = '';
    if (sectionLabel) sectionLabel.style.display = 'none';
    grid.classList.add('accounts-grid--with-hero');

    await buildGameOwnershipMap();
    if (renderSeq !== accountsRenderSeq) return;

    const steamIds = Object.keys(users);
    if (steamIds.length === 0) {
        if (heroEl) {
            heroEl.innerHTML = `
                <div class="session-hero session-hero--idle">
                    <div class="session-hero-bg"></div>
                    <div class="session-hero-content">
                        <div class="session-hero-icon-wrap"><i class="fa-brands fa-steam"></i></div>
                        <div class="session-hero-info">
                            <h2>${t('steam.no_accounts')}</h2>
                            <p class="session-hero-desc">${t('steam.no_session_desc')}</p>
                        </div>
                        <div class="session-hero-actions">
                            <button class="btn btn-primary" id="openSteamLoginBtn" type="button"><i class="fa-brands fa-steam"></i> ${t('steam.open_steam_login')}</button>
                        </div>
                    </div>
                </div>`;
            document.getElementById('openSteamLoginBtn')?.addEventListener('click', () => tauriInvoke('launch_platform', { platform: 'steam' }));
        }
        if (headerDesc && document.getElementById('view-accounts')?.classList.contains('active')) {
            headerDesc.textContent = t('steam.no_session_desc');
        }
        return;
    }

    const session = await getActiveSteamSession(users);
    if (renderSeq !== accountsRenderSeq) return;
    const hasActiveSession = session.active && session.accountName;

    renderSessionHero(heroEl, session, users, hasActiveSession, steamIds.length);
    if (headerDesc && document.getElementById('view-accounts')?.classList.contains('active')) {
        headerDesc.textContent = hasActiveSession ? t('steam.session_active_desc') : t('steam.no_session_desc');
    }

    const lang = getCurrentLang();
    const sortedIds = [...steamIds].sort((a, b) => {
        const nameA = textValue(users[a] && users[a].AccountName);
        const nameB = textValue(users[b] && users[b].AccountName);
        if (hasActiveSession) {
            if (nameA === session.accountName) return -1;
            if (nameB === session.accountName) return 1;
        }
        const labelA = textValue((users[a] && users[a].PersonaName) || nameA);
        const labelB = textValue((users[b] && users[b].PersonaName) || nameB);
        return labelA.localeCompare(labelB, lang);
    });

    const otherCount = hasActiveSession
        ? sortedIds.filter((id) => users[id].AccountName !== session.accountName).length
        : sortedIds.length;

    if (sectionLabel && sortedIds.length > 0) {
        sectionLabel.style.display = 'flex';
        if (!hasActiveSession) sectionLabel.textContent = t('account.choose_account');
        else if (otherCount > 0) sectionLabel.textContent = t('account.all_accounts');
        else sectionLabel.style.display = 'none';
    }

    const pickMode = !hasActiveSession;
    sortedIds.forEach((steamId) => {
        const user = users[steamId];
        if (!user) return;
        const isCurrent = hasActiveSession && user.AccountName === session.accountName;
        grid.appendChild(createAccountCard(steamId, user, { hasActiveSession, isCurrent, pickMode }));
    });

    document.querySelectorAll('.notes-btn').forEach((btn) => {
        btn.addEventListener('click', function (e) {
            e.stopPropagation();
            openNotesModal(this.getAttribute('data-steamid'), this.getAttribute('data-persona'));
        });
    });

    document.querySelectorAll('.dropdown-toggle').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const existing = document.querySelector('.dropdown-popup');
            if (existing) { existing.remove(); return; }

            const steamId = btn.getAttribute('data-steamid');
            const btnRect = btn.getBoundingClientRect();
            const popup = document.createElement('div');
            popup.className = 'dropdown-popup';
            popup.dir = getDir();
            popup.innerHTML = `
                <button class="dropdown-item copy-id-btn" data-id="${escapeHtml(steamId)}">
                    <i class="fa-regular fa-copy text-primary"></i> ${t('account.copy_id')}
                </button>
                <hr class="dropdown-divider">
                <button class="dropdown-item dropdown-item--danger delete-acc-btn" data-id="${escapeHtml(steamId)}">
                    <i class="fa-solid fa-trash"></i> ${t('account.delete')}
                </button>`;
            document.body.appendChild(popup);
            clampPopupToViewport(popup, btnRect, { preferAbove: false });

            popup.querySelector('.copy-id-btn')?.addEventListener('click', () => {
                navigator.clipboard.writeText(steamId);
                showToast(t('toast.copied_clipboard'), 'success');
                const copyBtn = popup.querySelector('.copy-id-btn');
                if (copyBtn) copyBtn.innerHTML = `<i class="fa-solid fa-check text-success"></i> ${t('account.copied')}`;
                setTimeout(() => popup.remove(), 800);
            });

            popup.querySelector('.delete-acc-btn')?.addEventListener('click', async () => {
                popup.remove();
                if (await askConfirm(t('account.delete_confirm'), { danger: true, confirmText: t('account.delete') })) {
                    const removed = await deleteSteamAccount(steamId);
                    if (!removed) showToast(t('account.delete_failed'), 'error');
                    loadSteamAccounts();
                }
            });

            setTimeout(() => {
                const closeDropdown = (ev) => {
                    if (!popup.contains(ev.target)) {
                        popup.remove();
                        document.removeEventListener('click', closeDropdown);
                    }
                };
                document.addEventListener('click', closeDropdown);
            }, 10);
        });
    });

    if (dropdownCloseHandler) document.removeEventListener('click', dropdownCloseHandler);
    dropdownCloseHandler = () => document.querySelector('.dropdown-popup')?.remove();
    document.addEventListener('click', dropdownCloseHandler);

    const attachAccountAction = (btn) => {
        btn.addEventListener('click', async function () {
            if (state.isSwitchingAccount) return;
            const accountName = this.getAttribute('data-account');
            this.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin"></i> ${t('account.switching')}`;
            this.style.pointerEvents = 'none';
            state.isSwitchingAccount = true;
            try {
                snapshotSteamAccountsBeforeSwitch();
                state.loginUsers = { ...state.steamAccountsCatalog };
                await renderAccountsGrid(state.loginUsers);
                const ok = await switchSteamAccount(accountName);
                if (ok) {
                    reloadAccountsAfterSwitch();
                } else {
                    state.isSwitchingAccount = false;
                    await loadSteamAccounts();
                }
            } catch (e) {
                console.error(e);
                state.isSwitchingAccount = false;
                showToast(t('toast.account_switch_failed'), 'error');
                await loadSteamAccounts();
            }
        });
    };

    document.querySelectorAll('.switch-acc-btn, .login-acc-btn').forEach(attachAccountAction);
    filterAccounts();
    tauriInvoke('refresh_tray_menu').catch(() => {});
}

export async function deleteSteamAccount(steamId) {
    const previous = state.steamAccountsCatalog[steamId];
    delete state.steamAccountsCatalog[steamId];
    saveSteamAccountsCatalog();
    try {
        const res = await tauriInvoke('delete_steam_account_vdf', { steamId });
        if (res && res.success) return true;
        if (previous) {
            state.steamAccountsCatalog[steamId] = previous;
            saveSteamAccountsCatalog();
        }
        return false;
    } catch (err) {
        console.error('Failed to delete from loginusers.vdf', err);
        if (previous) {
            state.steamAccountsCatalog[steamId] = previous;
            saveSteamAccountsCatalog();
        }
        return false;
    }
}

export async function switchSteamAccount(accountName, appIdToLaunch = null) {
    const name = textValue(accountName).replace(/["\r\n&%]/g, '');
    if (!name || !state.steamPath) {
        showToast(t('toast.account_switch_failed'), 'error');
        return false;
    }
    const appId = /^\d+$/.test(textValue(appIdToLaunch)) ? textValue(appIdToLaunch) : null;

    for (const steamId of Object.keys(state.steamAccountsCatalog)) {
        const entry = state.steamAccountsCatalog[steamId];
        if (!entry) continue;
        entry.MostRecent = textValue(entry.AccountName).toLowerCase() === name.toLowerCase() ? '1' : '0';
    }
    saveSteamAccountsCatalog();
    state.loginUsers = { ...state.steamAccountsCatalog };
    renderAccountsGrid(state.loginUsers).catch(() => {});

    try {
        const res = await tauriInvoke('switch_steam_account', {
            accountName: name,
            appId,
            launchMode: state.steamLaunchMode,
        });
        if (!res || !res.success) {
            showToast(t('toast.account_switch_failed'), 'error');
            return false;
        }
        tauriInvoke('refresh_tray_menu').catch(() => {});
        showToast(`${t('toast.account_switched')}: ${name}`, 'success', { duration: 3000 });
        return true;
    } catch (e) {
        console.error('switchSteamAccount:', e);
        showToast(t('toast.account_switch_failed'), 'error');
        return false;
    }
}

export async function checkSteamStatus() {
    if (document.hidden) return;
    let isRunning = false;
    try {
        isRunning = await tauriInvoke('is_process_running', { processName: 'steam.exe' });
    } catch (_) {
        isRunning = false;
    }
    const statusDot = document.getElementById('steamStatusDot');
    const statusText = document.getElementById('steamStatusText');
    const container = document.getElementById('steamStatusContainer');

    if (statusDot && statusText && container) {
        if (isRunning) {
            statusDot.style.background = 'var(--success)';
            statusDot.style.boxShadow = '0 0 10px var(--success)';
            statusText.innerText = t('steam.steam_online');
            container.style.borderColor = 'rgba(16, 185, 129, 0.2)';
        } else {
            statusDot.style.background = 'var(--danger)';
            statusDot.style.boxShadow = '0 0 10px var(--danger)';
            statusText.innerText = t('steam.steam_offline');
            container.style.borderColor = 'rgba(239, 68, 68, 0.2)';
        }
    }
}

export function openNotesModal(steamId, personaName) {
    document.getElementById('notesModalOverlay')?.remove();
    const currentNote = state.accountNotes[steamId] || '';
    const overlay = document.createElement('div');
    overlay.id = 'notesModalOverlay';
    overlay.className = 'modal-overlay active';
    overlay.innerHTML = `
        <div class="modal modal-md" role="dialog" aria-modal="true">
            <h2 class="modal-heading-icon">
                <i class="fa-solid fa-note-sticky text-primary"></i>
                ${t('account.notes')} - ${escapeHtml(personaName)}
            </h2>
            <div class="form-group">
                <textarea id="notesTextarea" class="notes-textarea" placeholder="${escapeHtml(t('account.notes_placeholder'))}">${escapeHtml(currentNote)}</textarea>
            </div>
            <div class="modal-actions">
                <button class="btn" id="notesCancel">${t('modal.close')}</button>
                <button class="btn btn-primary" id="notesSave">${t('account.save_notes')}</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);

    const textarea = overlay.querySelector('#notesTextarea');
    setTimeout(() => textarea?.focus(), 100);
    overlay.querySelector('#notesCancel')?.addEventListener('click', () => overlay.remove());
    overlay.querySelector('#notesSave')?.addEventListener('click', () => {
        const note = (textarea?.value || '').trim();
        if (note) state.accountNotes[steamId] = note;
        else delete state.accountNotes[steamId];
        saveAccountNotes();
        overlay.remove();
        showToast(t('toast.notes_saved'), 'success');
        loadSteamAccounts();
    });
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
}

export function initSteamControls() {
    hooks.loadSteamAccounts = loadSteamAccounts;
    hooks.checkSteamStatus = checkSteamStatus;

    const accountSearchInput = document.getElementById('accountSearchInput');
    const clearAccountSearchBtn = document.getElementById('clearAccountSearchBtn');
    if (accountSearchInput) {
        accountSearchInput.addEventListener('input', () => {
            if (clearAccountSearchBtn) {
                clearAccountSearchBtn.style.display = accountSearchInput.value ? 'flex' : 'none';
            }
            filterAccounts();
        });
    }
    if (clearAccountSearchBtn && accountSearchInput) {
        clearAccountSearchBtn.addEventListener('click', () => {
            accountSearchInput.value = '';
            clearAccountSearchBtn.style.display = 'none';
            filterAccounts();
            accountSearchInput.focus();
        });
    }

    const steamLaunchModeBar = document.getElementById('steamLaunchModeBar');
    if (steamLaunchModeBar) {
        const modeBtns = steamLaunchModeBar.querySelectorAll('.steam-mode-btn');
        const applySteamLaunchMode = (mode) => {
            state.steamLaunchMode = ['normal', 'silent', 'nofriends', 'bigpicture'].includes(mode) ? mode : 'normal';
            localStorage.setItem('nexus_steam_launch_mode', state.steamLaunchMode);
            modeBtns.forEach((b) => b.classList.toggle('active', b.getAttribute('data-steam-mode') === state.steamLaunchMode));
            tauriInvoke('set_steam_launch_mode', { mode: state.steamLaunchMode }).catch(() => {});
        };
        hooks.applySteamLaunchMode = applySteamLaunchMode;
        applySteamLaunchMode(localStorage.getItem('nexus_steam_launch_mode') || 'normal');
        modeBtns.forEach((btn) => {
            btn.addEventListener('click', () => applySteamLaunchMode(btn.getAttribute('data-steam-mode')));
        });
    }

    checkSteamStatus();
    setInterval(checkSteamStatus, 5000);
}
