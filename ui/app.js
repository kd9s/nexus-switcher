// Nexus Switcher — Main UI Orchestrator (ES Modules, native Tauri v2 IPC).
import { escapeHtml, hooks, loadAllPersistentData, tauriInvoke, tauriListen, textValue } from './js/core.js';
import { applyTranslations, getCurrentLang, getDir, loadTranslations, setLanguage, t } from './js/i18n.js';
import { initGlobalErrorHandlers, initGlobalEscapeHandler, showToast, updateToggleButton } from './js/ui.js';
import {
    initBackupView,
    runAutoBackup,
    saveAccountNotes,
    saveCustomCovers,
    saveGameAccounts,
    savePlatformAccountsCatalog,
    savePlaytime,
    saveSteamAccountsCatalog,
    updateAutoBackupLastTimeUI,
} from './js/backup.js';
import {
    forceRefreshServerStatus,
    initGameBoosterUI,
    initPowerPlanControls,
    initVramOptimizer,
    loadPowerPlanWidget,
    loadStorageOverviewWidget,
    renderServerStatusWidget,
    startPerformanceMonitor,
    stopPerformanceMonitor,
} from './js/performance.js';
import { initSteamControls, loadSteamAccounts } from './js/steam.js';
import { fetchFreeGames, initGamesView, loadInstalledGames } from './js/games.js';
import {
    initAddAccountModal,
    initKillAllLaunchers,
    initUnifiedLauncher,
    renderPlatformAccountsSections,
} from './js/platforms.js';

function initNavigation() {
    const navItems = document.querySelectorAll('.nav-item');
    const viewSections = document.querySelectorAll('.view-section');

    navItems.forEach((item) => {
        item.addEventListener('click', (e) => {
            e.preventDefault();
            navItems.forEach((nav) => nav.classList.remove('active'));
            item.classList.add('active');

            const target = item.getAttribute('data-target');
            viewSections.forEach((section) => {
                section.style.display = 'none';
                section.classList.remove('active');
            });

            const targetSection = document.getElementById(`view-${target}`);
            if (targetSection) {
                targetSection.style.display = 'block';
                targetSection.classList.add('active');

                const titleEl = document.querySelector('.header-text h1');
                const descEl = document.querySelector('.header-text p');
                if (titleEl && descEl) {
                    titleEl.setAttribute('data-i18n', `header.${target}_title`);
                    descEl.setAttribute('data-i18n', `header.${target}_desc`);
                    titleEl.innerText = t(`header.${target}_title`);
                    descEl.innerText = t(`header.${target}_desc`);
                }

                const viewToggle = document.querySelector('.header-actions .view-toggle');
                if (viewToggle) {
                    viewToggle.style.display = (target === 'accounts' || target === 'games') ? '' : 'none';
                }

                document.querySelector('.main-content')?.scrollTo({ top: 0, behavior: 'instant' });
                item.blur();

                if (target === 'games') {
                    const grid = document.getElementById('installedGamesGrid');
                    if (grid && grid.children.length <= 1) loadInstalledGames();
                    setTimeout(() => fetchFreeGames(), 100);
                }
            }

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
        });
    });
}

