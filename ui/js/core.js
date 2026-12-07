// Core Tauri v2 IPC helpers, shared application state, and pure utilities.

export const tauriInvoke = (cmd, args = {}) => window.__TAURI__.core.invoke(cmd, args);
export const tauriListen = (event, cb) => window.__TAURI__.event.listen(event, (e) => cb(null, e.payload));

export const DATA_FILES = {
    covers: 'customCovers.json',
    gameAccounts: 'gameAccounts.json',
    accountNotes: 'accountNotes.json',
    playtime: 'playtime.json',
    steamCatalog: 'steam-accounts-catalog.json',
    platformCatalog: 'platform-accounts-catalog.json',
};

export const state = {
    steamPath: '',
    loginUsers: {},
    steamAvatars: {},
    steamAccountsCatalog: {},
    platformAccountsCatalog: {},
    customCovers: {},
    gameAccounts: {},
    accountNotes: {},
    playtimeData: {},
    accountStats: {},
    gameOwnershipMap: {},
    ownershipMapCacheKey: '',
    steamLaunchMode: localStorage.getItem('nexus_steam_launch_mode') || 'normal',
    isGameBoosterEnabled: localStorage.getItem('nexus_game_booster') === 'true',
    boosterProcesses: [],
    isSwitchingAccount: false,
    isSwitchingPlatform: false,
};

// Lightweight cross-module callbacks wired during bootstrap to avoid circular imports.
export const hooks = {
    scheduleAutoBackup: () => {},
    runAutoBackup: async () => {},
    loadSteamAccounts: async () => {},
    renderPlatformAccountsSections: async () => {},
    loadInstalledGames: async () => {},
    openAddAccountModal: () => {},
    closeAddAccountModal: () => {},
    checkSteamStatus: async () => {},
    updateAutoBackupLastTimeUI: () => {},
    applyThemeColor: () => {},
    applyViewMode: () => {},
    applySteamLaunchMode: () => {},
    refreshBoosterUI: () => {},
};

export function textValue(value) {
    if (value === null || value === undefined) return '';
    return String(value);
}

export function escapeHtml(value) {
    return textValue(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function asPlainObject(value) {
    return isPlainObject(value) ? value : {};
}

export function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '-';
    const gb = n / (1024 * 1024 * 1024);
    if (gb >= 1) return `${gb.toFixed(2)} GB`;
    const mb = n / (1024 * 1024);
    return `${mb.toFixed(1)} MB`;
}

export function isSafeAccountName(name) {
    if (!name || name === '.' || name === '..') return false;
    if (name.length > 80) return false;
    if (/[<>:"/\\|?*\u0000-\u001F]/.test(name)) return false;
    if (/[. ]$/.test(name)) return false;
    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i.test(name)) return false;
    return true;
}

export function normalizeSteamUsers(users) {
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
            AllowAutoLogin: textValue(u.AllowAutoLogin),
        };
    }
    return result;
}

export async function readEncryptedJson(fileName, fallback = {}) {
    try {
        const res = await tauriInvoke('read_app_json', { fileName });
        return res !== null && res !== undefined ? res : fallback;
    } catch (e) {
        console.error('readEncryptedJson:', fileName, e);
        return fallback;
    }
}

export async function writeEncryptedJson(fileName, data) {
    try {
        const useEncryption = localStorage.getItem('nexus_encryption') === 'true';
        await tauriInvoke('write_app_json', { fileName, data, useEncryption });
    } catch (e) {
        console.error('writeEncryptedJson:', fileName, e);
    }
}

export async function loadAllPersistentData() {
    const [covers, gameAccs, notes, playtime, steamCat, platCat] = await Promise.all([
        readEncryptedJson(DATA_FILES.covers, {}),
        readEncryptedJson(DATA_FILES.gameAccounts, {}),
        readEncryptedJson(DATA_FILES.accountNotes, {}),
        readEncryptedJson(DATA_FILES.playtime, {}),
        readEncryptedJson(DATA_FILES.steamCatalog, {}),
        readEncryptedJson(DATA_FILES.platformCatalog, {}),
    ]);
    state.customCovers = asPlainObject(covers);
    state.gameAccounts = asPlainObject(gameAccs);
    state.accountNotes = asPlainObject(notes);
    state.playtimeData = asPlainObject(playtime);
    state.steamAccountsCatalog = normalizeSteamUsers(steamCat);
    state.platformAccountsCatalog = asPlainObject(platCat);
}
