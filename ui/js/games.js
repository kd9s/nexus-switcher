// Unified Games Library, Playtime Tracking, Custom Covers, Extended Game Info Modal, and Free Games Tracker.
import {
    asPlainObject,
    escapeHtml,
    formatBytes,
    hooks,
    state,
    tauriInvoke,
    textValue,
} from './core.js';
import { getDir, getLocale, getPlatformName, t } from './i18n.js';
import { saveCustomCovers, saveGameAccounts, savePlaytime } from './backup.js';
import { runGameBoost, showBoostStats } from './performance.js';
import {
    buildGameOwnershipMap,
    getCurrentSteamAccount,
    resolveGameAccount,
    switchSteamAccount,
} from './steam.js';
import { clampPopupToViewport } from './ui.js';

const activeGameSessions = {};
let cachedFreeGames = null;
let lastFreeGamesCheck = 0;

export function startGameSession(gameId, gameName, exeName) {
    if (activeGameSessions[gameId]) return;
    const session = {
        startTime: Date.now(),
        gameName,
        exeName: exeName ? String(exeName).split(/[\\/]/).pop().toLowerCase() : null,
        processCheckInterval: null,
    };
    activeGameSessions[gameId] = session;

    if (session.exeName) {
        session.processCheckInterval = setInterval(async () => {
            const isRunning = await tauriInvoke('is_process_running', { processName: session.exeName });
            if (!isRunning) endGameSession(gameId);
        }, 30000);
    } else {
        session.processCheckInterval = setTimeout(() => endGameSession(gameId), 4 * 60 * 60 * 1000);
    }
}

export function endGameSession(gameId) {
    const session = activeGameSessions[gameId];
    if (!session) return;
    if (session.processCheckInterval) {
        clearInterval(session.processCheckInterval);
        clearTimeout(session.processCheckInterval);
    }
    const duration = Math.round((Date.now() - session.startTime) / 1000);
    if (duration < 30) {
        delete activeGameSessions[gameId];
        return;
    }
    if (!state.playtimeData[gameId] || typeof state.playtimeData[gameId] !== 'object') {
        state.playtimeData[gameId] = { totalSeconds: 0, lastPlayed: 0, sessions: 0, name: session.gameName };
    }
    state.playtimeData[gameId].totalSeconds += duration;
    state.playtimeData[gameId].lastPlayed = Date.now();
    state.playtimeData[gameId].sessions = (state.playtimeData[gameId].sessions || 0) + 1;
    state.playtimeData[gameId].name = session.gameName;
    savePlaytime();
    delete activeGameSessions[gameId];
}

export function formatPlaytime(seconds) {
    if (!seconds || seconds < 60) return null;
    const hours = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    return hours > 0 ? `${hours}${t('game.hours')} ${mins}${t('game.minutes')}` : `${mins}${t('game.minutes')}`;
}

export function formatLastPlayed(timestamp) {
    if (!timestamp) return null;
    const days = Math.floor((Date.now() - timestamp) / (1000 * 60 * 60 * 24));
    if (days === 0) return t('common.today');
    if (days === 1) return t('common.yesterday');
    if (days < 7) return t('common.days_ago', `${days} days`).replace('{n}', String(days));
    if (days < 30) {
        const w = Math.floor(days / 7);
        return t('common.weeks_ago', `${w} weeks`).replace('{n}', String(w));
    }
    const m = Math.floor(days / 30);
    return t('common.months_ago', `${m} months`).replace('{n}', String(m));
}

function formatAcfDate(timestamp) {
    if (!timestamp) return '-';
    const date = new Date(timestamp * 1000);
    const days = Math.floor((Date.now() - date.getTime()) / (1000 * 60 * 60 * 24));
    if (days === 0) return t('common.today');
    if (days === 1) return t('common.yesterday');
    if (days < 30) return `${days} ${t('gameinfo.days')} ${t('gameinfo.ago')}`;
    return date.toLocaleDateString(getLocale());
}