function initThemeAndViewMode() {
    const colorBtns = document.querySelectorAll('.color-btn');
    const root = document.documentElement;
    const legacyColors = {
        '#60cdff': '#0a84ff',
        '#6ccb5f': '#30d158',
        '#ff99a4': '#ff375f',
        '#b794f6': '#bf5af2',
        '#fce100': '#ff9f0a',
    };

    const storedColor = localStorage.getItem('nexus_theme_color');
    if (storedColor && legacyColors[storedColor]) {
        localStorage.setItem('nexus_theme_color', legacyColors[storedColor]);
    }

    const applyThemeColor = (color) => {
        root.style.setProperty('--primary', color);
        colorBtns.forEach((btn) => {
            btn.classList.toggle('is-selected', btn.getAttribute('data-color') === color);
        });
    };
    hooks.applyThemeColor = applyThemeColor;

    const savedColor = localStorage.getItem('nexus_theme_color');
    if (savedColor) applyThemeColor(savedColor);

    colorBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            const color = btn.getAttribute('data-color');
            localStorage.setItem('nexus_theme_color', color);
            applyThemeColor(color);
        });
    });

    const viewBtns = document.querySelectorAll('.view-toggle-btn[data-view]');
    const gridsToToggle = ['accountsGrid', 'installedGamesGrid'];
    const applyViewMode = (view) => {
        viewBtns.forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-view') === view);
        });
        gridsToToggle.forEach((gridId) => {
            document.getElementById(gridId)?.classList.toggle('list-view', view === 'list');
        });
        document.querySelectorAll('.platform-accounts-grid').forEach((grid) => {
            grid.classList.toggle('list-view', view === 'list');
        });
    };
    hooks.applyViewMode = applyViewMode;

    const savedView = localStorage.getItem('nexus_view_mode') === 'list' ? 'list' : 'grid';
    applyViewMode(savedView);
    viewBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            const view = btn.getAttribute('data-view');
            applyViewMode(view);
            localStorage.setItem('nexus_view_mode', view);
        });
    });
}

function initSettingsView() {
    // Language switcher
    const langButtons = document.querySelectorAll('[data-lang]');
    langButtons.forEach((btn) => {
        if (btn.getAttribute('data-lang') === getCurrentLang()) btn.classList.add('active');
        btn.addEventListener('click', async () => {
            const lang = btn.getAttribute('data-lang');
            if (lang === getCurrentLang()) return;
            await setLanguage(lang);
            langButtons.forEach((b) => b.classList.toggle('active', b.getAttribute('data-lang') === lang));
            showToast(t('toast.language_changed'), 'info');
            setTimeout(() => {
                loadSteamAccounts();
                loadInstalledGames();
                renderPlatformAccountsSections();
                updateAutoBackupLastTimeUI();
                hooks.refreshBoosterUI();
                hooks.checkSteamStatus();
                loadPowerPlanWidget();
                loadStorageOverviewWidget();
                renderServerStatusWidget();
            }, 100);
        });
    });

    // Auto-start toggle
    const toggleAutoStartBtn = document.getElementById('toggleAutoStart');
    if (toggleAutoStartBtn) {
        tauriInvoke('get_autostart').then((isEnabled) => updateToggleButton(toggleAutoStartBtn, isEnabled));
        toggleAutoStartBtn.addEventListener('click', async () => {
            const currentState = toggleAutoStartBtn.classList.contains('active-acc-btn');
            toggleAutoStartBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
            try {
                const newState = await tauriInvoke('set_autostart', { enable: !currentState });
                updateToggleButton(toggleAutoStartBtn, newState);
            } catch (e) {
                updateToggleButton(toggleAutoStartBtn, currentState);
                showToast(e.message || t('common.error'), 'error');
            }
        });
    }

    // Data encryption toggle
    const encToggle = document.getElementById('toggleEncryption');
    if (encToggle) {
        updateToggleButton(encToggle, localStorage.getItem('nexus_encryption') === 'true');
        encToggle.addEventListener('click', async () => {
            const available = await tauriInvoke('is_encryption_available');
            if (!available) {
                showToast(t('settings.encryption_unavailable'), 'warning');
                return;
            }
            const newState = !(localStorage.getItem('nexus_encryption') === 'true');
            localStorage.setItem('nexus_encryption', String(newState));
            updateToggleButton(encToggle, newState);
            saveGameAccounts();
            saveAccountNotes();
            savePlaytime();
            saveCustomCovers();
            saveSteamAccountsCatalog();
            savePlatformAccountsCatalog();
            showToast(newState ? t('toast.encryption_enabled') : t('toast.encryption_disabled'), newState ? 'success' : 'info');
        });
    }

    // Windows Tray Notifications toggle + test button
    const toggleTrayNotifBtn = document.getElementById('toggleTrayNotifications');
    const testTrayNotifBtn = document.getElementById('testTrayNotificationBtn');
    const initialTrayNotif = localStorage.getItem('nexus_tray_notifications') !== 'false';
    tauriInvoke('set_tray_notifications_enabled', { enabled: initialTrayNotif }).catch(() => {});
    if (toggleTrayNotifBtn) {
        updateToggleButton(toggleTrayNotifBtn, initialTrayNotif);
        toggleTrayNotifBtn.addEventListener('click', async () => {
            const nextState = !toggleTrayNotifBtn.classList.contains('active-acc-btn');
            localStorage.setItem('nexus_tray_notifications', String(nextState));
            updateToggleButton(toggleTrayNotifBtn, nextState);
            await tauriInvoke('set_tray_notifications_enabled', { enabled: nextState }).catch(() => {});
        });
    }
    testTrayNotifBtn?.addEventListener('click', async () => {
        testTrayNotifBtn.disabled = true;
        try {
            const res = await tauriInvoke('send_windows_notification', {
                title: 'Nexus Switcher',
                body: t('settings.test_notification_body'),
            });
            if (!res || !res.success) showToast((res && res.error) || t('common.error'), 'error');
        } catch (e) {
            showToast(e.message || t('common.error'), 'error');
        } finally {
            setTimeout(() => { testTrayNotifBtn.disabled = false; }, 1200);
        }
    });

    // App version badges
    tauriInvoke('app_version').then((v) => {
        const ver1 = document.getElementById('appVersionDisplay');
        const ver2 = document.getElementById('appVersionDisplay2');
        if (ver1) ver1.innerText = `v${v}`;
        if (ver2) ver2.innerText = `v${v}`;
    });
}

