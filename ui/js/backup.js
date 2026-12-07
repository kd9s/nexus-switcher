// Persistence helpers, automatic backup, Steam backup/restore, and portable export/import.
import {
    DATA_FILES,
    hooks,
    isPlainObject,
    normalizeSteamUsers,
    state,
    tauriInvoke,
    writeEncryptedJson,
} from './core.js';
import { getCurrentLang, getLocale, setLanguage, t } from './i18n.js';
import { askConfirm, showToast, updateToggleButton } from './ui.js';

let autoBackupTimer = null;
let autoBackupRunning = false;

export function saveGameAccounts() {
    writeEncryptedJson(DATA_FILES.gameAccounts, state.gameAccounts);
    scheduleAutoBackup();
}

export function saveAccountNotes() {
    writeEncryptedJson(DATA_FILES.accountNotes, state.accountNotes);
    scheduleAutoBackup();
}

export function savePlaytime() {
    writeEncryptedJson(DATA_FILES.playtime, state.playtimeData);
    scheduleAutoBackup();
}

export function saveCustomCovers() {
    writeEncryptedJson(DATA_FILES.covers, state.customCovers);
    scheduleAutoBackup();
}

export function saveSteamAccountsCatalog() {
    writeEncryptedJson(DATA_FILES.steamCatalog, state.steamAccountsCatalog);
    scheduleAutoBackup();
}

export function savePlatformAccountsCatalog() {
    writeEncryptedJson(DATA_FILES.platformCatalog, state.platformAccountsCatalog);
    scheduleAutoBackup();
}

export function updateAutoBackupLastTimeUI() {
    const el = document.getElementById('autoBackupLastTime');
    if (!el) return;
    const ts = Number(localStorage.getItem('nexus_last_auto_backup') || 0);
    if (!ts) {
        el.textContent = '';
        return;
    }
    const timeStr = new Date(ts).toLocaleTimeString(getLocale(), {
        hour: '2-digit',
        minute: '2-digit',
    });
    el.textContent = `${t('backup.last_auto_backup')} ${timeStr}`;
}

export function scheduleAutoBackup() {
    if (autoBackupTimer) clearTimeout(autoBackupTimer);
    autoBackupTimer = setTimeout(() => {
        autoBackupTimer = null;
        runAutoBackup({ includeSteam: false }).catch(() => {});
    }, 2000);
}

export function buildBackupPayload() {
    return {
        version: '2.0',
        timestamp: new Date().toISOString(),
        data: {
            gameAccounts: state.gameAccounts,
            accountNotes: state.accountNotes,
            playtimeData: state.playtimeData,
            customCovers: state.customCovers,
            steamAccounts: state.steamAccountsCatalog,
            platformAccounts: state.platformAccountsCatalog,
            settings: {
                lang: getCurrentLang(),
                encryption: localStorage.getItem('nexus_encryption') === 'true',
                booster: localStorage.getItem('nexus_game_booster') === 'true',
                boosterProcesses: state.boosterProcesses,
                viewMode: localStorage.getItem('nexus_view_mode') || 'grid',
                themeColor: localStorage.getItem('nexus_theme_color') || '',
                steamLaunchMode: state.steamLaunchMode || 'normal',
                trayNotifications: localStorage.getItem('nexus_tray_notifications') !== 'false',
            },
        },
    };
}