export function filterGames() {
    const searchInput = document.getElementById('gameSearchInput');
    const platformFilter = document.getElementById('platformFilter');
    if (!searchInput || !platformFilter) return;
    const query = (searchInput.value || '').toLowerCase();
    const platform = platformFilter.value;

    document.querySelectorAll('#installedGamesGrid .account-card').forEach((card) => {
        const btn = card.querySelector('.launch-game-btn');
        if (!btn) return;
        const matchName = card.innerText.toLowerCase().includes(query);
        const matchPlatform = platform === 'all' || btn.getAttribute('data-platform') === platform;
        card.style.display = (matchName && matchPlatform) ? '' : 'none';
    });
}

export async function loadInstalledGames() {
    const grid = document.getElementById('installedGamesGrid');
    if (!grid) return;
    grid.innerHTML = '';

    await buildGameOwnershipMap();

    let allGames = [];
    let resolvedCovers = {};
    try {
        const fetched = await tauriInvoke('get_installed_games');
        allGames = Array.isArray(fetched) ? fetched : [];
    } catch (e) {
        console.error('get_installed_games:', e);
    }
    try {
        resolvedCovers = asPlainObject(await tauriInvoke('resolve_cover_urls', { covers: state.customCovers }));
    } catch (_) {
        resolvedCovers = {};
    }

    allGames.sort((a, b) => textValue(a.name).localeCompare(textValue(b.name)));
    grid.innerHTML = '';

    if (allGames.length === 0) {
        grid.innerHTML = `<div class="info-box"><p>${t('game.none_installed')}</p></div>`;
        return;
    }

    allGames.forEach((game) => {
        const safeGameName = escapeHtml(game.name);
        const safeGameId = escapeHtml(game.id || game.name);
        const safeExe = escapeHtml(game.exe || '');
        const safeOwner = escapeHtml(game.ownerId || '');
        const card = document.createElement('div');
        card.className = 'account-card';

        let coverUrl = null;
        if (resolvedCovers[game.id || game.name]) {
            coverUrl = resolvedCovers[game.id || game.name];
        } else if (game.platform === 'steam' && /^\d+$/.test(textValue(game.id))) {
            coverUrl = `https://cdn.akamai.steamstatic.com/steam/apps/${game.id}/header.jpg`;
        }
        const safeCover = escapeHtml(coverUrl || '');

        const bannerHtml = coverUrl
            ? `<div class="game-banner-wrap">
                    <img class="game-cover-img" src="${safeCover}" alt="">
                    <div class="profile-pic placeholder-pic fallback-banner is-hidden">
                        ${game.icon}
                    </div>
                    <button class="btn-icon change-cover-btn" data-game="${safeGameId}" title="${t('game.change_cover')}">
                        <i class="fa-solid fa-image"></i>
                    </button>
                </div>`
            : `<div class="profile-pic placeholder-pic game-banner-placeholder">
                    ${game.icon}
                    <button class="btn-icon change-cover-btn" data-game="${safeGameId}" title="${t('game.change_cover')}">
                        <i class="fa-solid fa-image"></i>
                    </button>
                </div>`;

        let accountBadgeHtml = '';
        let assignBtnHtml = '';
        if (game.platform === 'steam') {
            const linkedAccount = resolveGameAccount(game.id, game.ownerId);
            accountBadgeHtml = linkedAccount
                ? `<span class="game-account-badge game-account-badge--linked"><i class="fa-solid fa-user"></i> ${escapeHtml(linkedAccount)}</span>`
                : `<span class="game-account-badge game-account-badge--unknown"><i class="fa-solid fa-circle-question"></i> ${t('game.unknown_owner')}</span>`;
            assignBtnHtml = `<button class="btn-icon assign-account-btn" data-game-id="${safeGameId}" data-game-name="${safeGameName}" title="${t('game.assign_account')}"><i class="fa-solid fa-user-pen"></i></button>`;
        }

        let playtimeHtml = '';
        const pt = state.playtimeData[game.id];
        if (pt && typeof pt === 'object' && pt.totalSeconds > 0) {
            const formatted = formatPlaytime(pt.totalSeconds);
            const lastP = formatLastPlayed(pt.lastPlayed);
            playtimeHtml = `<span class="game-playtime-badge" title="${t('game.last_played')}: ${lastP || ''}"><i class="fa-solid fa-clock"></i> ${formatted}</span>`;
        }

        card.innerHTML = `
            <div class="card-glow"></div>
            ${bannerHtml}
            ${assignBtnHtml}
            <div class="card-body">
                <h3 class="game-card-title" dir="auto" title="${safeGameName}">${safeGameName}</h3>
                <p class="steam-id game-card-platform">${getPlatformName(game.platform)} ${accountBadgeHtml}</p>
                ${playtimeHtml}
            </div>
            <div class="card-actions game-card-actions">
                <button class="btn btn-switch launch-game-btn" data-platform="${game.platform}" data-id="${safeGameId}" data-exe="${safeExe}" data-owner="${safeOwner}">
                    <i class="fa-solid fa-play"></i> ${t('game.launch')}
                </button>
                <button class="btn-icon game-info-btn" data-game-id="${safeGameId}" data-game-name="${safeGameName}" data-platform="${game.platform}" title="${t('gameinfo.title')}">
                    <i class="fa-solid fa-circle-info"></i>
                </button>
            </div>`;

        // CSP-compliant fallback listener (replaces inline onerror)
        const coverImg = card.querySelector('.game-cover-img');
        if (coverImg) {
            coverImg.addEventListener('error', () => {
                coverImg.style.display = 'none';
                const fb = card.querySelector('.fallback-banner');
                if (fb) fb.style.display = 'flex';
            });
        }

        grid.appendChild(card);
    });

    grid.querySelectorAll('.game-info-btn').forEach((btn) => {
        btn.addEventListener('click', function (e) {
            e.stopPropagation();
            openGameInfoModal(
                this.getAttribute('data-game-id'),
                this.getAttribute('data-game-name'),
                this.getAttribute('data-platform')
            );
        });
    });

    grid.querySelectorAll('.change-cover-btn').forEach((btn) => {
        btn.addEventListener('click', async function (e) {
            e.stopPropagation();
            const gameId = this.getAttribute('data-game');
            try {
                const chosenPath = await tauriInvoke('pick_cover_image');
                if (chosenPath) {
                    state.customCovers[gameId] = chosenPath;
                    saveCustomCovers();
                    loadInstalledGames();
                }
            } catch (err) {
                console.error('Error picking custom cover', err);
            }
        });
    });

    grid.querySelectorAll('.assign-account-btn').forEach((btn) => {
        btn.addEventListener('click', function (e) {
            e.stopPropagation();
            const gameId = this.getAttribute('data-game-id');
            const gameName = this.getAttribute('data-game-name');
            document.querySelector('.assign-popup')?.remove();

            const accounts = Object.keys(state.loginUsers).map((steamId) => ({
                steamId,
                name: state.loginUsers[steamId].AccountName,
                persona: state.loginUsers[steamId].PersonaName || state.loginUsers[steamId].AccountName,
            }));
            if (accounts.length === 0) return;

            const popup = document.createElement('div');
            popup.className = 'assign-popup';
            popup.dir = getDir();
            let popupHtml = `<p class="assign-popup-title">${t('game.assign_for')} <strong class="text-main">${escapeHtml(gameName)}</strong></p>`;
            accounts.forEach((acc) => {
                const isLinked = state.gameAccounts[gameId] === acc.name;
                popupHtml += `
                    <button class="assign-acc-option${isLinked ? ' is-linked' : ''}" data-game-id="${escapeHtml(gameId)}" data-account="${escapeHtml(acc.name)}">
                        <i class="fa-solid ${isLinked ? 'fa-circle-check text-primary' : 'fa-user'}"></i>
                        <div class="assign-acc-meta">
                            <span>${escapeHtml(acc.persona)}</span>
                            <span class="assign-acc-sub">${escapeHtml(acc.name)}</span>
                        </div>
                    </button>`;
            });
            if (state.gameAccounts[gameId]) {
                popupHtml += `<hr class="dropdown-divider">
                    <button class="assign-acc-option assign-acc-option--danger" data-game-id="${escapeHtml(gameId)}" data-account="">
                        <i class="fa-solid fa-xmark"></i> ${t('game.remove_assignment')}
                    </button>`;
            }
            popup.innerHTML = popupHtml;
            document.body.appendChild(popup);
            clampPopupToViewport(popup, this.getBoundingClientRect(), { preferAbove: false });

            popup.querySelectorAll('.assign-acc-option').forEach((opt) => {
                opt.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const selectedAccount = opt.getAttribute('data-account');
                    const gId = opt.getAttribute('data-game-id');
                    if (selectedAccount) state.gameAccounts[gId] = selectedAccount;
                    else delete state.gameAccounts[gId];
                    saveGameAccounts();
                    popup.remove();
                    loadInstalledGames();
                });
            });

            setTimeout(() => {
                const closePopup = (ev) => {
                    if (!popup.contains(ev.target)) {
                        popup.remove();
                        document.removeEventListener('click', closePopup);
                    }
                };
                document.addEventListener('click', closePopup);
            }, 10);
        });
    });

    grid.querySelectorAll('.launch-game-btn').forEach((btn) => {
        btn.addEventListener('click', async function () {
            const platform = this.getAttribute('data-platform');
            const id = this.getAttribute('data-id');
            const exe = this.getAttribute('data-exe');
            const ownerId = this.getAttribute('data-owner');
            const gameName = this.closest('.account-card')?.querySelector('h3')?.innerText || id;

            this.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${t('game.launching')}`;
            this.style.pointerEvents = 'none';

            if (state.isGameBoosterEnabled) {
                this.innerHTML = `<i class="fa-solid fa-rocket fa-spin text-success"></i> ${t('game.boosting')}`;
                const boostResult = await runGameBoost();
                showBoostStats(boostResult.freed, boostResult.killed);
            }

            if (platform === 'steam') {
                try {
                    const targetAccountName = resolveGameAccount(id, ownerId);
                    if (targetAccountName) {
                        const currentAccount = await getCurrentSteamAccount();
                        if (currentAccount && textValue(currentAccount).toLowerCase() !== textValue(targetAccountName).toLowerCase()) {
                            this.innerHTML = `<i class="fa-solid fa-bolt fa-spin"></i> ${t('game.switching_account')}`;
                            await switchSteamAccount(targetAccountName, id);
                            startGameSession(id, gameName, exe);
                            setTimeout(() => {
                                this.innerHTML = `<i class="fa-solid fa-play"></i> ${t('game.launch')}`;
                                this.style.pointerEvents = 'all';
                            }, 3000);
                            return;
                        }
                    }
                } catch (err) {
                    console.error('Auto switch failed', err);
                }

                const appId = textValue(id).replace(/[^\d]/g, '');
                if (appId) {
                    await tauriInvoke('launch_game', { platform: 'steam', id: appId, exePath: null });
                    startGameSession(appId, gameName, exe);
                }
            } else if (platform === 'epic') {
                const epicId = textValue(id);
                if (epicId && !/["&]/.test(epicId)) {
                    await tauriInvoke('launch_game', { platform: 'epic', id: epicId, exePath: null });
                    startGameSession(epicId, gameName, exe);
                }
            } else {
                const exePath = textValue(exe);
                if (exePath && !exePath.includes('"')) {
                    await tauriInvoke('launch_game', { platform, id, exePath });
                    startGameSession(id, gameName, exePath);
                }
            }

            setTimeout(() => {
                this.innerHTML = `<i class="fa-solid fa-play"></i> ${t('game.launch')}`;
                this.style.pointerEvents = 'all';
            }, 2000);
        });
    });

    filterGames();
}

export async function openGameInfoModal(gameId, gameName, platform = 'steam', bannerUrl = null) {
    document.getElementById('gameInfoOverlay')?.remove();

    let acfData = null;
    if (platform === 'steam') {
        const appId = textValue(gameId).replace(/[^\d]/g, '');
        if (appId) {
            try {
                acfData = await tauriInvoke('read_steam_acf_data', { gameId: appId });
            } catch (e) {
                console.error('read_steam_acf_data', e);
            }
        }
    }

    const playtime = state.playtimeData[gameId] && typeof state.playtimeData[gameId] === 'object' ? state.playtimeData[gameId] : null;
    const linkedAccount = platform === 'steam' ? resolveGameAccount(gameId, acfData?.lastOwner) : null;

    const safeAppId = textValue(gameId).replace(/[^\d]/g, '');
    const safeBanner = /^https:\/\//i.test(textValue(bannerUrl)) ? escapeHtml(bannerUrl) : '';
    const banner = safeBanner
        ? `<div class="game-info-banner" style="background-image: url('${safeBanner}');"></div>`
        : (platform === 'steam' && safeAppId
            ? `<div class="game-info-banner" style="background-image: url('https://cdn.akamai.steamstatic.com/steam/apps/${safeAppId}/library_hero.jpg');"></div>`
            : '');

    const overlay = document.createElement('div');
    overlay.id = 'gameInfoOverlay';
    overlay.className = 'modal-overlay active';
    overlay.innerHTML = `
        <div class="modal game-info-modal" role="dialog" aria-modal="true">
            ${banner}
            <h2 class="game-info-title" dir="auto">${escapeHtml(gameName)}</h2>
            <p class="game-info-sub">
                ${getPlatformName(platform)}
                ${linkedAccount ? `<span class="meta-dot">•</span> <i class="fa-solid fa-user"></i> ${escapeHtml(linkedAccount)}` : ''}
            </p>
            <div class="game-info-stats">
                <div class="game-stat-card">
                    <div class="label"><i class="fa-solid fa-clock"></i> ${t('gameinfo.total_playtime')}</div>
                    <div class="value">${playtime && playtime.totalSeconds ? formatPlaytime(playtime.totalSeconds) : t('gameinfo.never')}</div>
                </div>
                <div class="game-stat-card">
                    <div class="label"><i class="fa-solid fa-calendar-day"></i> ${t('gameinfo.last_played')}</div>
                    <div class="value small">${playtime && playtime.lastPlayed ? formatLastPlayed(playtime.lastPlayed) : '-'}</div>
                </div>
                <div class="game-stat-card">
                    <div class="label"><i class="fa-solid fa-hard-drive"></i> ${t('gameinfo.size_on_disk')}</div>
                    <div class="value">${acfData ? formatBytes(acfData.sizeOnDisk) : '-'}</div>
                </div>
                <div class="game-stat-card">
                    <div class="label"><i class="fa-solid fa-arrows-rotate"></i> ${t('gameinfo.last_updated')}</div>
                    <div class="value small">${acfData ? formatAcfDate(acfData.lastUpdated) : '-'}</div>
                </div>
                <div class="game-stat-card">
                    <div class="label"><i class="fa-solid fa-play"></i> ${t('gameinfo.sessions')}</div>
                    <div class="value">${playtime?.sessions || 0}</div>
                </div>
                <div class="game-stat-card">
                    <div class="label"><i class="fa-solid fa-fingerprint"></i> ID</div>
                    <div class="value small">${escapeHtml(gameId)}</div>
                </div>
            </div>
            ${acfData?.installDir ? `<div class="game-info-path"><i class="fa-solid fa-folder card-icon-sm"></i>${escapeHtml(acfData.installDir)}</div>` : ''}
            <div class="modal-actions modal-actions-wrap">
                ${acfData?.installDir ? `<button class="btn" id="gameInfoOpenFolder"><i class="fa-solid fa-folder-open"></i> ${t('gameinfo.open_folder')}</button>` : ''}
                ${platform === 'steam' ? `<button class="btn" id="gameInfoSteamPage"><i class="fa-brands fa-steam"></i> ${t('gameinfo.view_steam_page')}</button>` : ''}
                <button class="btn btn-primary" id="gameInfoClose">${t('modal.ok')}</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);

    const closeModal = () => overlay.remove();
    overlay.querySelector('#gameInfoClose')?.addEventListener('click', closeModal);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });

    overlay.querySelector('#gameInfoOpenFolder')?.addEventListener('click', () => {
        const dir = textValue(acfData?.installDir);
        if (dir && !dir.includes('"')) tauriInvoke('open_folder', { path: dir }).catch(() => {});
    });

    overlay.querySelector('#gameInfoSteamPage')?.addEventListener('click', () => {
        const appId = textValue(gameId).replace(/[^\d]/g, '');
        if (appId) tauriInvoke('open_external', { url: `https://store.steampowered.com/app/${appId}/` });
    });
}