function initUpdateChecker() {
    const checkUpdateBtn = document.getElementById('checkUpdateBtn');
    const updateStatus = document.getElementById('updateStatus');
    let unlistenUpdateProgress = null;

    checkUpdateBtn?.addEventListener('click', async () => {
        const btnText = t('settings.check_updates');
        checkUpdateBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(btnText)}`;
        checkUpdateBtn.disabled = true;
        if (updateStatus) updateStatus.innerHTML = '';

        try {
            const res = await tauriInvoke('check_updates');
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
                        <div class="update-box update-box--available">
                            <strong class="text-success"><i class="fa-solid fa-circle-check"></i> ${escapeHtml(t('settings.update_available'))} (v${latest})</strong>
                            <p class="update-box-sub">${escapeHtml(t('settings.current_version'))}: v${current}</p>
                            <div class="update-actions-row">
                                ${installerUrl ? `<button class="btn btn-primary btn-compact" id="installUpdateNowBtn" data-installer-url="${installerUrl}"><i class="fa-solid fa-cloud-arrow-down"></i> ${escapeHtml(t('settings.install_update_now'))}${escapeHtml(sizeMB)}</button>` : ''}
                                ${updateUrl ? `<button class="btn btn-compact" id="downloadUpdateBtn" data-url="${updateUrl}"><i class="fa-brands fa-github"></i> ${escapeHtml(t('settings.view_on_github'))}</button>` : ''}
                            </div>
                            <div class="update-progress-wrap is-hidden" id="updateProgressWrap">
                                <div class="update-progress-track"><div class="update-progress-bar" id="updateProgressBar"></div></div>
                                <div class="update-progress-text" id="updateProgressText">0%</div>
                            </div>
                        </div>`;

                    const installBtn = document.getElementById('installUpdateNowBtn');
                    installBtn?.addEventListener('click', async () => {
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
                                    txt.textContent = pct >= 100 ? t('settings.launching_installer') : `${pct}% (${dlMB}${totMB})`;
                                }
                            });
                            const dlRes = await tauriInvoke('download_and_install_update', { url });
                            if (!dlRes || !dlRes.success) throw new Error((dlRes && dlRes.error) || t('settings.update_download_failed'));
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

                    document.getElementById('downloadUpdateBtn')?.addEventListener('click', (e) => {
                        const url = e.currentTarget.getAttribute('data-url');
                        if (url) tauriInvoke('open_external', { url });
                    });
                } else {
                    updateStatus.innerHTML = `
                        <div class="update-box update-box--latest">
                            <strong><i class="fa-solid fa-check muted-sm"></i> ${escapeHtml(t('settings.up_to_date'))}</strong>
                            <p class="update-box-sub">v${current}</p>
                        </div>`;
                }
            } else if (updateStatus) {
                updateStatus.innerHTML = `
                    <div class="update-box update-box--error">
                        <strong class="text-danger"><i class="fa-solid fa-circle-exclamation"></i> ${escapeHtml(t('settings.update_check_error'))}</strong>
                    </div>`;
            }
        } catch (_) {
            if (updateStatus) updateStatus.innerHTML = `<span class="text-danger">${escapeHtml(t('settings.connection_error'))}</span>`;
        }

        checkUpdateBtn.innerHTML = `<i class="fa-solid fa-arrows-rotate"></i> <span data-i18n="settings.check_updates">${escapeHtml(btnText)}</span>`;
        checkUpdateBtn.disabled = false;
    });

    // Silent startup update check
    setTimeout(async () => {
        try {
            const res = await tauriInvoke('check_updates');
            if (res && res.success && res.hasUpdate) {
                const msg = t('settings.update_available_toast')
                    .replace('{latest}', String(res.latest || ''))
                    .replace('{current}', String(res.current || ''));
                showToast(msg, 'info', { title: t('toast.update_available'), duration: 8000, icon: 'fa-solid fa-arrow-up' });
            }
        } catch (_) {}
    }, 3000);
}

