const tauriInvoke = (cmd, args = {}) => window.__TAURI__.core.invoke(cmd, args);
const tauriListen = (event, cb) => window.__TAURI__.event.listen(event, (e) => cb(null, e.payload));

const ipcRenderer = {
    invoke: (channel, ...args) => {
        switch (channel) {
            case 'set-tray-lang': return tauriInvoke('set_tray_lang', { lang: args[0] });
            case 'get-steam-path': return tauriInvoke('get_steam_path');
            case 'set-autostart': return tauriInvoke('set_autostart', { enable: Boolean(args[0]) });
            case 'get-autostart': return tauriInvoke('get_autostart');
            case 'encrypt-data': return tauriInvoke('encrypt_data', { plaintext: String(args[0] ?? '') });
            case 'decrypt-data': return tauriInvoke('decrypt_data', { base64data: String(args[0] ?? '') });
            case 'encryption-available': return tauriInvoke('is_encryption_available');
            case 'save-platform-session': return tauriInvoke('save_platform_session', { platform: args[0], accountName: args[1] });
            case 'switch-platform-session': return tauriInvoke('switch_platform_session', { platform: args[0], accountName: args[1] });
            case 'launch-platform': return tauriInvoke('launch_platform', { platform: args[0] });
            case 'platform-prepare-new-account': return tauriInvoke('platform_prepare_new_account', { platform: args[0] });
            case 'is-platform-running': return tauriInvoke('is_platform_running', { platform: args[0] });
            case 'get-platform-active-state': return tauriInvoke('get_platform_active_state');
            case 'set-platform-active-state': return tauriInvoke('set_platform_active_state', { platform: args[0], accountName: args[1] ?? null });
            case 'get-platform-sessions': return tauriInvoke('get_platform_sessions');
            case 'delete-platform-session': return tauriInvoke('delete_platform_session', { platform: args[0], accountName: args[1] });
            case 'rename-platform-session': return tauriInvoke('rename_platform_session', { platform: args[0], oldName: args[1], newName: args[2] });
            case 'get-system-stats': return tauriInvoke('get_system_stats');
            case 'get-gpu-stats': return tauriInvoke('get_gpu_stats');
            case 'check-updates': return tauriInvoke('check_updates');
            case 'open-external': return tauriInvoke('open_external', { url: String(args[0] ?? '') });
            case 'app-version': return tauriInvoke('app_version');
            case 'is-process-running': return tauriInvoke('is_process_running', { processName: String(args[0] ?? '') });
            case 'list-running-games': return tauriInvoke('list_running_games');
            case 'user-data-path': return tauriInvoke('user_data_path');
            case 'get-steam-status': return tauriInvoke('get_steam_status');
            case 'clear-shader-cache': return tauriInvoke('clear_shader_cache');
            case 'restart-gpu-driver': return tauriInvoke('restart_gpu_driver');
            default: return Promise.reject(new Error(`Unknown IPC channel: ${channel}`));
        }
    },
    on: (event, cb) => tauriListen(event, cb)
};

let steamPath = '';
let loginUsers = {};
let steamAvatars = {};
let steamAccountsCatalog = {};
let steamCatalogFile = '';
let platformAccountsCatalog = {};
let platformCatalogFile = '';
let steamLaunchMode = localStorage.getItem('nexus_steam_launch_mode') || 'normal';

function filterAccounts() {
    const input = document.getElementById('accountSearchInput');
    const query = (input ? input.value : '').trim().toLowerCase();
    const steamBlock = document.getElementById('steamAccountsBlock');
    const steamCards = document.querySelectorAll('#accountsGrid .account-card');
    let totalVisible = 0;

    let steamVisible = 0;
    steamCards.forEach(card => {
        const hay = (card.getAttribute('data-search') || card.innerText || '').toLowerCase();
        const match = !query || hay.includes(query);
        card.style.display = match ? '' : 'none';
        if (match) steamVisible++;
    });
    if (steamBlock) {
        steamBlock.style.display = (!query || steamVisible > 0) ? '' : 'none';
    }
    totalVisible += steamVisible;

    const platformSections = document.querySelectorAll('#platformAccountsContainer .platform-section');
    platformSections.forEach(sec => {
        const cards = sec.querySelectorAll('.platform-session-card');
        let secVisible = 0;
        cards.forEach(card => {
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
        emptyEl.style.display = (query && totalVisible === 0) ? 'block' : 'none';
    }
}

let isSwitchingAccount = false;
let isSwitchingPlatform = false;

const PLATFORM_META = {
    epic: { name: 'Epic Games', icon: 'fa-solid fa-e', color: '#313131', launch: () => ipcRenderer.invoke('launch-platform', 'epic') },
    riot: { name: 'Riot Games', icon: 'fa-solid fa-r', color: '#eb0029', launch: () => ipcRenderer.invoke('launch-platform', 'riot') },
    ea: { name: 'EA App', icon: 'fa-solid fa-gamepad', color: '#ff4747', launch: () => ipcRenderer.invoke('launch-platform', 'ea') },
    ubisoft: { name: 'Ubisoft Connect', icon: 'fa-solid fa-u', color: '#0070ff', launch: () => ipcRenderer.invoke('launch-platform', 'ubisoft') },
    battlenet: { name: 'Battle.net', icon: 'fa-brands fa-battle-net', color: '#00a4e4', launch: () => ipcRenderer.invoke('launch-platform', 'battlenet') },
    rockstar: { name: 'Rockstar Games', icon: 'fa-solid fa-star', color: '#f59e0b', launch: () => ipcRenderer.invoke('launch-platform', 'rockstar') },
    gog: { name: 'GOG Galaxy', icon: 'fa-solid fa-compact-disc', color: '#7e22ce', launch: () => ipcRenderer.invoke('launch-platform', 'gog') },
    discord: { name: 'Discord', icon: 'fa-brands fa-discord', color: '#5865F2', launch: () => ipcRenderer.invoke('launch-platform', 'discord') },
    discord_canary: { name: 'Discord Canary', icon: 'fa-brands fa-discord', color: '#eab308', launch: () => ipcRenderer.invoke('launch-platform', 'discord_canary') }
};
let customCovers = {};
let coversFile = '';
let gameAccountsFile = '';
let accountNotesFile = '';
let playtimeFile = '';

// Manual game -> accountName mapping (highest priority for auto-switch)
let gameAccounts = {};
// Account notes: steamId -> note text
let accountNotes = {};
// Playtime tracking: gameId -> { totalSeconds, lastPlayed, sessions }
let playtimeData = {};
// Account stats: steamId -> { gameCount, walletBalance }
let accountStats = {};

// ===== Encrypted file I/O (handled natively in Rust) =====
async function readEncryptedJson(fileName, fallback = {}) {
    try {
        const res = await tauriInvoke('read_app_json', { fileName });
        return res !== null && res !== undefined ? res : fallback;
    } catch (e) {
        console.error('readEncryptedJson:', fileName, e);
        return fallback;
    }
}

async function writeEncryptedJson(fileName, data) {
    try {
        const useEncryption = localStorage.getItem('nexus_encryption') === 'true';
        await tauriInvoke('write_app_json', { fileName, data, useEncryption });
    } catch (e) {
        console.error('writeEncryptedJson:', fileName, e);
    }
}

// ===== i18n System =====
let currentLang = localStorage.getItem('nexus_lang') || 'ar';
let translations = {};

async function loadTranslations() {
    try {
        const res = await fetch(`i18n/${currentLang}.json`);
        if (res.ok) {
            translations = await res.json();
        } else {
            translations = {};
        }
    } catch (e) {
        console.error('Failed to load translations:', e);
        translations = {};
    }
}

function t(key, fallback) {
    const parts = key.split('.');
    let val = translations;
    for (const p of parts) {
        if (val && typeof val === 'object' && p in val) val = val[p];
        else return fallback || key;
    }
    return typeof val === 'string' ? val : (fallback || key);
}

async function setLanguage(lang) {
    currentLang = lang;
    localStorage.setItem('nexus_lang', lang);
    await loadTranslations();
    document.documentElement.setAttribute('lang', lang);
    document.documentElement.setAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    applyTranslations();
    ipcRenderer.invoke('set-tray-lang', lang).catch(() => {});
}

function applyTranslations() {
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        // Handle input placeholders
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            if (!el.hasAttribute('data-i18n-placeholder')) {
                el.innerText = t(key); // some cases
            }
        } else {
            el.innerText = t(key);
        }
    });

    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        const key = el.getAttribute('data-i18n-placeholder');
        el.placeholder = t(key);
    });
    
    document.querySelectorAll('[data-i18n-title]').forEach(el => {
        el.title = t(el.getAttribute('data-i18n-title'));
    });

    // Launch buttons keep their label in data-i18n-label (restored after a click),
    // so translate their text and refresh the cached label on every language change.
    document.querySelectorAll('[data-i18n-label]').forEach(el => {
        const label = t(el.getAttribute('data-i18n-label'));
        el.setAttribute('data-launch-label', label);
        if (!el.querySelector('.fa-spin')) el.textContent = label;
    });
}

async function initDataStorage() {
    await loadTranslations();

    coversFile = 'customCovers.json';
    gameAccountsFile = 'gameAccounts.json';
    accountNotesFile = 'accountNotes.json';
    playtimeFile = 'playtime.json';
    steamCatalogFile = 'steam-accounts-catalog.json';
    platformCatalogFile = 'platform-accounts-catalog.json';

    customCovers = asPlainObject(await readEncryptedJson(coversFile, {}));
    gameAccounts = asPlainObject(await readEncryptedJson(gameAccountsFile, {}));
    accountNotes = asPlainObject(await readEncryptedJson(accountNotesFile, {}));
    playtimeData = asPlainObject(await readEncryptedJson(playtimeFile, {}));
    steamAccountsCatalog = normalizeSteamUsers(await readEncryptedJson(steamCatalogFile, {}));
    platformAccountsCatalog = asPlainObject(await readEncryptedJson(platformCatalogFile, {}));
}

const appInitPromise = initDataStorage();

function saveGameAccounts() {
    if (gameAccountsFile) writeEncryptedJson(gameAccountsFile, gameAccounts);
    scheduleAutoBackup();
}

function saveAccountNotes() {
    if (accountNotesFile) writeEncryptedJson(accountNotesFile, accountNotes);
    scheduleAutoBackup();
}

function savePlaytime() {
    if (playtimeFile) writeEncryptedJson(playtimeFile, playtimeData);
    scheduleAutoBackup();
}

function saveCustomCovers() {
    if (coversFile) writeEncryptedJson(coversFile, customCovers);
    scheduleAutoBackup();
}

// ===== Playtime Tracking =====
const activeGameSessions = {}; // gameId -> { startTime, exeName, processCheckInterval }

function startGameSession(gameId, gameName, exeName) {
    if (activeGameSessions[gameId]) return; // already tracking
    
    const session = {
        startTime: Date.now(),
        gameName,
        exeName: exeName ? String(exeName).split(/[\\/]/).pop().toLowerCase() : null,
        processCheckInterval: null
    };
    activeGameSessions[gameId] = session;
    
    // For Steam games, monitor steam process and check if game window exists
    // Simpler approach: check if exe is running every 30 seconds
    if (session.exeName) {
        session.processCheckInterval = setInterval(async () => {
            const isRunning = await ipcRenderer.invoke('is-process-running', session.exeName);
            if (!isRunning) {
                endGameSession(gameId);
            }
        }, 30000);
    } else {
        // No exe known - just track for max 4 hours then auto-end
        session.processCheckInterval = setTimeout(() => endGameSession(gameId), 4 * 60 * 60 * 1000);
    }
}

function endGameSession(gameId) {
    const session = activeGameSessions[gameId];
    if (!session) return;
    
    if (session.processCheckInterval) {
        clearInterval(session.processCheckInterval);
        clearTimeout(session.processCheckInterval);
    }
    
    const duration = Math.round((Date.now() - session.startTime) / 1000);
    if (duration < 30) { // ignore sessions less than 30 sec (false starts)
        delete activeGameSessions[gameId];
        return;
    }
    
    if (!playtimeData[gameId] || typeof playtimeData[gameId] !== 'object') {
        playtimeData[gameId] = { totalSeconds: 0, lastPlayed: 0, sessions: 0, name: session.gameName };
    }
    playtimeData[gameId].totalSeconds += duration;
    playtimeData[gameId].lastPlayed = Date.now();
    playtimeData[gameId].sessions = (playtimeData[gameId].sessions || 0) + 1;
    playtimeData[gameId].name = session.gameName;
    savePlaytime();
    
    delete activeGameSessions[gameId];
}

function formatPlaytime(seconds) {
    if (!seconds || seconds < 60) return null;
    const hours = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    if (hours > 0) return `${hours}${t('game.hours')} ${mins}${t('game.minutes')}`;
    return `${mins}${t('game.minutes')}`;
}