export async function runAutoBackup({ includeSteam = false, forceSteam = false } = {}) {
    if (autoBackupRunning) return;
    autoBackupRunning = true;
    try {
        const backupPayload = buildBackupPayload();
        const lastFull = Number(localStorage.getItem('nexus_last_steam_full_backup') || 0);
        const now = Date.now();
        const doFullSteamNow = forceSteam || (now - lastFull) > 30 * 60 * 1000;

        const res = await tauriInvoke('run_auto_backup', {
            payload: backupPayload,
            includeSteam,
            forceSteam,
            doFullSteamNow,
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
        autoBackupRunning = false;
    }
}

export function applyRestoredBackupData(d, applySettings = false) {
    if (!isPlainObject(d)) return false;
    try {
        if (isPlainObject(d.gameAccounts)) { state.gameAccounts = d.gameAccounts; saveGameAccounts(); }
        if (isPlainObject(d.accountNotes)) { state.accountNotes = d.accountNotes; saveAccountNotes(); }
        if (isPlainObject(d.playtimeData)) { state.playtimeData = d.playtimeData; savePlaytime(); }
        if (isPlainObject(d.customCovers)) { state.customCovers = d.customCovers; saveCustomCovers(); }
        if (isPlainObject(d.steamAccounts)) {
            state.steamAccountsCatalog = normalizeSteamUsers(d.steamAccounts);
            saveSteamAccountsCatalog();
        }
        if (isPlainObject(d.platformAccounts)) {
            state.platformAccountsCatalog = d.platformAccounts;
            savePlatformAccountsCatalog();
        }
        if (applySettings && isPlainObject(d.settings)) {
            const s = d.settings;
            if (s.themeColor && /^#[0-9a-fA-F]{3,8}$/.test(String(s.themeColor))) {
                localStorage.setItem('nexus_theme_color', s.themeColor);
                hooks.applyThemeColor(s.themeColor);
            }
            if (s.viewMode === 'list' || s.viewMode === 'grid') {
                localStorage.setItem('nexus_view_mode', s.viewMode);
                hooks.applyViewMode(s.viewMode);
            }
            if (typeof s.booster === 'boolean') {
                state.isGameBoosterEnabled = s.booster;
                localStorage.setItem('nexus_game_booster', String(s.booster));
            }
            if (Array.isArray(s.boosterProcesses)) {
                state.boosterProcesses = s.boosterProcesses;
                localStorage.setItem('nexus_booster_processes', JSON.stringify(state.boosterProcesses));
            }
            hooks.refreshBoosterUI();
            if (typeof s.steamLaunchMode === 'string') {
                hooks.applySteamLaunchMode(s.steamLaunchMode);
            }
            if (typeof s.trayNotifications === 'boolean') {
                localStorage.setItem('nexus_tray_notifications', String(s.trayNotifications));
                tauriInvoke('set_tray_notifications_enabled', { enabled: s.trayNotifications }).catch(() => {});
                updateToggleButton(document.getElementById('toggleTrayNotifications'), s.trayNotifications);
            }
            if ((s.lang === 'ar' || s.lang === 'en') && s.lang !== getCurrentLang()) {
                setLanguage(s.lang).then(() => {
                    document.querySelectorAll('[data-lang]').forEach((b) => {
                        b.classList.toggle('active', b.getAttribute('data-lang') === s.lang);
                    });
                }).catch(() => {});
            }
        }
        return true;
    } catch (e) {
        console.error('applyRestoredBackupData', e);
        return false;
    }
}

export function initBackupView() {
    hooks.scheduleAutoBackup = scheduleAutoBackup;
    hooks.runAutoBackup = runAutoBackup;
    hooks.updateAutoBackupLastTimeUI = updateAutoBackupLastTimeUI;

    const btnBackup = document.getElementById('btnBackup');
    const btnRestore = document.getElementById('btnRestore');
    const btnOpenBackupFolder = document.getElementById('btnOpenBackupFolder');
    const btnExportBackup = document.getElementById('btnExportBackup');
    const btnImportBackup = document.getElementById('btnImportBackup');
    const backupStatus = document.getElementById('backupStatus');

    const setStatus = (text, color) => {
        if (!backupStatus) return;
        backupStatus.innerText = text;
        if (color) backupStatus.style.color = color;
    };

    btnOpenBackupFolder?.addEventListener('click', () => {
        tauriInvoke('open_backup_folder').catch((e) => console.error(e));
    });

    btnExportBackup?.addEventListener('click', async () => {
        btnExportBackup.disabled = true;
        const origHtml = btnExportBackup.innerHTML;
        btnExportBackup.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${t('backup.backing_up')}`;
        try {
            const payload = buildBackupPayload();
            const res = await tauriInvoke('export_backup_file', { payload });
            if (res && res.cancelled) return;
            if (!res || !res.success) throw new Error((res && res.error) || t('backup.error'));
            setStatus(`${t('backup.export_success')} (${res.path || ''})`, 'var(--success)');
            showToast(t('backup.export_success'), 'success', { title: t('backup.export') });
        } catch (err) {
            console.error(err);
            setStatus(t('backup.error'), 'var(--danger)');
            showToast(err.message || t('backup.error'), 'error');
        } finally {
            btnExportBackup.disabled = false;
            btnExportBackup.innerHTML = origHtml;
        }
    });

    btnImportBackup?.addEventListener('click', async () => {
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
            setStatus(t('backup.import_success'), 'var(--success)');
            showToast(t('backup.import_success'), 'success', { title: t('backup.import') });
            await hooks.loadSteamAccounts();
            await hooks.renderPlatformAccountsSections();
        } catch (err) {
            console.error(err);
            setStatus(err.message || t('backup.error'), 'var(--danger)');
            showToast(err.message || t('backup.error'), 'error');
        } finally {
            btnImportBackup.disabled = false;
            btnImportBackup.innerHTML = origHtml;
        }
    });

    btnBackup?.addEventListener('click', async () => {
        btnBackup.disabled = true;
        btnBackup.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${t('backup.backing_up')}`;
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

    btnRestore?.addEventListener('click', async () => {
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
            await hooks.loadSteamAccounts();
            await hooks.renderPlatformAccountsSections();
        } catch (err) {
            console.error(err);
            setStatus(t('backup.error'), 'var(--danger)');
        } finally {
            btnRestore.disabled = false;
            btnRestore.innerHTML = restoreBtnHtml;
        }
    });
}