document.addEventListener('DOMContentLoaded', async () => {
    await Promise.all([loadTranslations(), loadAllPersistentData()]);

    document.documentElement.setAttribute('lang', getCurrentLang());
    document.documentElement.setAttribute('dir', getDir());
    applyTranslations();
    tauriInvoke('set_tray_lang', { lang: getCurrentLang() }).catch(() => {});

    // Wire all feature modules
    initGlobalErrorHandlers();
    initGlobalEscapeHandler();
    initNavigation();
    initThemeAndViewMode();
    initBackupView();
    initGameBoosterUI();
    initVramOptimizer();
    initPowerPlanControls();
    initSteamControls();
    initGamesView();
    initUnifiedLauncher();
    initAddAccountModal();
    initKillAllLaunchers();
    initSettingsView();
    initUpdateChecker();

    // Header refresh button
    const refreshBtn = document.getElementById('refreshAccountsBtn');
    refreshBtn?.addEventListener('click', async () => {
        const icon = refreshBtn.querySelector('i');
        icon?.classList.add('fa-spin');
        refreshBtn.disabled = true;
        try {
            await loadSteamAccounts();
            await renderPlatformAccountsSections();
        } catch (e) {
            console.error(e);
        }
        setTimeout(() => {
            icon?.classList.remove('fa-spin');
            refreshBtn.disabled = false;
        }, 500);
    });

    document.getElementById('refreshServerStatusBtn')?.addEventListener('click', () => forceRefreshServerStatus());
    document.getElementById('refreshStorageBtn')?.addEventListener('click', () => loadStorageOverviewWidget());

    // System Tray Quick-Switch notification listener
    tauriListen('tray-account-switched', async (_e, data) => {
        if (!data) return;
        if (data.success) {
            showToast(`${t('toast.account_switched')}: ${data.accountName || ''}`, 'success', { duration: 3500 });
        } else {
            showToast(t('toast.account_switch_failed'), 'error');
        }
        setTimeout(async () => {
            await loadSteamAccounts();
            await renderPlatformAccountsSections();
        }, 1200);
    });

    await loadSteamAccounts();
    await renderPlatformAccountsSections();

    // Automatic periodic backups
    updateAutoBackupLastTimeUI();
    setTimeout(() => runAutoBackup({ includeSteam: true }).catch(() => {}), 4000);
    setInterval(() => runAutoBackup({ includeSteam: true }).catch(() => {}), 30 * 60 * 1000);
});