function formatLastPlayed(timestamp) {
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

// Cleanup sessions on window close
window.addEventListener('beforeunload', () => {
    for (const gameId in activeGameSessions) endGameSession(gameId);
});

// Get the ACTUAL currently logged-in Steam account from registry (native Rust)
async function getCurrentSteamAccount() {
    try {
        return await tauriInvoke('get_current_steam_account');
    } catch (e) {
        return null;
    }
}

function findAccountNameInUsers(users, accountName) {
    if (!accountName) return null;
    for (const steamId of Object.keys(users)) {
        const name = textValue(users[steamId] && users[steamId].AccountName);
        if (name && name.toLowerCase() === textValue(accountName).toLowerCase()) return name;
    }
    return null;
}

async function getActiveSteamSession(users) {
    const steamRunning = await ipcRenderer.invoke('is-process-running', 'steam.exe');
    if (!steamRunning) {
        return { active: false, accountName: null, steamRunning: false, personaName: null };
    }

    let accountName = await getCurrentSteamAccount();
    accountName = findAccountNameInUsers(users, accountName);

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

    return {
        active: !!accountName,
        accountName,
        personaName,
        steamRunning: true
    };
}

// Auto-detected ownership map: appId -> accountName
let gameOwnershipMap = {};
let _ownershipMapCacheKey = '';

// Build a complete game ownership map + account stats in native Rust
async function buildGameOwnershipMap() {
    const idsKey = Object.keys(loginUsers || {}).sort().join(',');
    const cacheKey = `${steamPath || ''}|${idsKey}`;
    if (cacheKey === _ownershipMapCacheKey) {
        return;
    }

    gameOwnershipMap = {};
    accountStats = {};
    if (!steamPath || Object.keys(loginUsers).length === 0) return;

    const idToAccount = {};
    for (const steamId of Object.keys(loginUsers)) {
        if (loginUsers[steamId] && loginUsers[steamId].AccountName) {
            idToAccount[steamId] = loginUsers[steamId].AccountName;
        }
    }

    try {
        const res = await tauriInvoke('build_game_ownership_map', { idToAccount });
        if (res && typeof res === 'object') {
            gameOwnershipMap = asPlainObject(res.ownershipMap);
            accountStats = asPlainObject(res.accountStats);
        }
    } catch (e) {
        console.error('[Ownership Map] Rust scan failed:', e);
    }

    _ownershipMapCacheKey = cacheKey;
    console.log(`[Ownership Map] Rebuilt: ${Object.keys(gameOwnershipMap).length} game-account links`);
}

// Resolve game owner: manual > ACF LastOwner > auto-detected map
function resolveGameAccount(gameId, ownerId) {
    // Priority 1: Manual mapping
    if (gameAccounts[gameId]) {
        return gameAccounts[gameId];
    }
    
    // Priority 2: LastOwner from ACF file
    if (ownerId && ownerId !== "0" && ownerId !== "null" && ownerId !== "") {
        if (loginUsers[ownerId]) {
            return loginUsers[ownerId].AccountName;
        }
        // Try as SteamID32 -> SteamID64
        try {
            const steamId64 = BigInt(ownerId) > BigInt("76561197960265728") 
                ? ownerId 
                : (BigInt(ownerId) + BigInt("76561197960265728")).toString();
            if (loginUsers[steamId64]) {
                return loginUsers[steamId64].AccountName;
            }
        } catch(e) {}
    }
    
    // Priority 3: Auto-detected ownership map (userdata + localconfig)
    if (gameOwnershipMap[gameId]) {
        return gameOwnershipMap[gameId];
    }
    
    return null;
}

let isGameBoosterEnabled = localStorage.getItem('nexus_game_booster') === 'true';
let _dropdownCloseHandler = null;

// Game Booster - Default process list
const defaultBoosterProcesses = [
    { name: 'chrome.exe', label: 'Google Chrome', icon: 'fa-brands fa-chrome', enabled: true },
    { name: 'msedge.exe', label: 'Microsoft Edge', icon: 'fa-brands fa-edge', enabled: true },
    { name: 'brave.exe', label: 'Brave', icon: 'fa-solid fa-shield-halved', enabled: true },
    { name: 'firefox.exe', label: 'Firefox', icon: 'fa-brands fa-firefox-browser', enabled: false },
    { name: 'opera.exe', label: 'Opera GX', icon: 'fa-brands fa-opera', enabled: false },
    { name: 'discord.exe', label: 'Discord', icon: 'fa-brands fa-discord', enabled: false },
    { name: 'Spotify.exe', label: 'Spotify', icon: 'fa-brands fa-spotify', enabled: false },
    { name: 'Teams.exe', label: 'Microsoft Teams', icon: 'fa-brands fa-microsoft', enabled: false },
    { name: 'onedrive.exe', label: 'OneDrive', icon: 'fa-solid fa-cloud', enabled: true },
    { name: 'Telegram.exe', label: 'Telegram', icon: 'fa-brands fa-telegram', enabled: false },
];

let boosterProcesses = [];
try {
    const saved = localStorage.getItem('nexus_booster_processes');
    if (saved) {
        boosterProcesses = JSON.parse(saved);
        // Merge any new default processes not in saved list
        defaultBoosterProcesses.forEach(dp => {
            if (!boosterProcesses.find(p => p.name === dp.name)) {
                boosterProcesses.push(dp);
            }
        });
    } else {
        boosterProcesses = JSON.parse(JSON.stringify(defaultBoosterProcesses));
    }
} catch(e) {
    boosterProcesses = JSON.parse(JSON.stringify(defaultBoosterProcesses));
}

function saveBoosterProcesses() {
    localStorage.setItem('nexus_booster_processes', JSON.stringify(boosterProcesses));
}

async function getMemoryInfo() {
    try {
        const stats = await ipcRenderer.invoke('get-system-stats');
        if (stats && stats.ram) {
            return {
                totalGB: stats.ram.totalGB,
                usedGB: stats.ram.usedGB,
                freeGB: stats.ram.freeGB || '0.0',
                percent: stats.ram.usagePercent
            };
        }
    } catch (e) {}
    return { totalGB: '0.0', usedGB: '0.0', freeGB: '0.0', percent: 0 };
}

async function updateMemoryUI() {
    const mem = await getMemoryInfo();
    const memText = document.getElementById('memoryUsageText');
    const memBar = document.getElementById('memoryBar');
    if (memText) memText.textContent = `${mem.usedGB} GB / ${mem.totalGB} GB (${mem.percent}%)`;
    if (memBar) {
        memBar.style.width = `${mem.percent}%`;
        if (mem.percent > 85) {
            memBar.style.background = 'var(--danger)';
        } else if (mem.percent > 65) {
            memBar.style.background = '#f59e0b';
        } else {
            memBar.style.background = 'var(--success)';
        }
    }
}

async function runGameBoost() {
    const enabledProcesses = boosterProcesses.filter(p => p.enabled);
    if (enabledProcesses.length === 0) return { freed: 0, killed: 0 };
    const names = enabledProcesses
        .map(p => textValue(p.name).replace(/"/g, ''))
        .filter(name => /^[\w.\- ]+\.exe$/i.test(name));
    if (names.length === 0) return { freed: 0, killed: 0 };
    try {
        const result = await tauriInvoke('run_game_boost', { processNames: names });
        await updateMemoryUI();
        return result || { freed: 0, killed: 0 };
    } catch (e) {
        console.error('runGameBoost:', e);
        return { freed: 0, killed: 0 };
    }
}

function showBoostStats(freed, killed) {
    const statsEl = document.getElementById('boostStats');
    const statsText = document.getElementById('boostStatsText');
    if (statsEl && statsText) {
        statsText.textContent = t('settings.boost_stats', 'Boost complete')
            .replace('{freed}', String(freed))
            .replace('{killed}', String(killed));
        statsEl.style.display = 'block';
        setTimeout(() => { statsEl.style.display = 'none'; }, 8000);
    }
}

function renderBoosterProcessList() {
    const listEl = document.getElementById('boosterProcessList');
    if (!listEl) return;
    listEl.innerHTML = '';
    if (!Array.isArray(boosterProcesses)) return;
    boosterProcesses.forEach((proc, index) => {
        if (!proc || typeof proc !== 'object') return;
        const item = document.createElement('div');
        item.className = 'booster-process-item';
        item.style.cssText = `display: flex; align-items: center; gap: 0.6rem; padding: 0.6rem 0.8rem; background: ${proc.enabled ? 'rgba(59,130,246,0.08)' : 'rgba(255,255,255,0.02)'}; border: 1px solid ${proc.enabled ? 'rgba(59,130,246,0.2)' : 'var(--border)'}; border-radius: 10px; cursor: pointer; transition: all 0.2s; user-select: none;`;
        const icon = /^[a-z0-9\-\s]+$/i.test(textValue(proc.icon)) ? proc.icon : 'fa-solid fa-circle';
        item.innerHTML = `
            <i class="${icon}" style="font-size: 1.1rem; width: 20px; text-align: center; color: ${proc.enabled ? 'var(--primary)' : 'var(--text-muted)'};"></i>
            <span style="flex: 1; font-size: 0.85rem; color: ${proc.enabled ? 'var(--text-main)' : 'var(--text-muted)'};">${escapeHtml(proc.label)}</span>
            <i class="fa-solid ${proc.enabled ? 'fa-toggle-on' : 'fa-toggle-off'}" style="font-size: 1.2rem; color: ${proc.enabled ? 'var(--primary)' : 'var(--text-muted)'};"></i>
        `;
        item.addEventListener('click', () => {
            boosterProcesses[index].enabled = !boosterProcesses[index].enabled;
            saveBoosterProcesses();
            renderBoosterProcessList();
        });
        item.addEventListener('mouseenter', () => { item.style.background = proc.enabled ? 'rgba(59,130,246,0.15)' : 'rgba(255,255,255,0.05)'; });
        item.addEventListener('mouseleave', () => { item.style.background = proc.enabled ? 'rgba(59,130,246,0.08)' : 'rgba(255,255,255,0.02)'; });
        listEl.appendChild(item);
    });
}

document.addEventListener('DOMContentLoaded', async () => {
    await appInitPromise;
    applyTranslations();
    ipcRenderer.invoke('set-tray-lang', currentLang).catch(() => {});

    // Nav menu switching
    const navItems = document.querySelectorAll('.nav-item');
    const viewSections = document.querySelectorAll('.view-section');
    
    navItems.forEach(item => {
        item.addEventListener('click', (e) => {
            e.preventDefault();
            navItems.forEach(nav => nav.classList.remove('active'));
            item.classList.add('active');
            
            const target = item.getAttribute('data-target');
            
            viewSections.forEach(section => {
                section.style.display = 'none';
                section.classList.remove('active');
            });
            
            const targetSection = document.getElementById(`view-${target}`);
            if (targetSection) {
                targetSection.style.display = 'block';
                targetSection.classList.add('active');
                
                // Update header title using i18n keys
                const titleEl = document.querySelector('.header-text h1') || document.querySelector('.header-title h1');
                const descEl = document.querySelector('.header-text p') || document.querySelector('.header-title p');
                
                if (titleEl && descEl) {
                    titleEl.innerText = t(`header.${target}_title`);
                    descEl.innerText = t(`header.${target}_desc`);
                }
                
                // Lazy-load games list when first visited
                if (target === 'games') {
                    const grid = document.getElementById('installedGamesGrid');
                    if (grid && grid.children.length <= 1) {
                        loadInstalledGames();
                    }
                }
            }
        });
    });

    // Unified Launcher Logic
    const launchBtns = document.querySelectorAll('.launch-platform-btn');
    launchBtns.forEach(btn => {
        const launchLabel = btn.getAttribute('data-i18n-label') ? t(btn.getAttribute('data-i18n-label')) : t('launcher.launch');
        btn.setAttribute('data-launch-label', launchLabel);
        btn.textContent = launchLabel;
        btn.addEventListener('click', () => {
            const platform = btn.getAttribute('data-platform');
            btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${t('launcher.launching')}`;

            ipcRenderer.invoke('launch-platform', platform).catch((e) => console.error(e));

            setTimeout(() => {
                btn.innerHTML = btn.getAttribute('data-launch-label') || t('launcher.launch');
            }, 2000);
        });
    });

    // Backup Logic
    const btnBackup = document.getElementById('btnBackup');
    const btnRestore = document.getElementById('btnRestore');
    const btnOpenBackupFolder = document.getElementById('btnOpenBackupFolder');
    const btnExportBackup = document.getElementById('btnExportBackup');
    const btnImportBackup = document.getElementById('btnImportBackup');
    const backupStatus = document.getElementById('backupStatus');

    if (btnOpenBackupFolder) {
        btnOpenBackupFolder.addEventListener('click', () => {
            tauriInvoke('open_backup_folder').catch((e) => console.error(e));
        });
    }

    if (btnExportBackup) {
        btnExportBackup.addEventListener('click', async () => {
            btnExportBackup.disabled = true;
            const origHtml = btnExportBackup.innerHTML;
            btnExportBackup.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${t('backup.backing_up')}`;
            try {
                const payload = buildBackupPayload();
                const res = await tauriInvoke('export_backup_file', { payload });
                if (res && res.cancelled) return;
                if (!res || !res.success) throw new Error((res && res.error) || t('backup.error'));
                if (backupStatus) {
                    backupStatus.innerText = `${t('backup.export_success')} (${res.path || ''})`;
                    backupStatus.style.color = 'var(--success)';
                }
                showToast(t('backup.export_success'), 'success', { title: t('backup.export') });
            } catch (err) {
                console.error(err);
                if (backupStatus) {
                    backupStatus.innerText = t('backup.error');
                    backupStatus.style.color = 'var(--danger)';
                }
                showToast(err.message || t('backup.error'), 'error');
            } finally {
                btnExportBackup.disabled = false;
                btnExportBackup.innerHTML = origHtml;
            }
        });
    }

    if (btnImportBackup) {
        btnImportBackup.addEventListener('click', async () => {
            if (!(await askConfirm(t('backup.import_confirm'), { title: t('backup.import'), confirmText: t('modal.confirm') }))) return;
            btnImportBackup.disabled = true;
            const origHtml = btnImportBackup.innerHTML;
            btnImportBackup.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${t('backup.restoring')}`;
            try {
                const res = await tauriInvoke('import_backup_file');
                if (res && res.cancelled) return;
                if (!res || !res.success) throw new Error((res && res.error) || t('backup.error'));
                const applied = applyRestoredBackupData(res.data, true);
                if (!applied) throw new Error(t('backup.error'));
                if (backupStatus) {
                    backupStatus.innerText = t('backup.import_success');
                    backupStatus.style.color = 'var(--success)';
                }
                showToast(t('backup.import_success'), 'success', { title: t('backup.import') });
                await loadSteamAccounts();
                if (typeof renderPlatformAccountsSections === 'function') await renderPlatformAccountsSections();
            } catch (err) {
                console.error(err);
                if (backupStatus) {
                    backupStatus.innerText = err.message || t('backup.error');
                    backupStatus.style.color = 'var(--danger)';
                }
                showToast(err.message || t('backup.error'), 'error');
            } finally {
                btnImportBackup.disabled = false;
                btnImportBackup.innerHTML = origHtml;
            }
        });
    }

    if (btnBackup) {
        btnBackup.addEventListener('click', async () => {
            btnBackup.disabled = true;
            btnBackup.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${t('backup.backing_up')}`;
            const setStatus = (text, color) => {
                if (!backupStatus) return;
                backupStatus.innerText = text;
                if (color) backupStatus.style.color = color;
            };
            setStatus(t('backup.steam_copying'));
            
            try {
                await runAutoBackup({ includeSteam: true, forceSteam: true });
                setStatus(t('backup.steam_success'), 'var(--success)');
                showToast(t('toast.backup_success'), 'success', { title: t('backup.title') });
            } catch (err) {
                console.error(err);
                setStatus(t('backup.error'), 'var(--danger)');
                showToast(t('toast.backup_failed'), 'error');
            } finally {
                btnBackup.disabled = false;
                btnBackup.innerHTML = `<i class="fa-solid fa-copy"></i> <span data-i18n="backup.steam_backup_btn">${t('backup.steam_backup_btn')}</span>`;
            }
        });
    }

    if (btnRestore) {
        btnRestore.addEventListener('click', async () => {
            const setStatus = (text, color) => {
                if (!backupStatus) return;
                backupStatus.innerText = text;
                if (color) backupStatus.style.color = color;
            };

            btnRestore.disabled = true;
            btnRestore.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${t('backup.restoring')}`;
            setStatus(t('backup.steam_restoring'));

            const restoreBtnHtml = `<i class="fa-solid fa-rotate-left"></i> <span data-i18n="backup.steam_restore_btn">${t('backup.steam_restore_btn')}</span>`;
            try {
                const res = await tauriInvoke('restore_backup');
                if (!res || !res.success) {
                    if (res && res.error === 'no_backup') {
                        setStatus(t('backup.steam_no_backup'), 'var(--danger)');
                        return;
                    }
                    throw new Error((res && res.error) || 'nothing restored');
                }
                const appRestored = applyRestoredBackupData(res.appBackupData);
                if (!res.steamRestored && !appRestored) throw new Error('nothing restored');

                setStatus(t('backup.steam_restore_success'), 'var(--success)');
                showToast(t('toast.restore_success'), 'success');
                await loadSteamAccounts();
                if (typeof renderPlatformAccountsSections === 'function') await renderPlatformAccountsSections();
            } catch (err) {
                console.error(err);
                setStatus(t('backup.error'), 'var(--danger)');
            } finally {
                btnRestore.disabled = false;
                btnRestore.innerHTML = restoreBtnHtml;
            }
        });
    }

    // Refresh Button Logic
    const refreshBtn = document.getElementById('refreshAccountsBtn');
    if (refreshBtn) {
        refreshBtn.addEventListener('click', async () => {
            const icon = refreshBtn.querySelector('i');
            if (icon) icon.classList.add('fa-spin');
            refreshBtn.disabled = true;
            try {
                await loadSteamAccounts();
                if (typeof renderPlatformAccountsSections === 'function') {
                    await renderPlatformAccountsSections();
                }
            } catch (e) { console.error(e); }
            setTimeout(() => {
                if (icon) icon.classList.remove('fa-spin');
                refreshBtn.disabled = false;
            }, 500);
        });
    }

    // Modal Logic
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

    function generateAutoPlatformAccountName(platform) {
        const base = PLATFORM_META?.[platform]?.name || platform;
        const existing = Array.isArray(platformAccountsCatalog?.[platform]) ? platformAccountsCatalog[platform] : [];
        let i = 1;
        while (existing.includes(`${base} ${i}`)) i++;
        return `${base} ${i}`;
    }

    function resetSaveSessionUi() {
        isSavingPlatformSession = false;
        if (saveSessionBtn) {
            saveSessionBtn.disabled = false;
            saveSessionBtn.innerHTML = `<i class="fa-solid fa-floppy-disk"></i> <span>${t('modal.save_session')}</span>`;
        }
        if (addAccountModalPanel) addAccountModalPanel.classList.remove('add-account-modal--busy');
        if (addModalBusyText) addModalBusyText.style.display = 'none';
        if (otherAccountNameInput) {
            otherAccountNameInput.disabled = false;
            otherAccountNameInput.readOnly = false;
        }
    }

    function setAddModalPlatform(plat) {
        selectedAddPlatform = plat;
        platformSelectBtns.forEach(b => {
            const active = b.getAttribute('data-plat') === plat;
            b.classList.toggle('active', active);
            b.style.borderColor = active ? 'var(--primary)' : 'var(--border)';
            b.style.background = '';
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
    }

    window.openAddAccountModal = function openAddAccountModal(plat = 'epic') {
        if (!addAccountModal) return;
        // Ensure other overlays don't block typing/clicks
        document.getElementById('notesModalOverlay')?.remove();
        document.getElementById('gameInfoOverlay')?.remove();
        addAccountModal.style.zIndex = '100000';
        resetSaveSessionUi();
        setAddModalPlatform(plat);
        addAccountModal.classList.add('active');
    };

    function closeAddAccountModal() {
        if (isSavingPlatformSession) return;
        addAccountModal?.classList.remove('active');
        resetSaveSessionUi();
    }

    if (addAccountBtn && addAccountModal) {
        addAccountBtn.addEventListener('click', () => window.openAddAccountModal('epic'));
    }

    if (addAccountModal) {
        addAccountModal.addEventListener('click', (e) => {
            if (e.target === addAccountModal) closeAddAccountModal();
        });
    }
    if (addAccountModalPanel) {
        addAccountModalPanel.addEventListener('click', (e) => e.stopPropagation());
    }

    cancelAddModalBtn?.addEventListener('click', closeAddAccountModal);
    okAddModalBtn?.addEventListener('click', closeAddAccountModal);
    openLauncherFromAddModalBtn?.addEventListener('click', () => {
        try { launchPlatformApp(selectedAddPlatform); } catch (e) {}
        showToast(t('modal.open_launcher_hint'), 'info', { duration: 3500 });
        setTimeout(() => otherAccountNameInput?.focus(), 200);
    });

    // Any launcher: clear the local session (without a server-side sign-out) and
    // reopen it on the login screen so a NEW account can be added and then saved.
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
            const res = await ipcRenderer.invoke('platform-prepare-new-account', selectedAddPlatform);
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
    document.querySelectorAll('#addAccountModal .close-modal').forEach(btn => {
        btn.addEventListener('click', closeAddAccountModal);
    });

    platformSelectBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const plat = btn.getAttribute('data-plat');
            setAddModalPlatform(plat);
            if (plat !== 'steam' && otherAccountNameInput && !otherAccountNameInput.value.trim()) {
                otherAccountNameInput.value = '';
            }
        });
    });

    ipcRenderer.on('platform-session-progress', (_e, data) => {
        if (!addModalBusyText || !data) return;
        addModalBusyText.style.display = 'block';
        addModalBusyText.textContent = t('modal.saving_session');
    });

    if (saveSessionBtn) {
        saveSessionBtn.addEventListener('click', async () => {
            if (isSavingPlatformSession) return;
            let accName = (otherAccountNameInput?.value || '').trim();
            if (!accName) {
                accName = generateAutoPlatformAccountName(selectedAddPlatform);
                if (otherAccountNameInput) otherAccountNameInput.value = accName;
            }
            if (!isSafeAccountName(accName)) {
                showToast(t('modal.invalid_name'), 'warning');
                return;
            }

            isSavingPlatformSession = true;
            saveSessionBtn.disabled = true;
            saveSessionBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${t('common.loading')}`;
            if (addAccountModalPanel) addAccountModalPanel.classList.add('add-account-modal--busy');
            if (addModalBusyText) {
                addModalBusyText.style.display = 'block';
                addModalBusyText.textContent = t('modal.saving_session');
            }

            let saved = false;
            try {
                const res = await ipcRenderer.invoke('save-platform-session', selectedAddPlatform, accName);
                if (res && res.success) {
                    mergePlatformAccountList(selectedAddPlatform, [accName]);
                    if (res.needsNewLogin) {
                        const msg = currentLang === 'ar'
                            ? `تم فتح ديسكورد على شاشة الدخول — سجّل دخولك بحساب (${accName}) وسيحفظ تلقائياً!`
                            : `Discord opened on login screen — sign in to (${accName}) and it will auto-save!`;
                        showToast(msg, 'info', { duration: 7000 });
                    } else {
                        const saveMsg = selectedAddPlatform === 'epic'
                            ? t('platform.epic_save_hint')
                            : t('toast.session_saved');
                        showToast(saveMsg, 'success', { duration: selectedAddPlatform === 'epic' ? 6000 : 3500 });
                    }
                    saved = true;
                    await loadSteamAccounts();
                    if (typeof renderPlatformAccountsSections === 'function') await renderPlatformAccountsSections();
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

    // Settings Logic
    const toggleAutoStartBtn = document.getElementById('toggleAutoStart');
    if (toggleAutoStartBtn) {
        // Get initial state
        ipcRenderer.invoke('get-autostart').then(isEnabled => {
            updateAutoStartBtn(toggleAutoStartBtn, isEnabled);
        });

        toggleAutoStartBtn.addEventListener('click', async () => {
            const currentState = toggleAutoStartBtn.classList.contains('active-acc-btn');
            toggleAutoStartBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
            try {
                const newState = await ipcRenderer.invoke('set-autostart', !currentState);
                updateAutoStartBtn(toggleAutoStartBtn, newState);
            } catch (e) {
                updateAutoStartBtn(toggleAutoStartBtn, currentState);
                showToast(e.message || t('common.error'), 'error');
            }
        });
    }

    function updateAutoStartBtn(btn, isEnabled) {
        if (isEnabled) {
            btn.innerHTML = `<i class="fa-solid fa-toggle-on"></i> <span data-i18n="settings.enabled">${t('settings.enabled')}</span>`;
            btn.classList.add('active-acc-btn');
        } else {
            btn.innerHTML = `<i class="fa-solid fa-toggle-off"></i> <span data-i18n="settings.disabled">${t('settings.disabled')}</span>`;
            btn.classList.remove('active-acc-btn');
        }
    }

    // Windows Tray Notifications Toggle & Test Button
    const toggleTrayNotifBtn = document.getElementById('toggleTrayNotifications');
    const testTrayNotifBtn = document.getElementById('testTrayNotificationBtn');
    const initialTrayNotif = localStorage.getItem('nexus_tray_notifications') !== 'false';
    tauriInvoke('set_tray_notifications_enabled', { enabled: initialTrayNotif }).catch(() => {});
    if (toggleTrayNotifBtn) {
        updateAutoStartBtn(toggleTrayNotifBtn, initialTrayNotif);
        toggleTrayNotifBtn.addEventListener('click', async () => {
            const nextState = !toggleTrayNotifBtn.classList.contains('active-acc-btn');
            localStorage.setItem('nexus_tray_notifications', String(nextState));
            updateAutoStartBtn(toggleTrayNotifBtn, nextState);
            await tauriInvoke('set_tray_notifications_enabled', { enabled: nextState }).catch(() => {});
        });
    }
    if (testTrayNotifBtn) {
        testTrayNotifBtn.addEventListener('click', async () => {
            testTrayNotifBtn.disabled = true;
            try {
                const res = await tauriInvoke('send_windows_notification', {
                    title: 'Nexus Switcher',
                    body: t('settings.test_notification_body')
                });
                if (!res || !res.success) {
                    showToast((res && res.error) || t('common.error'), 'error');
                }
            } catch (e) {
                showToast(e.message || t('common.error'), 'error');
            } finally {
                setTimeout(() => { testTrayNotifBtn.disabled = false; }, 1200);
            }
        });
    }

    // Filter & Search Logic
    const searchInput = document.getElementById('gameSearchInput');
    const platformFilter = document.getElementById('platformFilter');
    
    function filterGames() {
        if (!searchInput || !platformFilter) return;
        const query = (searchInput.value || '').toLowerCase();
        const platform = platformFilter.value;
        const gameCards = document.querySelectorAll('#installedGamesGrid .account-card');
        
        gameCards.forEach(card => {
            const btn = card.querySelector('.launch-game-btn');
            if (!btn) return;
            
            const matchName = card.innerText.toLowerCase().includes(query);
            const cardPlatform = btn.getAttribute('data-platform');
            const matchPlatform = platform === 'all' || cardPlatform === platform;
            
            if (matchName && matchPlatform) {
                card.style.display = ''; // keep CSS display (flex in list view)
            } else {
                card.style.display = 'none';
            }
        });
    }

    if (searchInput) searchInput.addEventListener('input', filterGames);
    if (platformFilter) platformFilter.addEventListener('change', filterGames);

    // Theme Logic
    const colorBtns = document.querySelectorAll('.color-btn');
    const root = document.documentElement;
    
    // Load saved theme
    // Migrate swatch colors saved by the old Fluent palette to the iOS palette
    const LEGACY_THEME_COLORS = { '#60cdff': '#0a84ff', '#6ccb5f': '#30d158', '#ff99a4': '#ff375f', '#b794f6': '#bf5af2', '#fce100': '#ff9f0a' };
    const storedColor = localStorage.getItem('nexus_theme_color');
    if (storedColor && LEGACY_THEME_COLORS[storedColor]) {
        localStorage.setItem('nexus_theme_color', LEGACY_THEME_COLORS[storedColor]);
    }
    const savedColor = localStorage.getItem('nexus_theme_color');
    if (savedColor) {
        root.style.setProperty('--primary', savedColor);
        updateColorButtons(savedColor);
    }
    
    colorBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const color = btn.getAttribute('data-color');
            root.style.setProperty('--primary', color);
            localStorage.setItem('nexus_theme_color', color);
            updateColorButtons(color);
        });
    });
    
    function updateColorButtons(activeColor) {
        colorBtns.forEach(btn => {
            if (btn.getAttribute('data-color') === activeColor) {
                btn.style.border = '2px solid white';
                btn.style.transform = 'scale(1.1)';
            } else {
                btn.style.border = '2px solid transparent';
                btn.style.transform = 'scale(1)';
            }
        });
    }

    // View Toggle Logic
    // Scope to real view-mode buttons only: the language pills reuse the
    // .view-toggle-btn class but carry data-lang (no data-view). Selecting them
    // here made switching language run applyViewMode(null), which reset the grid
    // and saved "null" into nexus_view_mode.
    const viewBtns = document.querySelectorAll('.view-toggle-btn[data-view]');
    const gridsToToggle = ['accountsGrid', 'installedGamesGrid'];

    // Load saved view (sanitize any legacy corrupted value)
    const savedView = localStorage.getItem('nexus_view_mode') === 'list' ? 'list' : 'grid';
    applyViewMode(savedView);
    
    viewBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const view = btn.getAttribute('data-view');
            applyViewMode(view);
            localStorage.setItem('nexus_view_mode', view);
        });
    });
    
    function applyViewMode(view) {
        // Update buttons
        viewBtns.forEach(btn => {
            if (btn.getAttribute('data-view') === view) {
                btn.classList.add('active');
                btn.style.color = 'var(--primary)';
            } else {
                btn.classList.remove('active');
                btn.style.color = 'var(--text-muted)';
            }
        });
        
        // Update grids
        gridsToToggle.forEach(gridId => {
            const grid = document.getElementById(gridId);
            if (grid) {
                if (view === 'list') {
                    grid.classList.add('list-view');
                } else {
                    grid.classList.remove('list-view');
                }
            }
        });
    }

    // Game Booster UI Logic
    const toggleGameBoosterBtn = document.getElementById('toggleGameBooster');
    const boosterSection = document.getElementById('boosterSection');
    const manualBoostBtn = document.getElementById('manualBoostBtn');

    function updateGameBoosterUI() {
        if (toggleGameBoosterBtn) {
            if (isGameBoosterEnabled) {
                toggleGameBoosterBtn.innerHTML = `<i class="fa-solid fa-rocket" style="color: var(--success);"></i> <span data-i18n="settings.enabled" style="color: var(--success);">${t('settings.enabled')}</span>`;
                toggleGameBoosterBtn.style.borderColor = 'var(--success)';
                toggleGameBoosterBtn.style.background = 'rgba(16,185,129,0.1)';
                if (boosterSection) boosterSection.style.display = 'block';
            } else {
                toggleGameBoosterBtn.innerHTML = `<i class="fa-solid fa-power-off"></i> <span data-i18n="settings.disabled">${t('settings.disabled')}</span>`;
                toggleGameBoosterBtn.style.borderColor = 'var(--border)';
                toggleGameBoosterBtn.style.background = 'rgba(255,255,255,0.05)';
                if (boosterSection) boosterSection.style.display = 'none';
            }
        }
    }
    
    if (toggleGameBoosterBtn) {
        toggleGameBoosterBtn.addEventListener('click', () => {
            isGameBoosterEnabled = !isGameBoosterEnabled;
            localStorage.setItem('nexus_game_booster', isGameBoosterEnabled);
            updateGameBoosterUI();
            renderBoosterProcessList();
        });
        updateGameBoosterUI();
        renderBoosterProcessList();
    }

    // Manual Boost Button
    if (manualBoostBtn) {
        manualBoostBtn.addEventListener('click', async () => {
            const origHtml = manualBoostBtn.innerHTML;
            manualBoostBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${t('game.boosting')}`;
            manualBoostBtn.style.pointerEvents = 'none';
            try {
                const result = await runGameBoost();
                showBoostStats(result.freed, result.killed);
            } finally {
                manualBoostBtn.innerHTML = origHtml;
                manualBoostBtn.style.pointerEvents = 'all';
            }
        });
    }

    // Account Search & Steam Launch Mode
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
            steamLaunchMode = ['normal', 'silent', 'nofriends', 'bigpicture'].includes(mode) ? mode : 'normal';
            localStorage.setItem('nexus_steam_launch_mode', steamLaunchMode);
            modeBtns.forEach(b => b.classList.toggle('active', b.getAttribute('data-steam-mode') === steamLaunchMode));
            tauriInvoke('set_steam_launch_mode', { mode: steamLaunchMode }).catch(() => {});
        };
        applySteamLaunchMode(localStorage.getItem('nexus_steam_launch_mode') || 'normal');
        modeBtns.forEach(btn => {
            btn.addEventListener('click', () => applySteamLaunchMode(btn.getAttribute('data-steam-mode')));
        });
    }

    // Listen for Quick-Switch events triggered from the System Tray
    tauriListen('tray-account-switched', async (_e, data) => {
        if (!data) return;
        if (data.success) {
            showToast(`${t('toast.account_switched')}: ${data.accountName || ''}`, 'success', { duration: 3500 });
        } else {
            showToast(t('toast.account_switch_failed'), 'error');
        }
        setTimeout(async () => {
            await loadSteamAccounts();
            if (typeof renderPlatformAccountsSections === 'function') {
                await renderPlatformAccountsSections();
            }
        }, 1200);
    });

    // Kill All Launchers (Header button + Tray listener)
    const formatKillLaunchersMsg = (res) => {
        const closed = Array.isArray(res?.closedLaunchers) ? res.closedLaunchers : [];
        if (closed.length === 0) return { text: t('header.kill_launchers_none'), type: 'info' };
        const names = closed.join(', ');
        const freed = Number(res?.freedMB || 0);
        const tpl = freed > 0 ? t('header.kill_launchers_freed') : t('header.kill_launchers_done');
        const text = tpl
            .replace('{count}', String(closed.length))
            .replace('{names}', names)
            .replace('{freed}', String(freed));
        return { text, type: 'success' };
    };

    const killAllLaunchersBtn = document.getElementById('killAllLaunchersBtn');
    if (killAllLaunchersBtn) {
        killAllLaunchersBtn.addEventListener('click', async () => {
            const ok = await askConfirm(t('header.kill_launchers_confirm'), {
                title: t('header.kill_launchers'),
                confirmText: t('header.kill_launchers'),
                danger: true
            });
            if (!ok) return;
            const origHtml = killAllLaunchersBtn.innerHTML;
            killAllLaunchersBtn.disabled = true;
            killAllLaunchersBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>${escapeHtml(t('header.kill_launchers_working'))}</span>`;
            try {
                const res = await tauriInvoke('kill_all_launchers');
                const { text, type } = formatKillLaunchersMsg(res);
                showToast(text, type, { title: t('header.kill_launchers'), duration: 5000 });
                await checkSteamStatus();
                await loadSteamAccounts();
                if (typeof renderPlatformAccountsSections === 'function') {
                    await renderPlatformAccountsSections();
                }
                tauriInvoke('refresh_tray_menu').catch(() => {});
            } catch (e) {
                showToast(e.message || t('common.error'), 'error');
            } finally {
                killAllLaunchersBtn.innerHTML = origHtml;
                killAllLaunchersBtn.disabled = false;
            }
        });
    }

    tauriListen('tray-launchers-killed', async (_e, res) => {
        if (!res) return;
        const { text, type } = formatKillLaunchersMsg(res);
        showToast(text, type, { title: t('header.kill_launchers'), duration: 4500 });
        await checkSteamStatus();
        await loadSteamAccounts();
        if (typeof renderPlatformAccountsSections === 'function') {
            await renderPlatformAccountsSections();
        }
    });

    // Update Checker
    const checkUpdateBtn = document.getElementById('checkUpdateBtn');
    const updateStatus = document.getElementById('updateStatus');
    let unlistenUpdateProgress = null;
    if (checkUpdateBtn) {
        checkUpdateBtn.addEventListener('click', async () => {
            const btnText = typeof t === 'function' ? t('settings.check_updates') : 'البحث عن تحديثات';
            checkUpdateBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> ' + btnText;
            checkUpdateBtn.disabled = true;
            if (updateStatus) updateStatus.innerHTML = '';

            try {
                const res = await ipcRenderer.invoke('check-updates');
                const isAr = typeof currentLang !== 'undefined' ? currentLang === 'ar' : true;
                
                if (res && res.success && updateStatus) {
                    const latest = escapeHtml(res.latest);
                    const current = escapeHtml(res.current);
                    const updateUrl = /^https:\/\//i.test(textValue(res.url)) ? escapeHtml(res.url) : '';
                    const installerUrl = /^https:\/\/github\.com\/kd9s\/nexus-switcher\/releases\/download\/.+\.exe$/i.test(textValue(res.installerUrl))
                        ? escapeHtml(res.installerUrl)
                        : '';
                    const sizeMB = res.installerSize ? ` (${(res.installerSize / (1024 * 1024)).toFixed(1)} MB)` : '';

                    if (res.hasUpdate) {
                        updateStatus.innerHTML = `
                            <div style="padding: 0.85rem; background: rgba(108, 203, 95, 0.1); border: 1px solid rgba(108, 203, 95, 0.3); border-radius: var(--radius-sm);">
                                <strong style="color: var(--success);"><i class="fa-solid fa-circle-check"></i> ${isAr ? 'يتوفر تحديث جديد!' : 'Update Available!'} (v${latest})</strong>
                                <p style="font-size: 0.85rem; color: var(--text-muted); margin-top: 0.25rem;">${isAr ? 'الإصدار الحالي:' : 'Current Version:'} v${current}</p>
                                <div class="update-actions-row">
                                    ${installerUrl ? `<button class="btn btn-primary" id="installUpdateNowBtn" data-installer-url="${installerUrl}" style="padding: 0.45rem 0.85rem; font-size: 0.85rem;">
                                        <i class="fa-solid fa-cloud-arrow-down"></i> ${escapeHtml(t('settings.install_update_now'))}${escapeHtml(sizeMB)}
                                    </button>` : ''}
                                    ${updateUrl ? `<button class="btn" id="downloadUpdateBtn" data-url="${updateUrl}" style="padding: 0.45rem 0.85rem; font-size: 0.85rem;">
                                        <i class="fa-brands fa-github"></i> ${escapeHtml(t('settings.view_on_github'))}
                                    </button>` : ''}
                                </div>
                                <div class="update-progress-wrap" id="updateProgressWrap" style="display: none;">
                                    <div class="update-progress-track"><div class="update-progress-bar" id="updateProgressBar"></div></div>
                                    <div class="update-progress-text" id="updateProgressText">0%</div>
                                </div>
                            </div>
                        `;
                        const installBtn = document.getElementById('installUpdateNowBtn');
                        if (installBtn) {
                            installBtn.addEventListener('click', async () => {
                                const url = installBtn.getAttribute('data-installer-url');
                                if (!url) return;
                                installBtn.disabled = true;
                                const origHtml = installBtn.innerHTML;
                                installBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(t('settings.downloading_update'))}`;
                                const wrap = document.getElementById('updateProgressWrap');
                                const bar = document.getElementById('updateProgressBar');
                                const txt = document.getElementById('updateProgressText');
                                if (wrap) wrap.style.display = 'block';
                                if (bar) bar.style.width = '0%';
                                if (txt) txt.textContent = t('settings.downloading_update');

                                if (typeof unlistenUpdateProgress === 'function') {
                                    unlistenUpdateProgress();
                                    unlistenUpdateProgress = null;
                                }
                                try {
                                    unlistenUpdateProgress = await tauriListen('update-download-progress', (_ev, p) => {
                                        if (!p) return;
                                        const pct = Number(p.percent) || 0;
                                        if (bar) bar.style.width = `${pct}%`;
                                        if (txt) {
                                            const dlMB = ((p.downloaded || 0) / (1024 * 1024)).toFixed(1);
                                            const totMB = p.total ? ` / ${(p.total / (1024 * 1024)).toFixed(1)} MB` : ' MB';
                                            txt.textContent = pct >= 100
                                                ? t('settings.launching_installer')
                                                : `${pct}% (${dlMB}${totMB})`;
                                        }
                                    });
                                    const dlRes = await tauriInvoke('download_and_install_update', { url });
                                    if (!dlRes || !dlRes.success) {
                                        throw new Error((dlRes && dlRes.error) || t('settings.update_download_failed'));
                                    }
                                    installBtn.innerHTML = `<i class="fa-solid fa-check"></i> ${escapeHtml(t('settings.launching_installer'))}`;
                                } catch (err) {
                                    showToast(err.message || t('settings.update_download_failed'), 'error');
                                    installBtn.disabled = false;
                                    installBtn.innerHTML = origHtml;
                                    if (wrap) wrap.style.display = 'none';
                                } finally {
                                    if (typeof unlistenUpdateProgress === 'function') {
                                        unlistenUpdateProgress();
                                        unlistenUpdateProgress = null;
                                    }
                                }
                            });
                        }
                        const downloadBtn = document.getElementById('downloadUpdateBtn');
                        if (downloadBtn) {
                            downloadBtn.addEventListener('click', () => {
                                ipcRenderer.invoke('open-external', downloadBtn.getAttribute('data-url'));
                            });
                        }
                    } else {
                        updateStatus.innerHTML = `
                            <div style="padding: 0.75rem; background: rgba(255, 255, 255, 0.05); border: 1px solid var(--border); border-radius: var(--radius-sm);">
                                <strong><i class="fa-solid fa-check" style="color: var(--text-muted);"></i> ${isAr ? 'أنت تستخدم أحدث إصدار' : 'You are using the latest version'}</strong>
                                <p style="font-size: 0.85rem; color: var(--text-muted); margin-top: 0.25rem;">v${current}</p>
                            </div>
                        `;
                    }
                } else if (updateStatus) {
                    updateStatus.innerHTML = `
                        <div style="padding: 0.75rem; background: rgba(255, 71, 71, 0.1); border: 1px solid rgba(255, 71, 71, 0.3); border-radius: var(--radius-sm);">
                            <strong style="color: var(--danger);"><i class="fa-solid fa-circle-exclamation"></i> ${isAr ? 'حدث خطأ أثناء البحث عن تحديثات' : 'Error checking for updates'}</strong>
                        </div>
                    `;
                }
            } catch (err) {
                const isAr = typeof currentLang !== 'undefined' ? currentLang === 'ar' : true;
                if (updateStatus) updateStatus.innerHTML = `<span style="color: var(--danger);">${isAr ? 'خطأ في الاتصال' : 'Connection error'}</span>`;
            }

            checkUpdateBtn.innerHTML = '<i class="fa-solid fa-arrows-rotate"></i> <span data-i18n="settings.check_updates">' + btnText + '</span>';
            checkUpdateBtn.disabled = false;
        });
    }


    await loadSteamAccounts();
    await renderPlatformAccountsSections();

    // Run automatic backup after initial load and every 30 minutes
    updateAutoBackupLastTimeUI();
    setTimeout(() => runAutoBackup({ includeSteam: true }).catch(() => {}), 4000);
    setInterval(() => runAutoBackup({ includeSteam: true }).catch(() => {}), 30 * 60 * 1000);
});

// NOTE: Automatic polling removed by request. Use refreshAccountsBtn for manual refresh.

function textValue(value) {
    if (value === null || value === undefined) return '';
    return String(value);
}

function escapeHtml(value) {
    return textValue(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function asPlainObject(value) {
    return isPlainObject(value) ? value : {};
}

function normalizeSteamUsers(users) {
    if (!users || typeof users !== 'object' || Array.isArray(users)) return {};
    const result = {};
    for (const steamId of Object.keys(users)) {
        const u = users[steamId];
        if (!u || typeof u !== 'object') continue;
        const accountName = textValue(u.AccountName).trim();
        if (!accountName) continue;
        result[steamId] = {
            ...u,
            AccountName: accountName,
            PersonaName: textValue(u.PersonaName).trim() || accountName,
            MostRecent: textValue(u.MostRecent),
            RememberPassword: textValue(u.RememberPassword),
            AllowAutoLogin: textValue(u.AllowAutoLogin)
        };
    }
    return result;
}

function saveSteamAccountsCatalog() {
    if (steamCatalogFile) {
        writeEncryptedJson(steamCatalogFile, steamAccountsCatalog);
    }
    scheduleAutoBackup();
}

function persistCatalogFromUsers(users) {
    let changed = false;
    for (const steamId of Object.keys(users)) {
        const u = users[steamId];
        if (!u || !u.AccountName) continue;
        if (!steamAccountsCatalog[steamId]) {
            steamAccountsCatalog[steamId] = {};
            changed = true;
        }
        const prev = JSON.stringify(steamAccountsCatalog[steamId]);
        const accountName = textValue(u.AccountName).trim();
        steamAccountsCatalog[steamId] = {
            ...steamAccountsCatalog[steamId],
            AccountName: accountName,
            PersonaName: textValue(u.PersonaName).trim() || steamAccountsCatalog[steamId].PersonaName || accountName,
            MostRecent: u.MostRecent,
            RememberPassword: u.RememberPassword,
            AllowAutoLogin: u.AllowAutoLogin
        };
        if (JSON.stringify(steamAccountsCatalog[steamId]) !== prev) changed = true;
    }
    if (changed) saveSteamAccountsCatalog();
}

function buildDisplayUsers(freshUsers) {
    persistCatalogFromUsers(freshUsers);

    const display = JSON.parse(JSON.stringify(steamAccountsCatalog));

    for (const steamId of Object.keys(freshUsers)) {
        display[steamId] = {
            ...display[steamId],
            ...freshUsers[steamId]
        };
    }

    if (Object.keys(display).length === 0 && Object.keys(freshUsers).length > 0) {
        return { ...freshUsers };
    }

    return display;
}

function snapshotSteamAccountsBeforeSwitch() {
    persistCatalogFromUsers(loginUsers);
    runAutoBackup({ includeSteam: false }).catch(() => {});
}

async function reloadAccountsAfterSwitch() {
    try {
        const delays = [1500, 4000, 8000, 12000];
        for (const ms of delays) {
            await new Promise(r => setTimeout(r, ms));
            await loadSteamAccounts();
            if (typeof renderPlatformAccountsSections === 'function') await renderPlatformAccountsSections();
        }
    } finally {
        isSwitchingAccount = false;
    }
}

async function loadSteamAccounts() {
    steamPath = await ipcRenderer.invoke('get-steam-path');
    const accountsGrid = document.getElementById('accountsGrid');
    if (!steamPath) {
        if (accountsGrid) accountsGrid.innerHTML = `<div class="info-box"><p>${t('steam.path_not_found')}</p></div>`;
        return;
    }

    let freshUsers = {};
    try {
        freshUsers = normalizeSteamUsers(await tauriInvoke('load_steam_vdf_users'));
    } catch (error) {
        console.error('Error reading loginusers.vdf:', error);
    }
    loginUsers = buildDisplayUsers(freshUsers);
    try {
        steamAvatars = asPlainObject(await tauriInvoke('get_steam_avatars', { steamIds: Object.keys(loginUsers) }));
    } catch (e) {
        steamAvatars = {};
    }
    await renderAccountsGrid(loginUsers);
}

function getAccountAvatarHtml(steamId, personaName) {
    const initial = (textValue(personaName) || '?').charAt(0).toUpperCase();
    const dataUrl = steamAvatars[steamId];
    if (dataUrl && typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
        return `<img src="${dataUrl}" alt="">`;
    }
    return `<span>${initial}</span>`;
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
        const stats = accountStats[activeSteamId] || { gameCount: 0, walletBalance: null };
        const avatarHtml = getAccountAvatarHtml(activeSteamId, personaName);
        let walletLine = '';
        const walletCents = parseInt(stats.walletBalance, 10);
        if (!Number.isNaN(walletCents)) {
            const balance = (walletCents / 100).toFixed(2);
            walletLine = `<span class="meta-item"><i class="fa-solid fa-wallet"></i> ${balance}</span>`;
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
            if (profileId) ipcRenderer.invoke('open-external', `https://steamcommunity.com/profiles/${profileId}/`);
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
        ? `<button class="btn btn-primary" id="scrollToAccountsBtn" type="button">
                <i class="fa-solid fa-arrow-down"></i> ${t('steam.show_accounts')}
           </button>`
        : `<button class="btn btn-primary" id="openSteamLoginBtn" type="button">
                <i class="fa-brands fa-steam"></i> ${t('steam.open_steam_login')}
           </button>`;

    heroEl.innerHTML = `
        <div class="session-hero session-hero--idle${compactClass}">
            <div class="session-hero-bg"></div>
            <div class="session-hero-content">
                <div class="session-hero-icon-wrap"><i class="fa-brands fa-steam"></i></div>
                <div class="session-hero-info">
                    <span class="session-badge ${badgeClass}">${steamStatus}</span>
                    <h2>${t('steam.no_session_title')}</h2>
                    <p style="color: var(--text-muted); font-size: 0.9rem; margin: 0; max-width: 520px;">${idleDesc}</p>
                </div>
                <div class="session-hero-actions">
                    ${ctaHtml}
                </div>
            </div>
        </div>`;
    document.getElementById('openSteamLoginBtn')?.addEventListener('click', () => ipcRenderer.invoke('launch-platform', 'steam'));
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
    const stats = accountStats[steamId] || { gameCount: 0, walletBalance: null };
    const noteText = accountNotes[steamId];
    const hasNotes = typeof noteText === 'string' && noteText.trim().length > 0;
    const avatarHtml = getAccountAvatarHtml(steamId, personaName);

    let walletHtml = '';
    const walletCents = parseInt(stats.walletBalance, 10);
    if (!Number.isNaN(walletCents)) {
        const balance = (walletCents / 100).toFixed(2);
        walletHtml = `<span class="stat-pill" title="${t('account.wallet_balance')}"><i class="fa-solid fa-wallet"></i> ${balance}</span>`;
    }

    let actionHtml;
    let loginHint = '';
    if (isCurrent) {
        actionHtml = `<button class="btn btn-switch disabled" disabled><i class="fa-solid fa-circle-check"></i> ${t('account.logged_in')}</button>`;
    } else if (!hasActiveSession) {
        actionHtml = `<button class="btn btn-login-acc login-acc-btn" data-account="${safeAccount}">
            <i class="fa-solid fa-right-to-bracket"></i> ${t('account.login')}
        </button>`;
        loginHint = `<p class="card-login-hint">${t('account.login_hint')}</p>`;
    } else {
        actionHtml = `<button class="btn btn-switch-acc switch-acc-btn" data-account="${safeAccount}">
            <i class="fa-solid fa-arrow-right-arrow-left"></i> ${t('account.switch')}
        </button>`;
    }

    const card = document.createElement('div');
    card.className = `account-card${pickMode ? ' account-card--pick' : ''}${hasActiveSession && !isCurrent ? ' account-card--other' : ''}${isCurrent ? ' active-account' : ''}`;
    card.setAttribute('data-search', `${personaName} ${user.AccountName} ${steamId} steam ${noteText || ''}`.toLowerCase());

    card.innerHTML = `
        <div class="card-header">
            <div class="profile-pic placeholder-pic" style="padding: 0;">${avatarHtml}</div>
            <button class="btn-icon notes-btn ${hasNotes ? 'has-notes' : ''}" data-steamid="${safeSteamId}" data-persona="${safePersona}" title="${t('account.notes')}" style="position: absolute; top: 0; left: 0; width: 28px; height: 28px; opacity: ${hasNotes ? '1' : '0'}; transition: opacity 0.2s;">
                <i class="fa-solid ${hasNotes ? 'fa-note-sticky' : 'fa-pen-to-square'}" style="font-size: 0.75rem;"></i>
            </button>
        </div>
        <div class="card-body">
            <h3>${safePersona}</h3>
            <p class="steam-id">${safeAccount}</p>
            <div class="card-stats" style="display: flex; gap: 0.4rem; flex-wrap: wrap; justify-content: center; margin-top: 0.5rem;">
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

// Each render bumps this; an older render that resumes after an await sees a
// newer number and bails out, so overlapping renders can't append duplicate cards.
let _accountsRenderSeq = 0;

async function renderAccountsGrid(users) {
    const renderSeq = ++_accountsRenderSeq;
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
    if (renderSeq !== _accountsRenderSeq) return;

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
                            <p style="color: var(--text-muted); font-size: 0.9rem;">${t('steam.no_session_desc')}</p>
                        </div>
                        <div class="session-hero-actions">
                            <button class="btn btn-primary" id="openSteamLoginBtn" type="button"><i class="fa-brands fa-steam"></i> ${t('steam.open_steam_login')}</button>
                        </div>
                    </div>
                </div>`;
            document.getElementById('openSteamLoginBtn')?.addEventListener('click', () => ipcRenderer.invoke('launch-platform', 'steam'));
        }
        if (headerDesc) headerDesc.textContent = t('steam.no_session_desc');
        return;
    }

    const session = await getActiveSteamSession(users);
    if (renderSeq !== _accountsRenderSeq) return; // superseded by a newer render
    const hasActiveSession = session.active && session.accountName;

    renderSessionHero(heroEl, session, users, hasActiveSession, steamIds.length);

    if (headerDesc) {
        headerDesc.textContent = hasActiveSession ? t('steam.session_active_desc') : t('steam.no_session_desc');
    }

    const sortedIds = [...steamIds].sort((a, b) => {
        const nameA = textValue(users[a] && users[a].AccountName);
        const nameB = textValue(users[b] && users[b].AccountName);
        if (hasActiveSession) {
            if (nameA === session.accountName) return -1;
            if (nameB === session.accountName) return 1;
        }
        const labelA = textValue((users[a] && users[a].PersonaName) || nameA);
        const labelB = textValue((users[b] && users[b].PersonaName) || nameB);
        return labelA.localeCompare(labelB, currentLang);
    });

    const otherCount = hasActiveSession
        ? sortedIds.filter(id => users[id].AccountName !== session.accountName).length
        : sortedIds.length;

    if (sectionLabel && sortedIds.length > 0) {
        sectionLabel.style.display = 'flex';
        if (!hasActiveSession) {
            sectionLabel.textContent = t('account.choose_account');
        } else if (otherCount > 0) {
            sectionLabel.textContent = t('account.all_accounts');
        } else {
            sectionLabel.style.display = 'none';
        }
    }

    const pickMode = !hasActiveSession;
    sortedIds.forEach(steamId => {
        const user = users[steamId];
        if (!user) return;
        const isCurrent = hasActiveSession && user.AccountName === session.accountName;
        grid.appendChild(createAccountCard(steamId, user, { hasActiveSession, isCurrent, pickMode }));
    });
    
    // Notes button handler
    document.querySelectorAll('.notes-btn').forEach(btn => {
        btn.addEventListener('click', function(e) {
            e.stopPropagation();
            const steamId = this.getAttribute('data-steamid');
            const persona = this.getAttribute('data-persona');
            openNotesModal(steamId, persona);
        });
    });

    // Handle Dropdowns (fixed positioning on body)
    const dropdownToggles = document.querySelectorAll('.dropdown-toggle');
    dropdownToggles.forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            
            // Remove any existing dropdown
            const existing = document.querySelector('.dropdown-popup');
            if (existing) { existing.remove(); return; }
            
            const steamId = btn.getAttribute('data-steamid');
            const btnRect = btn.getBoundingClientRect();
            
            const popup = document.createElement('div');
            popup.className = 'dropdown-popup';
            popup.style.cssText = `position: fixed; top: ${btnRect.top - 6}px; left: ${btnRect.left}px; transform: translateY(-100%); background: var(--bg-sidebar); border: 1px solid var(--border); border-radius: 10px; padding: 0.5rem; z-index: 999; box-shadow: 0 10px 25px rgba(0,0,0,0.5); min-width: 170px; direction: rtl;`;
            popup.innerHTML = `
                <button class="btn copy-id-btn" data-id="${steamId}" style="width: 100%; justify-content: flex-start; background: transparent; color: var(--text-main); border: none; padding: 0.5rem; font-size: 0.9rem; cursor: pointer; border-radius: 6px; display: flex; align-items: center; gap: 0.5rem; font-family: inherit;">
                    <i class="fa-regular fa-copy" style="color: var(--primary);"></i> ${t('account.copy_id')}
                </button>
                <hr style="border: 0; border-top: 1px solid var(--border); margin: 0.3rem 0;">
                <button class="btn delete-acc-btn" data-id="${steamId}" style="width: 100%; justify-content: flex-start; background: transparent; color: var(--danger); border: none; padding: 0.5rem; font-size: 0.9rem; cursor: pointer; border-radius: 6px; display: flex; align-items: center; gap: 0.5rem; font-family: inherit;">
                    <i class="fa-solid fa-trash"></i> ${t('account.delete')}
                </button>
            `;
            document.body.appendChild(popup);
            
            // Keep in viewport
            requestAnimationFrame(() => {
                const popupRect = popup.getBoundingClientRect();
                if (popupRect.top < 0) {
                    popup.style.top = `${btnRect.bottom + 6}px`;
                    popup.style.transform = 'none';
                }
            });
            
            // Copy ID handler
            popup.querySelector('.copy-id-btn').addEventListener('click', () => {
                navigator.clipboard.writeText(steamId);
                showToast(t('toast.copied_clipboard'), 'success');
                const copyBtn = popup.querySelector('.copy-id-btn');
                copyBtn.innerHTML = `<i class="fa-solid fa-check" style="color: var(--success);"></i> ${t('account.copied')}`;
                setTimeout(() => popup.remove(), 800);
            });
            
            // Delete handler
            popup.querySelector('.delete-acc-btn').addEventListener('click', async () => {
                popup.remove();
                if (await askConfirm(t('account.delete_confirm'), { danger: true, confirmText: t('account.delete') })) {
                    const removed = await deleteSteamAccount(steamId);
                    if (!removed) showToast(t('account.delete_failed'), 'error');
                    loadSteamAccounts();
                }
            });
            
            // Hover effects
            popup.querySelectorAll('button').forEach(b => {
                b.addEventListener('mouseenter', () => { b.style.background = 'rgba(255,255,255,0.08)'; });
                b.addEventListener('mouseleave', () => { b.style.background = 'transparent'; });
            });
            
            // Close on outside click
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

    // Close dropdowns on outside click (remove old handler to prevent leak)
    if (_dropdownCloseHandler) {
        document.removeEventListener('click', _dropdownCloseHandler);
    }
    _dropdownCloseHandler = () => {
        const existing = document.querySelector('.dropdown-popup');
        if (existing) existing.remove();
    };
    document.addEventListener('click', _dropdownCloseHandler);

    const attachAccountAction = (btn) => {
        btn.addEventListener('click', async function() {
            if (isSwitchingAccount) return;
            const accountName = this.getAttribute('data-account');
            this.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin"></i> ${t('account.switching')}`;
            this.style.pointerEvents = 'none';

            isSwitchingAccount = true;
            try {
                snapshotSteamAccountsBeforeSwitch();
                loginUsers = { ...steamAccountsCatalog };
                await renderAccountsGrid(loginUsers);
                const ok = await switchSteamAccount(accountName);
                if (ok) {
                    reloadAccountsAfterSwitch();
                } else {
                    isSwitchingAccount = false;
                    await loadSteamAccounts();
                }
            } catch (e) {
                console.error(e);
                isSwitchingAccount = false;
                showToast(t('toast.account_switch_failed'), 'error');
                await loadSteamAccounts();
            }
        });
    };

    document.querySelectorAll('.switch-acc-btn').forEach(btn => attachAccountAction(btn));
    document.querySelectorAll('.login-acc-btn').forEach(btn => attachAccountAction(btn));
    filterAccounts();
    tauriInvoke('refresh_tray_menu').catch(() => {});
}

async function deleteSteamAccount(steamId) {
    const previous = steamAccountsCatalog[steamId];
    delete steamAccountsCatalog[steamId];
    saveSteamAccountsCatalog();

    try {
        const res = await tauriInvoke('delete_steam_account_vdf', { steamId });
        if (res && res.success) return true;
        if (previous) {
            steamAccountsCatalog[steamId] = previous;
            saveSteamAccountsCatalog();
        }
        return false;
    } catch (err) {
        console.error('Failed to delete from loginusers.vdf', err);
        if (previous) {
            steamAccountsCatalog[steamId] = previous;
            saveSteamAccountsCatalog();
        }
        return false;
    }
}

async function switchSteamAccount(accountName, appIdToLaunch = null) {
    const name = textValue(accountName).replace(/["\r\n&%]/g, '');
    if (!name || !steamPath) {
        showToast(t('toast.account_switch_failed'), 'error');
        return false;
    }
    const appId = /^\d+$/.test(textValue(appIdToLaunch)) ? textValue(appIdToLaunch) : null;

    for (const steamId of Object.keys(steamAccountsCatalog)) {
        const entry = steamAccountsCatalog[steamId];
        if (!entry) continue;
        entry.MostRecent = textValue(entry.AccountName).toLowerCase() === name.toLowerCase() ? '1' : '0';
    }
    saveSteamAccountsCatalog();
    loginUsers = { ...steamAccountsCatalog };
    if (typeof renderAccountsGrid === 'function') {
        renderAccountsGrid(loginUsers).catch(() => {});
    }

    try {
        const res = await tauriInvoke('switch_steam_account', { accountName: name, appId, launchMode: steamLaunchMode });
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

async function loadInstalledGames() {
    const grid = document.getElementById('installedGamesGrid');
    if (!grid) return;
    grid.innerHTML = '';

    await buildGameOwnershipMap();

    let allGames = [];
    let resolvedCovers = {};
    try {
        allGames = await tauriInvoke('get_installed_games');
        if (!Array.isArray(allGames)) allGames = [];
    } catch (e) {
        console.error('get_installed_games:', e);
        allGames = [];
    }
    try {
        resolvedCovers = asPlainObject(await tauriInvoke('resolve_cover_urls', { covers: customCovers }));
    } catch (e) {
        resolvedCovers = {};
    }

    allGames.sort((a, b) => textValue(a.name).localeCompare(textValue(b.name)));

    grid.innerHTML = '';
    if (allGames.length === 0) {
        grid.innerHTML = `<div class="info-box"><p>${t('game.none_installed')}</p></div>`;
        return;
    }
    
    allGames.forEach(game => {
        const safeGameName = escapeHtml(game.name);
        const safeGameId = escapeHtml(game.id || game.name);
        const safeExe = escapeHtml(game.exe || '');
        const safeOwner = escapeHtml(game.ownerId || '');
        const card = document.createElement('div');
        card.className = 'account-card';
        
        let bannerHtml = `
            <div class="profile-pic placeholder-pic" style="position: relative; width: 100%; height: 120px; border-radius: 12px; margin-bottom: 1rem; background: rgba(0,0,0,0.3); border: none;">
                ${game.icon}
                <button class="btn-icon change-cover-btn" data-game="${safeGameId}" style="position: absolute; top: 8px; right: 8px; width: 32px; height: 32px; background: rgba(0,0,0,0.6); border: none; z-index: 10; opacity: 0; transition: opacity 0.2s;" title="${t('game.change_cover')}">
                    <i class="fa-solid fa-image" style="font-size: 1rem;"></i>
                </button>
            </div>
        `;
        
        let coverUrl = null;
        if (resolvedCovers[game.id || game.name]) {
            coverUrl = resolvedCovers[game.id || game.name];
        } else if (game.platform === 'steam' && /^\d+$/.test(textValue(game.id))) {
            coverUrl = `https://cdn.akamai.steamstatic.com/steam/apps/${game.id}/header.jpg`;
        }
        const safeCover = escapeHtml(coverUrl || '');

        if (coverUrl) {
            bannerHtml = `
                <div style="position: relative; width: 100%; height: 120px; margin-bottom: 1rem;">
                    <img src="${safeCover}" 
                         style="width: 100%; height: 100%; object-fit: cover; border-radius: 12px; border: 1px solid var(--border);"
                         onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
                    <div class="profile-pic placeholder-pic fallback-banner" style="display: none; width: 100%; height: 100%; border-radius: 12px; background: rgba(0,0,0,0.3); border: none; position: absolute; top: 0; left: 0; justify-content: center; align-items: center;">
                        ${game.icon}
                    </div>
                    <button class="btn-icon change-cover-btn" data-game="${safeGameId}" style="position: absolute; top: 8px; right: 8px; width: 32px; height: 32px; background: rgba(0,0,0,0.6); border: none; z-index: 10; opacity: 0; transition: opacity 0.2s;" title="${t('game.change_cover')}">
                        <i class="fa-solid fa-image" style="font-size: 1rem;"></i>
                    </button>
                </div>
            `;
        }

        // Determine linked account display for Steam games
        let accountBadgeHtml = '';
        let assignBtnHtml = '';
        if (game.platform === 'steam') {
            const linkedAccount = resolveGameAccount(game.id, game.ownerId);
            if (linkedAccount) {
                accountBadgeHtml = `<span class="game-account-badge" style="font-size: 0.75rem; background: rgba(96,205,255,0.15); color: var(--primary); padding: 0.2rem 0.5rem; border-radius: 6px; display: inline-flex; align-items: center; gap: 0.3rem;"><i class="fa-solid fa-user"></i> ${escapeHtml(linkedAccount)}</span>`;
            } else {
                accountBadgeHtml = `<span class="game-account-badge" style="font-size: 0.75rem; background: rgba(239,68,68,0.1); color: var(--danger); padding: 0.2rem 0.5rem; border-radius: 6px; display: inline-flex; align-items: center; gap: 0.3rem;"><i class="fa-solid fa-circle-question"></i> ${t('game.unknown_owner')}</span>`;
            }
            assignBtnHtml = `<button class="btn-icon assign-account-btn" data-game-id="${safeGameId}" data-game-name="${safeGameName}" title="${t('game.assign_account')}" style="position: absolute; top: 8px; left: 8px; width: 30px; height: 30px; background: rgba(0,0,0,0.7); border: none; z-index: 10; opacity: 0; transition: opacity 0.2s; font-size: 0.85rem;"><i class="fa-solid fa-user-pen"></i></button>`;
        }
        
        // Playtime badge
        let playtimeHtml = '';
        const pt = playtimeData[game.id];
        if (pt && typeof pt === 'object' && pt.totalSeconds > 0) {
            const formatted = formatPlaytime(pt.totalSeconds);
            const lastP = formatLastPlayed(pt.lastPlayed);
            playtimeHtml = `<span class="game-playtime-badge" title="${t('game.last_played')}: ${lastP || ''}" style="font-size: 0.7rem; color: var(--text-muted); display: inline-flex; align-items: center; gap: 0.25rem; margin-top: 0.25rem;"><i class="fa-solid fa-clock"></i> ${formatted}</span>`;
        }

        card.innerHTML = `
            <div class="card-glow"></div>
            ${bannerHtml}
            ${assignBtnHtml}
            <div class="card-body">
                <h3 style="font-size: 1.1rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${safeGameName}">${safeGameName}</h3>
                <p class="steam-id" style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">${getPlatformName(game.platform)} ${accountBadgeHtml}</p>
                ${playtimeHtml}
            </div>
            <div class="card-actions" style="display: flex; gap: 0.4rem;">
                <button class="btn btn-switch launch-game-btn" data-platform="${game.platform}" data-id="${safeGameId}" data-exe="${safeExe}" data-owner="${safeOwner}" style="flex: 1;">
                    <i class="fa-solid fa-play"></i> ${t('game.launch')}
                </button>
                <button class="btn-icon game-info-btn" data-game-id="${safeGameId}" data-game-name="${safeGameName}" data-platform="${game.platform}" title="${t('gameinfo.title')}" style="width: 36px; height: 36px;">
                    <i class="fa-solid fa-circle-info"></i>
                </button>
            </div>
        `;
        grid.appendChild(card);
    });
    
    // Wire game info buttons
    document.querySelectorAll('.game-info-btn').forEach(btn => {
        btn.addEventListener('click', function(e) {
            e.stopPropagation();
            const gameId = this.getAttribute('data-game-id');
            const gameName = this.getAttribute('data-game-name');
            const platform = this.getAttribute('data-platform');
            openGameInfoModal(gameId, gameName, platform);
        });
    });
    
    document.querySelectorAll('.change-cover-btn').forEach(btn => {
        btn.addEventListener('click', async function(e) {
            e.stopPropagation();
            const gameId = this.getAttribute('data-game');
            try {
                const chosenPath = await tauriInvoke('pick_cover_image');
                if (chosenPath) {
                    customCovers[gameId] = chosenPath;
                    saveCustomCovers();
                    loadInstalledGames();
                }
            } catch (err) {
                console.error('Error picking custom cover', err);
            }
        });
    });
    
    // Account assignment button handler
    document.querySelectorAll('.assign-account-btn').forEach(btn => {
        btn.addEventListener('click', function(e) {
            e.stopPropagation();
            const gameId = this.getAttribute('data-game-id');
            const gameName = this.getAttribute('data-game-name');
            
            // Remove any existing assignment popup
            const existingPopup = document.querySelector('.assign-popup');
            if (existingPopup) existingPopup.remove();
            
            // Build account options from loginUsers
            const accounts = Object.keys(loginUsers).map(steamId => ({
                steamId,
                name: loginUsers[steamId].AccountName,
                persona: loginUsers[steamId].PersonaName || loginUsers[steamId].AccountName
            }));
            
            if (accounts.length === 0) return;
            
            // Create popup
            const popup = document.createElement('div');
            popup.className = 'assign-popup';
            
            let popupHtml = `<p style="font-size: 0.8rem; color: var(--text-muted); padding: 0.5rem 0.8rem; border-bottom: 1px solid var(--border); margin-bottom: 0.3rem; white-space: nowrap;">${t('game.assign_for')} <strong style="color: var(--text-main);">${escapeHtml(gameName)}</strong></p>`;
            
            accounts.forEach(acc => {
                const isLinked = gameAccounts[gameId] === acc.name;
                const safeAcc = escapeHtml(acc.name);
                const safePersona = escapeHtml(acc.persona);
                popupHtml += `
                    <button class="assign-acc-option" data-game-id="${escapeHtml(gameId)}" data-account="${safeAcc}" style="width: 100%; display: flex; flex-direction: row-reverse; align-items: center; gap: 0.6rem; padding: 0.6rem 0.8rem; background: ${isLinked ? 'rgba(59,130,246,0.15)' : 'transparent'}; border: none; border-radius: 8px; color: ${isLinked ? 'var(--primary)' : 'var(--text-main)'}; cursor: pointer; font-size: 0.85rem; font-family: inherit; transition: background 0.2s; justify-content: flex-end;">
                        <i class="fa-solid ${isLinked ? 'fa-circle-check' : 'fa-user'}" style="color: ${isLinked ? 'var(--primary)' : 'var(--text-muted)'};"></i>
                        <div style="display: flex; flex-direction: column; align-items: flex-end;">
                            <span>${safePersona}</span>
                            <span style="color: var(--text-muted); font-size: 0.7rem; direction: ltr;">${safeAcc}</span>
                        </div>
                    </button>
                `;
            });
            
            // Add "remove assignment" option if already mapped
            if (gameAccounts[gameId]) {
                popupHtml += `<hr style="border: 0; border-top: 1px solid var(--border); margin: 0.3rem 0;">`;
                popupHtml += `
                    <button class="assign-acc-option" data-game-id="${gameId}" data-account="" style="width: 100%; display: flex; flex-direction: row-reverse; align-items: center; gap: 0.5rem; padding: 0.6rem 0.8rem; background: transparent; border: none; border-radius: 8px; color: var(--danger); cursor: pointer; font-size: 0.85rem; font-family: inherit; justify-content: flex-end;">
                        <i class="fa-solid fa-xmark"></i> ${t('game.remove_assignment')}
                    </button>
                `;
            }
            
            popup.innerHTML = popupHtml;
            
            // Append to body to avoid overflow:hidden clipping in list view
            document.body.appendChild(popup);
            const btnRect = this.getBoundingClientRect();
            popup.style.cssText = `position: fixed; top: ${btnRect.bottom + 6}px; left: ${btnRect.left}px; background: var(--bg-sidebar); border: 1px solid var(--border); border-radius: 12px; padding: 0.5rem; z-index: 999; box-shadow: 0 10px 30px rgba(0,0,0,0.5); min-width: 220px; direction: rtl;`;
            
            // Keep popup in viewport
            requestAnimationFrame(() => {
                const popupRect = popup.getBoundingClientRect();
                if (popupRect.bottom > window.innerHeight) {
                    popup.style.top = `${btnRect.top - popupRect.height - 6}px`;
                }
                if (popupRect.left < 0) {
                    popup.style.left = '8px';
                }
            });
            
            // Handle selection
            popup.querySelectorAll('.assign-acc-option').forEach(opt => {
                opt.addEventListener('mouseenter', () => { opt.style.background = 'rgba(255,255,255,0.08)'; });
                opt.addEventListener('mouseleave', () => { opt.style.background = 'transparent'; });
                opt.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const selectedAccount = opt.getAttribute('data-account');
                    const gId = opt.getAttribute('data-game-id');
                    
                    if (selectedAccount) {
                        gameAccounts[gId] = selectedAccount;
                    } else {
                        delete gameAccounts[gId];
                    }
                    saveGameAccounts();
                    popup.remove();
                    loadInstalledGames();
                });
            });
            
            // Close popup on outside click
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

    document.querySelectorAll('.launch-game-btn').forEach(btn => {
        btn.addEventListener('click', async function() {
            const platform = this.getAttribute('data-platform');
            const id = this.getAttribute('data-id');
            const exe = this.getAttribute('data-exe');
            const ownerId = this.getAttribute('data-owner');
            const gameName = this.closest('.account-card')?.querySelector('h3')?.innerText || id;
            
            this.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${t('game.launching')}`;
            this.style.pointerEvents = 'none';
            
            if (isGameBoosterEnabled) {
                this.innerHTML = `<i class="fa-solid fa-rocket fa-spin" style="color: var(--success);"></i> ${t('game.boosting')}`;
                const boostResult = await runGameBoost();
                showBoostStats(boostResult.freed, boostResult.killed);
            }
            
            if (platform === 'steam') {
                try {
                    // Use improved account resolution (manual mapping > LastOwner > userdata)
                    const targetAccountName = resolveGameAccount(id, ownerId);
                    
                    if (targetAccountName) {
                        // Check actual current account via registry (not MostRecent flag)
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
                } catch(err) { console.error("Auto switch failed", err); }
                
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
}

function getPlatformName(platform) {
    const key = `platforms.${platform}`;
    const label = t(key);
    return label === key ? platform : label;
}

// Steam Status Checker (native Rust sysinfo — zero tasklist spawn)
async function checkSteamStatus() {
    if (document.hidden) return;
    let isRunning = false;
    try {
        isRunning = await ipcRenderer.invoke('is-process-running', 'steam.exe');
    } catch (e) {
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

appInitPromise.then(() => {
    checkSteamStatus();
    setInterval(checkSteamStatus, 3000);
});

// ===========================================
// ===== Account Notes Modal =====
// ===========================================
function openNotesModal(steamId, personaName) {
    const existing = document.getElementById('notesModalOverlay');
    if (existing) existing.remove();
    
    const currentNote = accountNotes[steamId] || '';
    const overlay = document.createElement('div');
    overlay.id = 'notesModalOverlay';
    overlay.className = 'modal-overlay active';
    overlay.innerHTML = `
        <div class="modal" style="max-width: 480px;">
            <h2 style="display: flex; align-items: center; gap: 0.5rem;">
                <i class="fa-solid fa-note-sticky" style="color: var(--primary);"></i>
                ${t('account.notes')} - ${escapeHtml(personaName)}
            </h2>
            <div class="form-group">
                <textarea id="notesTextarea" placeholder="${escapeHtml(t('account.notes_placeholder'))}" style="width: 100%; min-height: 140px; padding: 0.75rem; background: var(--bg-elevated); border: 1px solid var(--border-strong); border-radius: var(--radius-sm); color: var(--text-main); font-family: inherit; font-size: 0.9rem; resize: vertical; line-height: 1.5;">${escapeHtml(currentNote)}</textarea>
            </div>
            <div class="modal-actions">
                <button class="btn" id="notesCancel">${t('modal.close')}</button>
                <button class="btn btn-primary" id="notesSave">${t('account.save_notes')}</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    
    const textarea = overlay.querySelector('#notesTextarea');
    setTimeout(() => textarea.focus(), 100);
    
    overlay.querySelector('#notesCancel').addEventListener('click', () => overlay.remove());
    overlay.querySelector('#notesSave').addEventListener('click', () => {
        const note = textarea.value.trim();
        if (note) {
            accountNotes[steamId] = note;
        } else {
            delete accountNotes[steamId];
        }
        saveAccountNotes();
        overlay.remove();
        showToast(t('toast.notes_saved'), 'success');
        loadSteamAccounts(); // refresh to update notes badge
    });
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) overlay.remove();
    });
}

// ===========================================
// ===== Performance Monitor =====
// ===========================================
let performanceMonitorInterval = null;

let _perfUpdating = false;

async function updatePerformanceUI() {
    // get-gpu-stats can take several seconds (PowerShell counters); without this
    // guard a 2s interval stacked up overlapping slow processes.
    if (_perfUpdating) return;
    _perfUpdating = true;
    try {
        await updatePerformanceUIInner();
    } finally {
        _perfUpdating = false;
    }
}

async function updatePerformanceUIInner() {
    let stats;
    let gpu;
    try {
        stats = await ipcRenderer.invoke('get-system-stats');
        gpu = await ipcRenderer.invoke('get-gpu-stats');
    } catch (e) {
        console.error('updatePerformanceUI', e);
        return;
    }
    if (!stats || !stats.cpu || !stats.ram) return;
    
    const cpuBar = document.getElementById('perfCpuBar');
    const cpuText = document.getElementById('perfCpuText');
    const cpuModel = document.getElementById('perfCpuModel');
    if (cpuBar && cpuText) {
        cpuBar.style.width = stats.cpu.usage + '%';
        cpuText.innerText = stats.cpu.usage + '%';
        cpuBar.style.background = stats.cpu.usage > 80 ? 'var(--danger)' : stats.cpu.usage > 60 ? 'var(--warning)' : 'var(--primary)';
    }
    if (cpuModel) cpuModel.innerText = `${stats.cpu.model} • ${stats.cpu.cores} ${t('performance.cores')}`;
    
    const ramBar = document.getElementById('perfRamBar');
    const ramText = document.getElementById('perfRamText');
    if (ramBar && ramText) {
        ramBar.style.width = stats.ram.usagePercent + '%';
        ramText.innerText = `${stats.ram.usedGB} / ${stats.ram.totalGB} GB (${stats.ram.usagePercent}%)`;
        ramBar.style.background = stats.ram.usagePercent > 85 ? 'var(--danger)' : stats.ram.usagePercent > 70 ? 'var(--warning)' : 'var(--primary)';
    }
    
    const gpuBar = document.getElementById('perfGpuBar');
    const gpuText = document.getElementById('perfGpuText');
    const gpuName = document.getElementById('perfGpuName');
    const gpuTemp = document.getElementById('perfGpuTemp');
    const vramText = document.getElementById('vramUsageText');
    const vramBar = document.getElementById('vramBar');

    if (gpu && gpu.available && gpuBar && gpuText) {
        gpuBar.style.width = gpu.usage + '%';
        gpuText.innerText = gpu.usage + '%';
        gpuBar.style.background = gpu.usage > 80 ? 'var(--danger)' : gpu.usage > 60 ? 'var(--warning)' : 'var(--primary)';
        if (gpuName) gpuName.innerText = gpu.name || 'GPU';
        if (gpuTemp && gpu.temp) gpuTemp.innerText = `🌡 ${gpu.temp}°C`;
        
        // Update VRAM
        if (vramText && vramBar && gpu.memTotal > 0) {
            const used = gpu.memUsed || 0;
            const total = gpu.memTotal;
            const percent = Math.round((used / total) * 100);
            vramText.innerText = `${used} / ${total} MB (${percent}%)`;
            vramBar.style.width = `${percent}%`;
            if (percent > 85) vramBar.style.background = 'var(--danger)';
            else if (percent > 70) vramBar.style.background = 'var(--warning)';
            else vramBar.style.background = 'var(--primary)';
        }
    } else if (gpuText) {
        gpuText.innerText = t('performance.no_gpu');
        if (gpuBar) gpuBar.style.width = '0%';
        if (vramText) vramText.innerText = currentLang === 'ar' ? 'غير متاح' : 'Unavailable';
        if (vramBar) vramBar.style.width = '0%';
    }
    
    const uptimeEl = document.getElementById('perfUptime');
    if (uptimeEl) {
        const h = Math.floor(stats.uptime / 3600);
        const m = Math.floor((stats.uptime % 3600) / 60);
        uptimeEl.innerText = `${h}h ${m}m`;
    }
}

function startPerformanceMonitor() {
    if (performanceMonitorInterval) return;
    updatePerformanceUI();
    performanceMonitorInterval = setInterval(updatePerformanceUI, 2000);
}

function stopPerformanceMonitor() {
    if (performanceMonitorInterval) {
        clearInterval(performanceMonitorInterval);
        performanceMonitorInterval = null;
    }
}

// ===========================================
// ===== Free Games Tracker =====
// ===========================================
let cachedFreeGames = null;
let lastFreeGamesCheck = 0;

async function fetchFreeGames(force = false) {
    const listEl = document.getElementById('freeGamesList');
    if (!listEl) return;

    const now = Date.now();
    // Cache for 30 minutes to avoid hitting API limits
    if (!force && cachedFreeGames && (now - lastFreeGamesCheck) < 1800000) {
        renderFreeGames(cachedFreeGames);
        return;
    }

    listEl.innerHTML = `<div style="color: var(--text-muted); font-size: 0.85rem;"><i class="fa-solid fa-spinner fa-spin"></i> ${t('common.loading')}</div>`;
    
    try {
        const res = await tauriInvoke('fetch_free_games');
        if (!res || !res.success) {
            throw new Error((res && res.error) || 'API Error');
        }
        cachedFreeGames = Array.isArray(res.games) ? res.games : [];
        lastFreeGamesCheck = now;
        renderFreeGames(cachedFreeGames);
    } catch (e) {
        console.error("Free games error:", e);
        listEl.innerHTML = `<div style="color: var(--danger); font-size: 0.85rem;"><i class="fa-solid fa-circle-exclamation"></i> ${currentLang === 'ar' ? 'تعذر جلب الألعاب المجانية' : 'Could not fetch free games'}</div>`;
    }
}

function renderFreeGames(games) {
    const listEl = document.getElementById('freeGamesList');
    if (!listEl) return;
    
    listEl.innerHTML = '';
    
    if (!games || games.length === 0) {
        listEl.innerHTML = `<div style="color: var(--text-muted); font-size: 0.85rem;">${currentLang === 'ar' ? 'لا توجد عروض حالياً' : 'No giveaways available'}</div>`;
        return;
    }

    games.forEach(game => {
        let platIcon = 'fa-windows';
        const p = textValue(game.platforms).toLowerCase();
        if (p.includes('steam')) platIcon = 'fa-steam';
        else if (p.includes('epic')) platIcon = 'fa-e';
        else if (p.includes('gog')) platIcon = 'fa-g';
        
        const title = escapeHtml(game.title);
        const platformLabel = escapeHtml(textValue(game.platforms).split(',')[0]);
        const thumb = /^https:\/\//i.test(textValue(game.thumbnail)) ? escapeHtml(game.thumbnail) : '';
        const card = document.createElement('div');
        card.className = 'free-game-card';
        card.innerHTML = `
            <img src="${thumb}" alt="${title}" onerror="this.onerror=null; this.style.visibility='hidden';">
            <div class="info">
                <div class="title" title="${title}">${title}</div>
                <div class="platform">
                    <span><i class="fa-brands ${platIcon}"></i> ${platformLabel}</span>
                    <span class="badge">FREE</span>
                </div>
            </div>
        `;
        card.addEventListener('click', () => {
            const url = textValue(game.open_giveaway);
            if (/^https:\/\//i.test(url)) ipcRenderer.invoke('open-external', url);
        });
        
        listEl.appendChild(card);
    });
}

// ===========================================
// ===== Automatic Backup =====
// ===========================================
let _autoBackupTimer = null;
let _autoBackupRunning = false;

function updateAutoBackupLastTimeUI() {
    const el = document.getElementById('autoBackupLastTime');
    if (!el) return;
    const ts = Number(localStorage.getItem('nexus_last_auto_backup') || 0);
    if (!ts) {
        el.textContent = '';
        return;
    }
    const timeStr = new Date(ts).toLocaleTimeString(currentLang === 'ar' ? 'ar-SA' : 'en-US', {
        hour: '2-digit',
        minute: '2-digit'
    });
    el.textContent = `${currentLang === 'ar' ? 'آخر نسخ تلقائي:' : 'Last auto-backup:'} ${timeStr}`;
}

function scheduleAutoBackup() {
    if (_autoBackupTimer) clearTimeout(_autoBackupTimer);
    _autoBackupTimer = setTimeout(() => {
        _autoBackupTimer = null;
        runAutoBackup({ includeSteam: false }).catch(() => {});
    }, 2000);
}

function buildBackupPayload() {
    return {
        version: '2.0',
        timestamp: new Date().toISOString(),
        data: {
            gameAccounts,
            accountNotes,
            playtimeData,
            customCovers,
            steamAccounts: steamAccountsCatalog,
            platformAccounts: platformAccountsCatalog,
            settings: {
                lang: currentLang,
                encryption: localStorage.getItem('nexus_encryption') === 'true',
                booster: localStorage.getItem('nexus_game_booster') === 'true',
                boosterProcesses: boosterProcesses,
                viewMode: localStorage.getItem('nexus_view_mode') || 'grid',
                themeColor: localStorage.getItem('nexus_theme_color') || '',
                steamLaunchMode: steamLaunchMode || 'normal',
                trayNotifications: localStorage.getItem('nexus_tray_notifications') !== 'false'
            }
        }
    };
}

async function runAutoBackup({ includeSteam = false, forceSteam = false } = {}) {
    if (_autoBackupRunning) return;
    _autoBackupRunning = true;
    try {
        const backupPayload = buildBackupPayload();

        const lastFull = Number(localStorage.getItem('nexus_last_steam_full_backup') || 0);
        const now = Date.now();
        const doFullSteamNow = forceSteam || (now - lastFull) > 30 * 60 * 1000;

        const res = await tauriInvoke('run_auto_backup', {
            payload: backupPayload,
            includeSteam,
            forceSteam,
            doFullSteamNow
        });
        if (!res || !res.success) {
            throw new Error((res && res.error) || 'backup failed');
        }
        if (res.steamFullCopied) {
            localStorage.setItem('nexus_last_steam_full_backup', String(now));
        }

        localStorage.setItem('nexus_last_auto_backup', String(Date.now()));
        updateAutoBackupLastTimeUI();
    } finally {
        _autoBackupRunning = false;
    }
}

function applyRestoredBackupData(d, applySettings = false) {
    if (!isPlainObject(d)) return false;
    try {
        if (isPlainObject(d.gameAccounts)) { gameAccounts = d.gameAccounts; saveGameAccounts(); }
        if (isPlainObject(d.accountNotes)) { accountNotes = d.accountNotes; saveAccountNotes(); }
        if (isPlainObject(d.playtimeData)) { playtimeData = d.playtimeData; savePlaytime(); }
        if (isPlainObject(d.customCovers)) { customCovers = d.customCovers; saveCustomCovers(); }
        if (isPlainObject(d.steamAccounts)) {
            steamAccountsCatalog = normalizeSteamUsers(d.steamAccounts);
            saveSteamAccountsCatalog();
        }
        if (isPlainObject(d.platformAccounts)) {
            platformAccountsCatalog = d.platformAccounts;
            savePlatformAccountsCatalog();
        }
        if (applySettings && isPlainObject(d.settings)) {
            const s = d.settings;
            if (s.themeColor && /^#[0-9a-fA-F]{3,8}$/.test(String(s.themeColor))) {
                localStorage.setItem('nexus_theme_color', s.themeColor);
                document.documentElement.style.setProperty('--primary', s.themeColor);
            }
            if (s.viewMode === 'list' || s.viewMode === 'grid') {
                localStorage.setItem('nexus_view_mode', s.viewMode);
            }
            if (typeof s.booster === 'boolean') {
                isGameBoosterEnabled = s.booster;
                localStorage.setItem('nexus_game_booster', String(s.booster));
            }
            if (Array.isArray(s.boosterProcesses)) {
                boosterProcesses = s.boosterProcesses;
                saveBoosterProcesses();
            }
            if (typeof s.steamLaunchMode === 'string') {
                steamLaunchMode = s.steamLaunchMode;
                localStorage.setItem('nexus_steam_launch_mode', s.steamLaunchMode);
                tauriInvoke('set_steam_launch_mode', { mode: s.steamLaunchMode }).catch(() => {});
            }
            if (typeof s.trayNotifications === 'boolean') {
                localStorage.setItem('nexus_tray_notifications', String(s.trayNotifications));
                tauriInvoke('set_tray_notifications_enabled', { enabled: s.trayNotifications }).catch(() => {});
                const notifBtn = document.getElementById('toggleTrayNotifications');
                if (notifBtn) updateToggleButton(notifBtn, s.trayNotifications);
            }
            if ((s.lang === 'ar' || s.lang === 'en') && s.lang !== currentLang) {
                setLanguage(s.lang).catch(() => {});
            }
        }
        return true;
    } catch (e) {
        console.error('applyRestoredBackupData', e);
        return false;
    }
}

// ===========================================
// ===== Auto Update Checker =====
// ===========================================
async function checkForUpdatesAuto() {
    try {
        const res = await ipcRenderer.invoke('check-updates');
        if (res.success && res.hasUpdate) {
            const isAr = currentLang === 'ar';
            const msg = isAr
                ? `يتوفر تحديث جديد! v${res.latest} (${isAr ? 'الإصدار الحالي' : 'current'}: v${res.current})`
                : `New update available! v${res.latest} (current: v${res.current})`;
            showToast(msg, 'info', {
                title: t('toast.update_available'),
                duration: 8000,
                icon: 'fa-solid fa-arrow-up'
            });
        }
    } catch (e) {
        // Silent fail - don't bother user on startup if network is down
    }
}

// ===========================================
// ===== Settings UI Wiring (after DOM ready) =====
// ===========================================
window.addEventListener('DOMContentLoaded', async () => {
    await appInitPromise;
    // Apply current language
    document.documentElement.setAttribute('lang', currentLang);
    document.documentElement.setAttribute('dir', currentLang === 'ar' ? 'rtl' : 'ltr');
    setTimeout(applyTranslations, 100);

    // Auto-check for updates on startup (silent, only shows toast if update found)
    setTimeout(checkForUpdatesAuto, 3000);
    
    // Language switcher
    const langButtons = document.querySelectorAll('[data-lang]');
    langButtons.forEach(btn => {
        if (btn.getAttribute('data-lang') === currentLang) btn.classList.add('active');
        btn.addEventListener('click', async () => {
            const lang = btn.getAttribute('data-lang');
            if (lang === currentLang) return;
            await setLanguage(lang);
            langButtons.forEach(b => b.classList.toggle('active', b.getAttribute('data-lang') === lang));
            showToast(t('toast.language_changed'), 'info');
            // Refresh dynamic content (these are built in JS, so applyTranslations
            // alone can't re-translate them — re-render with the new language)
            setTimeout(() => {
                if (typeof loadSteamAccounts === 'function') loadSteamAccounts();
                if (typeof loadInstalledGames === 'function') loadInstalledGames();
                if (typeof renderPlatformAccountsSections === 'function') renderPlatformAccountsSections();
                if (typeof updateAutoBackupLastTimeUI === 'function') updateAutoBackupLastTimeUI();
            }, 100);
        });
    });
    
    // Encryption toggle
    const encToggle = document.getElementById('toggleEncryption');
    if (encToggle) {
        const isEnc = localStorage.getItem('nexus_encryption') === 'true';
        updateToggleButton(encToggle, isEnc);
        encToggle.addEventListener('click', async () => {
            const available = await ipcRenderer.invoke('encryption-available');
            if (!available) {
                showToast(t('settings.encryption_unavailable'), 'warning');
                return;
            }
            const newState = !(localStorage.getItem('nexus_encryption') === 'true');
            localStorage.setItem('nexus_encryption', newState);
            updateToggleButton(encToggle, newState);
            // Re-save all encrypted files with new setting
            saveGameAccounts();
            saveAccountNotes();
            savePlaytime();
            saveCustomCovers();
            saveSteamAccountsCatalog();
            savePlatformAccountsCatalog();
            showToast(newState ? t('toast.encryption_enabled') : t('toast.encryption_disabled'), newState ? 'success' : 'info');
        });
    }
    

    
    // Performance monitor nav: start when shown, stop when hidden
    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach(item => {
        item.addEventListener('click', () => {
            const target = item.getAttribute('data-target');
            if (target === 'performance') {
                setTimeout(() => {
                    startPerformanceMonitor();
                    renderServerStatusWidget();
                    loadPowerPlanWidget();
                    loadStorageOverviewWidget();
                }, 100);
            } else {
                stopPerformanceMonitor();
            }
            if (target === 'games') {
                setTimeout(() => fetchFreeGames(), 100);
            }
        });
    });
    
    // Refresh free games button
    const refreshFreeGamesBtn = document.getElementById('refreshFreeGamesBtn');
    if (refreshFreeGamesBtn) {
        refreshFreeGamesBtn.addEventListener('click', () => fetchFreeGames(true));
    }
    
    // Server status refresh button
    const refreshServerBtn = document.getElementById('refreshServerStatusBtn');
    if (refreshServerBtn) {
        refreshServerBtn.addEventListener('click', () => renderServerStatusWidget());
    }
    
    // Show app version (sidebar + About section)
    ipcRenderer.invoke('app-version').then(v => {
        const verEl = document.getElementById('appVersionDisplay');
        if (verEl) verEl.innerText = `v${v}`;
        const verEl2 = document.getElementById('appVersionDisplay2');
        if (verEl2) verEl2.innerText = `v${v}`;
    });
    
    // VRAM Optimizer + Power Plan + Storage Overview
    initVramOptimizer();
    initPowerPlanControls();
    const refreshStorageBtn = document.getElementById('refreshStorageBtn');
    if (refreshStorageBtn) {
        refreshStorageBtn.addEventListener('click', () => loadStorageOverviewWidget());
    }
});

// ===========================================
// ===== Windows Power Plan Switcher =====
// ===========================================

function renderPowerPlanState(data) {
    const badge = document.getElementById('powerPlanActiveBadge');
    const container = document.getElementById('powerPlanButtons');
    if (badge) {
        badge.innerText = (data && data.activeName) ? data.activeName : '-';
    }
    if (container) {
        const activePreset = (data && data.activePreset) || '';
        container.querySelectorAll('.power-plan-btn').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-power-preset') === activePreset);
        });
    }
}

async function loadPowerPlanWidget() {
    try {
        const data = await tauriInvoke('get_power_plan');
        renderPowerPlanState(data);
    } catch (e) {
        console.error('get_power_plan:', e);
    }
}

function initPowerPlanControls() {
    const container = document.getElementById('powerPlanButtons');
    const refreshBtn = document.getElementById('refreshPowerPlanBtn');
    if (refreshBtn) {
        refreshBtn.addEventListener('click', () => loadPowerPlanWidget());
    }
    if (!container) return;
    container.querySelectorAll('.power-plan-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
            const preset = btn.getAttribute('data-power-preset');
            if (!preset) return;
            const allBtns = container.querySelectorAll('.power-plan-btn');
            allBtns.forEach(b => { b.disabled = true; });
            try {
                const res = await tauriInvoke('set_power_plan', { preset });
                renderPowerPlanState(res);
                if (res && res.success) {
                    showToast(`${t('power.switched')}: ${res.activeName || preset}`, 'success', { title: t('power.title') });
                } else {
                    showToast((res && res.error) || t('power.unsupported'), 'error', { title: t('power.title') });
                }
            } catch (e) {
                showToast(e.message || t('common.error'), 'error');
            } finally {
                allBtns.forEach(b => { b.disabled = false; });
            }
        });
    });
}

// ===========================================
// ===== Disks & Top Games Storage Breakdown =====
// ===========================================

async function loadStorageOverviewWidget() {
    const disksEl = document.getElementById('storageDisksList');
    const gamesEl = document.getElementById('storageTopGamesList');
    const summaryEl = document.getElementById('storageGamesSummary');
    if (!disksEl && !gamesEl) return;

    try {
        const res = await tauriInvoke('get_storage_overview');
        if (!res || !res.success) return;

        if (summaryEl) {
            if (res.totalGamesCount > 0) {
                summaryEl.innerText = `${t('storage.games_total')}: ${res.totalGamesGB} GB (${res.totalGamesCount})`;
            } else {
                summaryEl.innerText = '';
            }
        }

        if (disksEl) {
            const disks = Array.isArray(res.disks) ? res.disks : [];
            if (disks.length === 0) {
                disksEl.innerHTML = `<div style="color: var(--text-muted); font-size: 0.82rem;">-</div>`;
            } else {
                disksEl.innerHTML = disks.map(d => {
                    const pct = Number(d.usagePercent || 0);
                    const barClass = pct >= 90 ? 'storage-bar-fill--danger' : (pct >= 75 ? 'storage-bar-fill--warn' : '');
                    const label = escapeHtml(d.drive || d.mount || '');
                    const vol = d.name ? ` (${escapeHtml(d.name)})` : '';
                    return `
                        <div class="storage-disk-item">
                            <div class="storage-disk-top">
                                <span class="storage-disk-label">${label}${vol}</span>
                                <span class="storage-disk-sub">${pct}%</span>
                            </div>
                            <div class="storage-bar-track">
                                <div class="storage-bar-fill ${barClass}" style="width: ${Math.min(100, Math.max(2, pct))}%;"></div>
                            </div>
                            <div class="storage-disk-sub">${escapeHtml(d.availableGB)} GB ${escapeHtml(t('storage.free_of'))} ${escapeHtml(d.totalGB)} GB</div>
                        </div>
                    `;
                }).join('');
            }
        }

        if (gamesEl) {
            const topGames = Array.isArray(res.topGames) ? res.topGames : [];
            if (topGames.length === 0) {
                gamesEl.innerHTML = `<div style="color: var(--text-muted); font-size: 0.82rem;">${escapeHtml(t('storage.no_games'))}</div>`;
            } else {
                gamesEl.innerHTML = topGames.map((g, idx) => {
                    const platLabel = g.platform === 'steam' ? 'Steam' : (g.platform === 'epic' ? 'Epic' : escapeHtml(g.platform || ''));
                    const drivePart = g.drive ? ` • ${escapeHtml(g.drive)}` : '';
                    const pct = Math.min(100, Math.max(4, Number(g.barPercent || 10)));
                    return `
                        <div class="storage-game-row">
                            <div class="storage-game-info">
                                <div class="storage-game-top">
                                    <span class="storage-game-name">${escapeHtml(g.name)}<span class="storage-game-meta">${platLabel}${drivePart}</span></span>
                                    <span class="storage-game-size">${escapeHtml(g.sizeGB)} GB</span>
                                </div>
                                <div class="storage-bar-track" style="margin-bottom: 0; height: 5px;">
                                    <div class="storage-bar-fill" style="width: ${pct}%;"></div>
                                </div>
                            </div>
                            ${g.installPath ? `<button type="button" class="btn storage-game-open-btn" data-storage-open-idx="${idx}" title="${escapeHtml(t('storage.open_folder'))}"><i class="fa-solid fa-folder-open"></i></button>` : ''}
                        </div>
                    `;
                }).join('');

                gamesEl.querySelectorAll('[data-storage-open-idx]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const i = Number(btn.getAttribute('data-storage-open-idx'));
                        const item = topGames[i];
                        if (item && item.installPath) {
                            tauriInvoke('open_folder', { folderPath: item.installPath }).catch(() => {});
                        }
                    });
                });
            }
        }
    } catch (e) {
        console.error('get_storage_overview:', e);
    }
}

// ===========================================
// ===== VRAM Optimizer =====
// ===========================================

function initVramOptimizer() {
    const clearBtn = document.getElementById('clearShaderCacheBtn');
    const clearLauncherBtn = document.getElementById('clearLauncherCacheBtn');
    const restartBtn = document.getElementById('restartGpuDriverBtn');
    const freedStats = document.getElementById('vramFreedStats');
    const freedText = document.getElementById('vramFreedText');

    if (clearLauncherBtn) {
        clearLauncherBtn.addEventListener('click', async () => {
            if (!(await askConfirm(t('vram.confirm_launcher_cache'), { title: t('vram.clear_launcher_cache'), confirmText: t('modal.confirm') }))) return;
            const orig = clearLauncherBtn.innerHTML;
            clearLauncherBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>${t('vram.clearing')}</span>`;
            clearLauncherBtn.disabled = true;
            try {
                const result = await tauriInvoke('clear_launcher_caches');
                if (result && result.success) {
                    const mb = parseFloat(result.freedMB);
                    const detail = Array.isArray(result.breakdown) && result.breakdown.length
                        ? ' — ' + result.breakdown.map(b => `${b.launcher}: ${b.freedMB} MB`).join(' • ')
                        : '';
                    if (mb > 0 && freedStats && freedText) {
                        freedText.innerText = `${t('vram.freed')} ${result.freedMB} MB${detail}`;
                        freedStats.style.display = 'block';
                        setTimeout(() => { freedStats.style.display = 'none'; }, 10000);
                    }
                    showToast(
                        mb > 0 ? `${t('vram.freed')} ${result.freedMB} MB` : t('vram.no_files'),
                        mb > 0 ? 'success' : 'info',
                        { title: t('vram.clear_launcher_cache') }
                    );
                } else {
                    showToast((result && result.error) || 'unknown', 'error', { title: t('common.error') });
                }
            } catch (e) {
                showToast(e.message, 'error', { title: t('common.error') });
            } finally {
                clearLauncherBtn.innerHTML = orig;
                clearLauncherBtn.disabled = false;
            }
        });
    }
    
    if (clearBtn) {
        clearBtn.addEventListener('click', async () => {
            if (!(await askConfirm(t('vram.confirm_cache'), { title: t('vram.clear_cache'), confirmText: t('modal.confirm') }))) return;
            
            const orig = clearBtn.innerHTML;
            clearBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>${t('vram.clearing')}</span>`;
            clearBtn.disabled = true;
            
            try {
                const result = await ipcRenderer.invoke('clear-shader-cache');
                if (result.success) {
                    const mb = parseFloat(result.freedMB);
                    if (mb > 0 && freedStats && freedText) {
                        freedText.innerText = `${t('vram.freed')} ${result.freedMB} MB (${result.cleanedCount} ${currentLang === 'ar' ? 'مجلد' : 'folders'})`;
                        freedStats.style.display = 'block';
                        setTimeout(() => { freedStats.style.display = 'none'; }, 8000);
                    }
                    showToast(
                        mb > 0 ? `${t('vram.freed')} ${result.freedMB} MB` : t('vram.no_files'),
                        mb > 0 ? 'success' : 'info',
                        { title: t('vram.cleared') }
                    );
                    updatePerformanceUI(); // refresh
                } else {
                    showToast(result.error || 'unknown', 'error', { title: t('common.error') });
                }
            } catch (e) {
                showToast(e.message, 'error', { title: t('common.error') });
            } finally {
                clearBtn.innerHTML = orig;
                clearBtn.disabled = false;
            }
        });
    }
    
    if (restartBtn) {
        restartBtn.addEventListener('click', async () => {
            if (!(await askConfirm(t('vram.confirm_driver'), { title: t('vram.restart_driver'), confirmText: t('modal.confirm') }))) return;
            
            const orig = restartBtn.innerHTML;
            restartBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>${t('vram.restarting')}</span>`;
            restartBtn.disabled = true;
            
            try {
                const result = await ipcRenderer.invoke('restart-gpu-driver');
                if (result.success) {
                    showToast(
                        currentLang === 'ar' ? 'تم تفريغ VRAM' : 'VRAM cleared',
                        'success',
                        { title: t('vram.driver_restarted') }
                    );
                    setTimeout(updatePerformanceUI, 2000); // refresh
                } else {
                    showToast(result.error || 'unknown', 'error', { title: t('common.error') });
                }
            } catch (e) {
                showToast(e.message, 'error', { title: t('common.error') });
            } finally {
                restartBtn.innerHTML = orig;
                restartBtn.disabled = false;
            }
        });
    }
}

function updateToggleButton(btn, isEnabled) {
    if (isEnabled) {
        btn.innerHTML = `<i class="fa-solid fa-toggle-on"></i> <span data-i18n="settings.enabled">${t('settings.enabled')}</span>`;
        btn.classList.add('active-acc-btn');
    } else {
        btn.innerHTML = `<i class="fa-solid fa-toggle-off"></i> <span data-i18n="settings.disabled">${t('settings.disabled')}</span>`;
        btn.classList.remove('active-acc-btn');
    }
}

// ===========================================
// ===== Toast Notification System =====
// ===========================================
function showToast(message, type = 'info', options = {}) {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    
    const { title = '', duration = 3500, icon = null } = options;
    const iconMap = {
        success: 'fa-circle-check',
        error: 'fa-circle-exclamation',
        warning: 'fa-triangle-exclamation',
        info: 'fa-circle-info'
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
    
    const closeBtn = toast.querySelector('.toast-close');
    const removeToast = () => {
        toast.classList.add('toast-hide');
        setTimeout(() => toast.remove(), 250);
    };
    closeBtn.addEventListener('click', removeToast);
    
    if (duration > 0) {
        setTimeout(removeToast, duration);
    }
    
    return toast;
}

// Expose to window for easy debugging
window.showToast = showToast;

// ===========================================
// ===== Steam Server Status Widget =====
// ===========================================
let lastServerStatusCheck = 0;
let cachedServerStatus = null;

async function fetchSteamServerStatus(force = false) {
    const now = Date.now();
    // Cache for 60 seconds to avoid hammering the API
    if (!force && cachedServerStatus && (now - lastServerStatusCheck) < 60000) {
        return cachedServerStatus;
    }
    const result = await ipcRenderer.invoke('get-steam-status');
    if (result.success) {
        cachedServerStatus = result;
        lastServerStatusCheck = now;
    }
    return result;
}

function getStatusClass(status) {
    const s = (status || '').toLowerCase();
    if (s === 'normal' || s === 'good') return 'normal';
    if (s === 'minor' || s === 'slow') return 'minor';
    if (s === 'major' || s === 'critical') return 'major';
    if (s === 'offline' || s === 'down') return 'offline';
    return 'normal';
}

function getStatusLabel(status) {
    const cls = getStatusClass(status);
    return t(`servers.${cls}`);
}

async function renderServerStatusWidget() {
    const container = document.getElementById('serverStatusContent');
    if (!container) return;
    
    container.innerHTML = `<div style="text-align: center; padding: 1rem; color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> ${t('servers.checking')}</div>`;
    
    let result;
    try {
        result = await fetchSteamServerStatus(true);
    } catch (e) {
        result = { success: false };
    }
    
    if (!result || !result.success || !result.services) {
        container.innerHTML = `<div style="text-align: center; padding: 1rem; color: var(--danger);"><i class="fa-solid fa-circle-exclamation"></i> ${t('servers.no_data')}</div>`;
        return;
    }
    
    const services = result.services;
    let html = '';
    
    // Show all services in their natural order
    for (const name in services) {
        const svc = services[name];
        const cls = getStatusClass(svc.status);
        const latencyText = svc.latency ? ` <span style="color: var(--text-muted); font-weight: 400; font-size: 0.7rem;">${svc.latency}ms</span>` : '';
        html += `
            <div class="server-row">
                <span class="server-name">${name}</span>
                <span class="server-status-badge ${cls}">
                    <span class="pulse"></span>
                    ${getStatusLabel(svc.status)}${latencyText}
                </span>
            </div>
        `;
    }
    
    const lastTime = new Date().toLocaleTimeString(currentLang === 'ar' ? 'ar-SA' : 'en-US');
    container.innerHTML = html + `<div style="text-align: center; font-size: 0.7rem; color: var(--text-muted); margin-top: 0.75rem;">${t('servers.last_checked')}: ${lastTime}</div>`;
}

// ===========================================
// ===== Extended Game Info Modal =====
// ===========================================
async function readSteamAcfData(gameId) {
    const appId = textValue(gameId).replace(/[^\d]/g, '');
    if (!appId) return null;
    try {
        return await tauriInvoke('read_steam_acf_data', { gameId: appId });
    } catch (e) {
        console.error('readSteamAcfData', e);
        return null;
    }
}

function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '-';
    bytes = n;
    const gb = bytes / (1024 * 1024 * 1024);
    if (gb >= 1) return gb.toFixed(2) + ' GB';
    const mb = bytes / (1024 * 1024);
    return mb.toFixed(1) + ' MB';
}

function formatDate(timestamp) {
    if (!timestamp) return '-';
    const date = new Date(timestamp * 1000);
    const days = Math.floor((Date.now() - date.getTime()) / (1000 * 60 * 60 * 24));
    if (days === 0) return currentLang === 'ar' ? 'اليوم' : 'Today';
    if (days === 1) return currentLang === 'ar' ? 'أمس' : 'Yesterday';
    if (days < 30) return `${days} ${currentLang === 'ar' ? 'يوم' : 'days'} ${t('gameinfo.ago')}`;
    return date.toLocaleDateString(currentLang === 'ar' ? 'ar-SA' : 'en-US');
}

async function openGameInfoModal(gameId, gameName, platform = 'steam', bannerUrl = null) {
    const existing = document.getElementById('gameInfoOverlay');
    if (existing) existing.remove();

    const acfData = platform === 'steam' ? await readSteamAcfData(gameId) : null;
    const playtime = playtimeData[gameId] && typeof playtimeData[gameId] === 'object' ? playtimeData[gameId] : null;
    const linkedAccount = platform === 'steam' ? resolveGameAccount(gameId, acfData?.lastOwner) : null;
    
    // Build banner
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
        <div class="modal game-info-modal">
            ${banner}
            <h2 style="margin-bottom: 0.25rem;">${escapeHtml(gameName)}</h2>
            <p style="color: var(--text-muted); font-size: 0.85rem; margin-bottom: 1rem;">
                ${getPlatformName(platform)}
                ${linkedAccount ? `<span style="margin: 0 0.5rem;">•</span> <i class="fa-solid fa-user"></i> ${escapeHtml(linkedAccount)}` : ''}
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
                    <div class="value small">${acfData ? formatDate(acfData.lastUpdated) : '-'}</div>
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
            
            ${acfData?.installDir ? `
                <div style="background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 0.6rem 0.8rem; margin-bottom: 1rem; font-size: 0.78rem; color: var(--text-muted); word-break: break-all;">
                    <i class="fa-solid fa-folder" style="margin-left: 0.4rem;"></i> ${escapeHtml(acfData.installDir)}
                </div>
            ` : ''}
            
            <div class="modal-actions" style="flex-wrap: wrap; gap: 0.5rem;">
                ${acfData?.installDir ? `<button class="btn" id="gameInfoOpenFolder"><i class="fa-solid fa-folder-open"></i> ${t('gameinfo.open_folder')}</button>` : ''}
                ${platform === 'steam' ? `<button class="btn" id="gameInfoSteamPage"><i class="fa-brands fa-steam"></i> ${t('gameinfo.view_steam_page')}</button>` : ''}
                <button class="btn btn-primary" id="gameInfoClose">${t('modal.close')}</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    
    // Wire up actions
    const closeBtn = overlay.querySelector('#gameInfoClose');
    const closeModal = () => overlay.remove();
    closeBtn?.addEventListener('click', closeModal);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });
    
    const openFolderBtn = overlay.querySelector('#gameInfoOpenFolder');
    if (openFolderBtn && acfData?.installDir) {
        openFolderBtn.addEventListener('click', () => {
            const dir = textValue(acfData.installDir);
            if (dir && !dir.includes('"')) tauriInvoke('open_folder', { path: dir }).catch(() => {});
        });
    }
    
    const steamPageBtn = overlay.querySelector('#gameInfoSteamPage');
    if (steamPageBtn) {
        steamPageBtn.addEventListener('click', () => {
            const appId = textValue(gameId).replace(/[^\d]/g, '');
            if (appId) ipcRenderer.invoke('open-external', `https://store.steampowered.com/app/${appId}/`);
        });
    }
}

window.openGameInfoModal = openGameInfoModal;

function savePlatformAccountsCatalog() {
    if (platformCatalogFile) writeEncryptedJson(platformCatalogFile, platformAccountsCatalog);
    scheduleAutoBackup();
}

function mergePlatformAccountList(platform, diskAccounts) {
    if (!isPlainObject(platformAccountsCatalog)) platformAccountsCatalog = {};
    const catalog = Array.isArray(platformAccountsCatalog[platform]) ? platformAccountsCatalog[platform] : [];
    const merged = [...new Set([...catalog, ...diskAccounts])].filter(Boolean);
    platformAccountsCatalog[platform] = merged;
    savePlatformAccountsCatalog();
    return merged;
}

function removeFromPlatformCatalog(platform, accName) {
    if (!Array.isArray(platformAccountsCatalog?.[platform])) return;
    platformAccountsCatalog[platform] = platformAccountsCatalog[platform].filter(n => n !== accName);
    savePlatformAccountsCatalog();
}

async function getPlatformSessionInfo(platform) {
    const running = await ipcRenderer.invoke('is-platform-running', platform);
    const activeState = await ipcRenderer.invoke('get-platform-active-state');
    const lastActive = activeState[platform] || null;
    const activeAccount = running ? lastActive : null;
    return { running, activeAccount, lastActive };
}

function isSafeAccountName(name) {
    if (!name || name === '.' || name === '..') return false;
    if (name.length > 80) return false;
    if (/[<>:"/\\|?*\u0000-\u001F]/.test(name)) return false;
    if (/[. ]$/.test(name)) return false;
    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i.test(name)) return false;
    return true;
}

function launchPlatformApp(platform) {
    const meta = PLATFORM_META[platform];
    if (meta && meta.launch) meta.launch();
}

function askConfirm(message, { title = '', confirmText = '', danger = false } = {}) {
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
            <div class="modal" style="max-width: 440px;">
                <div class="confirm-modal-header">
                    <div class="confirm-modal-icon${danger ? ' confirm-modal-icon--danger' : ''}">
                        <i class="fa-solid ${iconClass}"></i>
                    </div>
                    <h2 style="margin: 0; font-size: 1.1rem;">${escapeHtml(heading)}</h2>
                </div>
                <p class="confirm-modal-message">${escapeHtml(message)}</p>
                <div class="modal-actions">
                    <button class="btn" id="askConfirmCancel" type="button">${escapeHtml(t('modal.close'))}</button>
                    <button class="${btnClass}" id="askConfirmOk" type="button">${escapeHtml(okLabel)}</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        const finish = (value) => {
            document.removeEventListener('keydown', onKey);
            overlay.remove();
            resolve(value);
        };
        const onKey = (e) => {
            if (e.key === 'Escape') finish(false);
        };
        document.addEventListener('keydown', onKey);
        overlay.querySelector('#askConfirmOk').addEventListener('click', () => finish(true));
        overlay.querySelector('#askConfirmCancel').addEventListener('click', () => finish(false));
        overlay.addEventListener('click', (e) => { if (e.target === overlay) finish(false); });
        setTimeout(() => overlay.querySelector('#askConfirmOk')?.focus(), 40);
    });
}

// window.prompt() is not supported in Electron (it throws), so rename used to
// fail silently. This is an in-app replacement that resolves with the entered
// text, or null when cancelled.
function askText(message, defaultValue = '') {
    return new Promise((resolve) => {
        document.getElementById('askTextOverlay')?.remove();
        const overlay = document.createElement('div');
        overlay.id = 'askTextOverlay';
        overlay.className = 'modal-overlay active';
        overlay.style.zIndex = '100001';
        overlay.innerHTML = `
            <div class="modal" style="max-width: 420px;">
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
        const finish = (value) => { overlay.remove(); resolve(value); };
        overlay.querySelector('#askTextOk').addEventListener('click', () => finish(input.value));
        overlay.querySelector('#askTextCancel').addEventListener('click', () => finish(null));
        overlay.addEventListener('click', (e) => { if (e.target === overlay) finish(null); });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') finish(input.value);
            else if (e.key === 'Escape') finish(null);
        });
        setTimeout(() => { input.focus(); input.select(); }, 50);
    });
}

function createPlatformAccountCard(platform, accName, meta, hasActiveSession, isCurrent) {
    const safeName = escapeHtml(accName);
    const pickMode = !hasActiveSession;
    let actionHtml;
    let loginHint = '';
    if (isCurrent) {
        actionHtml = `<button class="btn btn-switch disabled" disabled><i class="fa-solid fa-circle-check"></i> ${t('account.logged_in')}</button>`;
    } else if (!hasActiveSession) {
        actionHtml = `<button class="btn btn-login-acc platform-login-btn" data-platform="${platform}" data-account="${safeName}">
            <i class="fa-solid fa-right-to-bracket"></i> ${t('account.login')}
        </button>`;
        loginHint = `<p class="card-login-hint">${t('account.login_hint')}</p>`;
    } else {
        actionHtml = `<button class="btn btn-switch-acc platform-switch-btn" data-platform="${platform}" data-account="${safeName}">
            <i class="fa-solid fa-arrow-right-arrow-left"></i> ${t('account.switch')}
        </button>`;
    }

    const card = document.createElement('div');
    card.className = `account-card platform-session-card${pickMode ? ' account-card--pick' : ''}${hasActiveSession && !isCurrent ? ' account-card--other' : ''}${isCurrent ? ' active-account' : ''}`;
    card.setAttribute('data-search', `${accName} ${meta.name} ${platform}`.toLowerCase());
    card.innerHTML = `
        <div class="card-header">
            <div class="profile-pic placeholder-pic" style="background: ${meta.color}; color: white; padding: 0;">
                <i class="${meta.icon}" style="font-size: 2rem;"></i>
            </div>
            ${isCurrent ? `<div class="account-status">${t('account.logged_in')}</div>` : ''}
        </div>
        <div class="card-body">
            <h3>${safeName}</h3>
            <p class="steam-id">${meta.name}</p>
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
                    <i class="${meta.icon}" style="font-size: 2.5rem; color: white;"></i>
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
        hero.innerHTML = `
            <div class="session-hero-bg"></div>
            <div class="session-hero-content">
                <div class="session-hero-icon-wrap" style="border-color: ${meta.color}55; color: ${meta.color};">
                    <i class="${meta.icon}"></i>
                </div>
                <div class="session-hero-info">
                    <span class="session-badge session-badge--login">${statusLabel}</span>
                    <h2>${t('platform.no_session_title')}</h2>
                    <p style="color: var(--text-muted); font-size: 0.9rem; margin: 0;">${t('platform.no_session_desc')}</p>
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
    sectionEl.querySelectorAll('.platform-login-btn, .platform-switch-btn').forEach(btn => {
        btn.addEventListener('click', async function() {
            if (isSwitchingPlatform) return;
            const platform = this.getAttribute('data-platform');
            const accName = this.getAttribute('data-account');

            this.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin"></i> ${t('account.switching')}`;
            this.style.pointerEvents = 'none';

            isSwitchingPlatform = true;
            try {
                const res = await ipcRenderer.invoke('switch-platform-session', platform, accName);
                if (res && res.success) {
                    await ipcRenderer.invoke('set-platform-active-state', platform, accName);
                    if (res.needsNewLogin) {
                        const msg = currentLang === 'ar'
                            ? `تم فتح ديسكورد لتسجيل الدخول بحساب (${accName}) لأول مرة — سجّل دخولك وسيحفظ تلقائياً!`
                            : `Discord opened to sign in to (${accName}) — sign in once and it will auto-save!`;
                        showToast(msg, 'info', { duration: 7000 });
                    } else {
                        const waitMsg = platform === 'epic'
                            ? t('toast.epic_opening')
                            : `${t('toast.account_switched')}: ${accName}`;
                        showToast(waitMsg, 'success', { duration: platform === 'epic' ? 5000 : 3500 });
                    }
                    if (!res.launched) launchPlatformApp(platform);
                    const delays = platform === 'epic' ? [3000, 6000, 12000] : [1500, 4000, 8000];
                    for (const ms of delays) {
                        await new Promise(r => setTimeout(r, ms));
                        await renderPlatformAccountsSections();
                    }
                } else {
                    showToast((res && res.error) || t('toast.account_switch_failed'), 'error');
                }
            } catch (e) {
                showToast(e.message || t('toast.account_switch_failed'), 'error');
            } finally {
                isSwitchingPlatform = false;
                await renderPlatformAccountsSections();
            }
        });
    });

    sectionEl.querySelectorAll('.platform-dropdown-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const existing = document.querySelector('.dropdown-popup');
            if (existing) { existing.remove(); return; }

            const platform = btn.getAttribute('data-platform');
            const accName = btn.getAttribute('data-account');
            const btnRect = btn.getBoundingClientRect();

            const popup = document.createElement('div');
            popup.className = 'dropdown-popup';
            popup.style.cssText = `position: fixed; top: ${btnRect.top - 6}px; left: ${btnRect.left}px; transform: translateY(-100%); background: var(--bg-sidebar); border: 1px solid var(--border); border-radius: 10px; padding: 0.5rem; z-index: 999; box-shadow: 0 10px 25px rgba(0,0,0,0.5); min-width: 170px; direction: rtl;`;
            popup.innerHTML = `
                <button class="btn rename-platform-btn" data-platform="${platform}" data-account="${escapeHtml(accName)}" style="width: 100%; justify-content: flex-start; background: transparent; color: var(--text-main); border: none; padding: 0.5rem; font-size: 0.9rem; cursor: pointer; border-radius: 6px; display: flex; align-items: center; gap: 0.5rem; font-family: inherit;">
                    <i class="fa-solid fa-pen"></i> ${t('account.rename')}
                </button>
                <button class="btn delete-platform-btn" data-platform="${platform}" data-account="${escapeHtml(accName)}" style="width: 100%; justify-content: flex-start; background: transparent; color: var(--danger); border: none; padding: 0.5rem; font-size: 0.9rem; cursor: pointer; border-radius: 6px; display: flex; align-items: center; gap: 0.5rem; font-family: inherit;">
                    <i class="fa-solid fa-trash"></i> ${t('account.delete')}
                </button>`;
            document.body.appendChild(popup);

            requestAnimationFrame(() => {
                const popupRect = popup.getBoundingClientRect();
                if (popupRect.top < 0) {
                    popup.style.top = `${btnRect.bottom + 6}px`;
                    popup.style.transform = 'none';
                }
            });

            popup.querySelector('.rename-platform-btn')?.addEventListener('click', async () => {
                const newName = ((await askText(t('account.rename_prompt'), accName)) || '').trim();
                if (!newName || newName === accName) return;
                if (!isSafeAccountName(newName)) {
                    showToast(t('modal.invalid_name'), 'warning');
                    return;
                }
                const sessions = await ipcRenderer.invoke('get-platform-sessions');
                const taken = new Set([
                    ...(platformAccountsCatalog?.[platform] || []),
                    ...((sessions && sessions[platform]) || [])
                ]);
                if (taken.has(newName)) {
                    showToast(t('account.rename_exists'), 'warning');
                    return;
                }
                const renamed = await ipcRenderer.invoke('rename-platform-session', platform, accName, newName);
                if (!renamed || !renamed.success) {
                    showToast((renamed && renamed.error) || t('account.rename_failed'), 'error');
                    return;
                }
                // Update catalog
                platformAccountsCatalog[platform] = (platformAccountsCatalog[platform] || []).map(n => n === accName ? newName : n);
                savePlatformAccountsCatalog();
                // Update active state if needed
                const activeState = await ipcRenderer.invoke('get-platform-active-state');
                if (activeState[platform] === accName) {
                    await ipcRenderer.invoke('set-platform-active-state', platform, newName);
                }
                popup.remove();
                await loadSteamAccounts();
                await renderPlatformAccountsSections();
            });

            popup.querySelector('.delete-platform-btn').addEventListener('click', async () => {
                popup.remove();
                if (await askConfirm(t('account.delete_confirm'), { danger: true, confirmText: t('account.delete') })) {
                    await ipcRenderer.invoke('delete-platform-session', platform, accName);
                    removeFromPlatformCatalog(platform, accName);
                    const activeState = await ipcRenderer.invoke('get-platform-active-state');
                    if (activeState[platform] === accName) {
                        await ipcRenderer.invoke('set-platform-active-state', platform, null);
                    }
                    await loadSteamAccounts();
                    await renderPlatformAccountsSections();
                }
            });
        });
    });
}

async function renderPlatformAccountsSections() {
    const container = document.getElementById('platformAccountsContainer');
    if (!container) return;

    try {
        const sessions = await ipcRenderer.invoke('get-platform-sessions');
        // Build off-DOM and swap at the end: the awaits below let two overlapping
        // renders interleave, which used to leave duplicated platform sections.
        const builtSections = [];
        for (const platform of Object.keys(PLATFORM_META)) {
            const meta = PLATFORM_META[platform];
            const diskAccounts = sessions[platform] || [];
            const accounts = mergePlatformAccountList(platform, diskAccounts);
            if (accounts.length === 0) continue;

            const sessionInfo = await getPlatformSessionInfo(platform);
            const activeAccount = sessionInfo.activeAccount;
            const hasActiveSession = !!(sessionInfo.running && activeAccount);

            const section = document.createElement('section');
            section.className = 'accounts-platform-block platform-section';
            section.dataset.platform = platform;

            section.innerHTML = `
                <div class="accounts-platform-title">
                    <i class="${meta.icon}" style="color: ${meta.color};"></i>
                    <span>${meta.name}</span>
                    <button type="button" class="btn platform-save-session-btn" data-platform="${platform}">
                        <i class="fa-solid fa-floppy-disk"></i> ${t('platform.save_session_btn')}
                    </button>
                </div>
                <div class="platform-hero-slot"></div>
                <div class="accounts-section-label platform-section-label"></div>
                <div class="accounts-grid platform-accounts-grid"></div>`;

            const heroSlot = section.querySelector('.platform-hero-slot');
            const labelEl = section.querySelector('.platform-section-label');
            const grid = section.querySelector('.platform-accounts-grid');

            renderPlatformHero(heroSlot, platform, meta, sessionInfo, activeAccount);

            const sorted = [...accounts].sort((a, b) => {
                if (hasActiveSession) {
                    if (a === activeAccount) return -1;
                    if (b === activeAccount) return 1;
                }
                return textValue(a).localeCompare(textValue(b), currentLang);
            });

            if (labelEl) {
                labelEl.style.display = 'flex';
                labelEl.textContent = hasActiveSession ? t('account.all_accounts') : t('account.choose_account');
            }

            sorted.forEach(accName => {
                const isCurrent = hasActiveSession && accName === activeAccount;
                grid.appendChild(createPlatformAccountCard(platform, accName, meta, hasActiveSession, isCurrent));
            });

            builtSections.push(section);
            section.querySelector('.platform-save-session-btn')?.addEventListener('click', () => {
                if (typeof window.openAddAccountModal === 'function') {
                    window.openAddAccountModal(platform);
                }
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