function renderFreeGames(games) {
    const listEl = document.getElementById('freeGamesList');
    if (!listEl) return;
    listEl.innerHTML = '';

    if (!games || games.length === 0) {
        listEl.innerHTML = `<div class="muted-sm">${t('game.free_games_empty')}</div>`;
        return;
    }

    games.forEach((game) => {
        let platIcon = 'fa-brands fa-windows';
        const p = textValue(game.platforms).toLowerCase();
        if (p.includes('steam')) platIcon = 'fa-brands fa-steam';
        else if (p.includes('epic')) platIcon = 'fa-solid fa-e';
        else if (p.includes('gog')) platIcon = 'fa-solid fa-g';

        const title = escapeHtml(game.title);
        const platformLabel = escapeHtml(textValue(game.platforms).split(',')[0]);
        const thumb = /^https:\/\//i.test(textValue(game.thumbnail)) ? escapeHtml(game.thumbnail) : '';
        const card = document.createElement('div');
        card.className = 'free-game-card';
        card.innerHTML = `
            <img src="${thumb}" alt="${title}">
            <div class="info">
                <div class="title" dir="auto" title="${title}">${title}</div>
                <div class="platform">
                    <span class="free-game-plat"><i class="${platIcon}"></i> <span dir="ltr">${platformLabel}</span></span>
                    <span class="badge">FREE</span>
                </div>
            </div>`;
        const img = card.querySelector('img');
        if (img) {
            img.addEventListener('error', () => { img.style.visibility = 'hidden'; }, { once: true });
        }
        card.addEventListener('click', () => {
            const url = textValue(game.open_giveaway);
            if (/^https:\/\//i.test(url)) tauriInvoke('open_external', { url });
        });
        listEl.appendChild(card);
    });
}

export async function fetchFreeGames(force = false) {
    const listEl = document.getElementById('freeGamesList');
    if (!listEl) return;

    const now = Date.now();
    if (!force && cachedFreeGames && (now - lastFreeGamesCheck) < 1800000) {
        renderFreeGames(cachedFreeGames);
        return;
    }

    listEl.innerHTML = `<div class="muted-sm"><i class="fa-solid fa-spinner fa-spin"></i> ${t('common.loading')}</div>`;
    try {
        const res = await tauriInvoke('fetch_free_games');
        if (!res || !res.success) throw new Error((res && res.error) || 'API Error');
        cachedFreeGames = Array.isArray(res.games) ? res.games : [];
        lastFreeGamesCheck = now;
        renderFreeGames(cachedFreeGames);
    } catch (e) {
        console.error('Free games error:', e);
        listEl.innerHTML = `
            <div class="retry-state-box">
                <span class="text-danger muted-sm"><i class="fa-solid fa-wifi"></i> ${escapeHtml(t('game.free_games_error'))}</span>
                <button type="button" class="btn btn-compact retry-inline-btn">
                    <i class="fa-solid fa-arrows-rotate"></i> ${escapeHtml(t('common.retry'))}
                </button>
            </div>`;
        listEl.querySelector('.retry-inline-btn')?.addEventListener('click', () => fetchFreeGames(true));
    }
}

export function initGamesView() {
    hooks.loadInstalledGames = loadInstalledGames;

    document.getElementById('gameSearchInput')?.addEventListener('input', filterGames);
    document.getElementById('platformFilter')?.addEventListener('change', filterGames);
    document.getElementById('refreshFreeGamesBtn')?.addEventListener('click', () => fetchFreeGames(true));

    window.addEventListener('beforeunload', () => {
        for (const gameId in activeGameSessions) endGameSession(gameId);
    });
}
