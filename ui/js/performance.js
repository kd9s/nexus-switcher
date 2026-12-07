// Performance monitor, Game Booster, VRAM/Cache Optimizer, Power Plans, Storage Overview, Steam Servers.
import { escapeHtml, hooks, state, tauriInvoke, textValue } from './core.js';
import { getLocale, t } from './i18n.js';
import { askConfirm, showToast } from './ui.js';

const DEFAULT_BOOSTER_PROCESSES = [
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

let performanceMonitorInterval = null;
let perfUpdating = false;
let lastServerStatusCheck = 0;
let cachedServerStatus = null;

export function initBoosterProcesses() {
    try {
        const saved = localStorage.getItem('nexus_booster_processes');
        if (saved) {
            state.boosterProcesses = JSON.parse(saved);
            DEFAULT_BOOSTER_PROCESSES.forEach((dp) => {
                if (!state.boosterProcesses.find((p) => p.name === dp.name)) {
                    state.boosterProcesses.push({ ...dp });
                }
            });
            return;
        }
    } catch (_) {}
    state.boosterProcesses = DEFAULT_BOOSTER_PROCESSES.map((p) => ({ ...p }));
}

export function saveBoosterProcesses() {
    localStorage.setItem('nexus_booster_processes', JSON.stringify(state.boosterProcesses));
}

async function updateMemoryUI() {
    let mem = { totalGB: '0.0', usedGB: '0.0', freeGB: '0.0', percent: 0 };
    try {
        const stats = await tauriInvoke('get_system_stats');
        if (stats && stats.ram) {
            mem = {
                totalGB: stats.ram.totalGB,
                usedGB: stats.ram.usedGB,
                freeGB: stats.ram.freeGB || '0.0',
                percent: stats.ram.usagePercent,
            };
        }
    } catch (_) {}

    const memText = document.getElementById('memoryUsageText');
    const memBar = document.getElementById('memoryBar');
    if (memText) memText.textContent = `${mem.usedGB} GB / ${mem.totalGB} GB (${mem.percent}%)`;
    if (memBar) {
        memBar.style.width = `${mem.percent}%`;
        memBar.style.background = mem.percent > 85 ? 'var(--danger)' : mem.percent > 65 ? '#f59e0b' : 'var(--success)';
    }
}

export async function runGameBoost() {
    const enabledProcesses = state.boosterProcesses.filter((p) => p.enabled);
    if (enabledProcesses.length === 0) return { freed: 0, killed: 0 };
    const names = enabledProcesses
        .map((p) => textValue(p.name).replace(/"/g, ''))
        .filter((name) => /^[\w.\- ]+\.exe$/i.test(name));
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

export function showBoostStats(freed, killed) {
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

export function renderBoosterProcessList() {
    const listEl = document.getElementById('boosterProcessList');
    if (!listEl || !Array.isArray(state.boosterProcesses)) return;
    listEl.innerHTML = '';
    state.boosterProcesses.forEach((proc, index) => {
        if (!proc || typeof proc !== 'object') return;
        const item = document.createElement('div');
        item.className = `booster-process-item${proc.enabled ? ' is-enabled' : ''}`;
        const icon = /^[a-z0-9\-\s]+$/i.test(textValue(proc.icon)) ? proc.icon : 'fa-solid fa-circle';
        item.innerHTML = `
            <i class="${icon} booster-proc-icon"></i>
            <span class="booster-proc-label">${escapeHtml(proc.label)}</span>
            <span class="booster-mini-switch" aria-hidden="true"></span>
        `;
        item.addEventListener('click', () => {
            state.boosterProcesses[index].enabled = !state.boosterProcesses[index].enabled;
            saveBoosterProcesses();
            renderBoosterProcessList();
        });
        listEl.appendChild(item);
    });
}

export function initGameBoosterUI() {
    initBoosterProcesses();
    const toggleGameBoosterBtn = document.getElementById('toggleGameBooster');
    const boosterSection = document.getElementById('boosterSection');
    const manualBoostBtn = document.getElementById('manualBoostBtn');

    const updateUI = () => {
        if (!toggleGameBoosterBtn) return;
        toggleGameBoosterBtn.classList.toggle('active-acc-btn', state.isGameBoosterEnabled);
        if (state.isGameBoosterEnabled) {
            toggleGameBoosterBtn.innerHTML = `<i class="fa-solid fa-rocket text-success"></i> <span data-i18n="settings.enabled">${t('settings.enabled')}</span>`;
            if (boosterSection) boosterSection.style.display = 'block';
        } else {
            toggleGameBoosterBtn.innerHTML = `<i class="fa-solid fa-power-off"></i> <span data-i18n="settings.disabled">${t('settings.disabled')}</span>`;
            if (boosterSection) boosterSection.style.display = 'none';
        }
    };

    hooks.refreshBoosterUI = () => {
        updateUI();
        renderBoosterProcessList();
    };

    if (toggleGameBoosterBtn) {
        toggleGameBoosterBtn.addEventListener('click', () => {
            state.isGameBoosterEnabled = !state.isGameBoosterEnabled;
            localStorage.setItem('nexus_game_booster', String(state.isGameBoosterEnabled));
            updateUI();
            renderBoosterProcessList();
        });
        updateUI();
        renderBoosterProcessList();
    }

    manualBoostBtn?.addEventListener('click', async () => {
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

async function updatePerformanceUIInner() {
    let stats;
    let gpu;
    try {
        [stats, gpu] = await Promise.all([
            tauriInvoke('get_system_stats'),
            tauriInvoke('get_gpu_stats'),
        ]);
    } catch (e) {
        console.error('updatePerformanceUI', e);
        return;
    }
    if (!stats || !stats.cpu || !stats.ram) return;

    const cpuBar = document.getElementById('perfCpuBar');
    const cpuText = document.getElementById('perfCpuText');
    const cpuModel = document.getElementById('perfCpuModel');
    if (cpuBar && cpuText) {
        cpuBar.style.width = `${stats.cpu.usage}%`;
        cpuText.innerText = `${stats.cpu.usage}%`;
        cpuBar.style.background = stats.cpu.usage > 80 ? 'var(--danger)' : stats.cpu.usage > 60 ? 'var(--warning)' : 'var(--primary)';
    }
    if (cpuModel) {
        cpuModel.innerHTML = `<bdi dir="ltr">${escapeHtml(stats.cpu.model)}</bdi> • ${stats.cpu.cores} ${escapeHtml(t('performance.cores'))}`;
    }

    const ramBar = document.getElementById('perfRamBar');
    const ramText = document.getElementById('perfRamText');
    if (ramBar && ramText) {
        ramBar.style.width = `${stats.ram.usagePercent}%`;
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
        gpuBar.style.width = `${gpu.usage}%`;
        gpuText.innerText = `${gpu.usage}%`;
        gpuBar.style.background = gpu.usage > 80 ? 'var(--danger)' : gpu.usage > 60 ? 'var(--warning)' : 'var(--primary)';
        if (gpuName) gpuName.innerText = gpu.name || 'GPU';
        if (gpuTemp) gpuTemp.innerText = gpu.temp ? `🌡 ${gpu.temp}°C` : '';

        if (vramText && vramBar && gpu.memTotal > 0) {
            const used = gpu.memUsed || 0;
            const total = gpu.memTotal;
            const percent = Math.round((used / total) * 100);
            vramText.innerText = `${used} / ${total} MB (${percent}%)`;
            vramBar.style.width = `${percent}%`;
            vramBar.style.background = percent > 85 ? 'var(--danger)' : percent > 70 ? 'var(--warning)' : 'var(--primary)';
        }
    } else if (gpuText) {
        gpuText.innerText = t('performance.no_gpu');
        if (gpuBar) gpuBar.style.width = '0%';
        if (vramText) vramText.innerText = t('vram.unavailable');
        if (vramBar) vramBar.style.width = '0%';
    }

    const uptimeEl = document.getElementById('perfUptime');
    if (uptimeEl) {
        const h = Math.floor(stats.uptime / 3600);
        const m = Math.floor((stats.uptime % 3600) / 60);
        uptimeEl.innerText = `${h}h ${m}m`;
    }
}

export async function updatePerformanceUI() {
    if (perfUpdating) return;
    perfUpdating = true;
    try {
        await updatePerformanceUIInner();
    } finally {
        perfUpdating = false;
    }
}

export function startPerformanceMonitor() {
    if (performanceMonitorInterval) return;
    updatePerformanceUI();
    performanceMonitorInterval = setInterval(updatePerformanceUI, 2000);
}

export function stopPerformanceMonitor() {
    if (performanceMonitorInterval) {
        clearInterval(performanceMonitorInterval);
        performanceMonitorInterval = null;
    }
}

function renderPowerPlanState(data) {
    const badge = document.getElementById('powerPlanActiveBadge');
    const container = document.getElementById('powerPlanButtons');
    if (badge) badge.innerText = (data && data.activeName) ? data.activeName : '-';
    if (container) {
        const activePreset = (data && data.activePreset) || '';
        container.querySelectorAll('.power-plan-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-power-preset') === activePreset);
        });
    }
}

export async function loadPowerPlanWidget() {
    try {
        const data = await tauriInvoke('get_power_plan');
        renderPowerPlanState(data);
    } catch (e) {
        console.error('get_power_plan:', e);
    }
}

export function initPowerPlanControls() {
    const container = document.getElementById('powerPlanButtons');
    document.getElementById('refreshPowerPlanBtn')?.addEventListener('click', () => loadPowerPlanWidget());
    if (!container) return;
    container.querySelectorAll('.power-plan-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const preset = btn.getAttribute('data-power-preset');
            if (!preset) return;
            const allBtns = container.querySelectorAll('.power-plan-btn');
            allBtns.forEach((b) => { b.disabled = true; });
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
                allBtns.forEach((b) => { b.disabled = false; });
            }
        });
    });
}

export async function loadStorageOverviewWidget() {
    const disksEl = document.getElementById('storageDisksList');
    const gamesEl = document.getElementById('storageTopGamesList');
    const summaryEl = document.getElementById('storageGamesSummary');
    if (!disksEl && !gamesEl) return;

    try {
        const res = await tauriInvoke('get_storage_overview');
        if (!res || !res.success) return;

        if (summaryEl) {
            summaryEl.innerHTML = res.totalGamesCount > 0
                ? `${escapeHtml(t('storage.games_total'))}: <bdi dir="ltr">${escapeHtml(res.totalGamesGB)} GB</bdi> (${res.totalGamesCount})`
                : '';
        }

        if (disksEl) {
            const disks = Array.isArray(res.disks) ? res.disks : [];
            if (disks.length === 0) {
                disksEl.innerHTML = '<div class="muted-sm">-</div>';
            } else {
                disksEl.innerHTML = disks.map((d) => {
                    const pct = Number(d.usagePercent || 0);
                    const barClass = pct >= 90 ? 'storage-bar-fill--danger' : pct >= 75 ? 'storage-bar-fill--warn' : '';
                    const label = escapeHtml(d.drive || d.mount || '');
                    const vol = d.name ? ` (${escapeHtml(d.name)})` : '';
                    return `
                        <div class="storage-disk-item">
                            <div class="storage-disk-top">
                                <span class="storage-disk-label"><bdi dir="ltr">${label}</bdi>${vol}</span>
                                <span class="storage-disk-sub" dir="ltr">${pct}%</span>
                            </div>
                            <div class="storage-bar-track">
                                <div class="storage-bar-fill ${barClass}" style="width: ${Math.min(100, Math.max(2, pct))}%;"></div>
                            </div>
                            <div class="storage-disk-sub"><bdi dir="ltr">${escapeHtml(d.availableGB)} GB</bdi> ${escapeHtml(t('storage.free_of'))} <bdi dir="ltr">${escapeHtml(d.totalGB)} GB</bdi></div>
                        </div>`;
                }).join('');
            }
        }

        if (gamesEl) {
            const topGames = Array.isArray(res.topGames) ? res.topGames : [];
            if (topGames.length === 0) {
                gamesEl.innerHTML = `<div class="muted-sm">${escapeHtml(t('storage.no_games'))}</div>`;
            } else {
                gamesEl.innerHTML = topGames.map((g, idx) => {
                    const platLabel = g.platform === 'steam' ? 'Steam' : g.platform === 'epic' ? 'Epic' : escapeHtml(g.platform || '');
                    const drivePart = g.drive ? ` • ${escapeHtml(g.drive)}` : '';
                    const pct = Math.min(100, Math.max(4, Number(g.barPercent || 10)));
                    return `
                        <div class="storage-game-row">
                            <div class="storage-game-info">
                                <div class="storage-game-top">
                                    <span class="storage-game-name"><bdi class="storage-game-title-text" dir="auto">${escapeHtml(g.name)}</bdi><span class="storage-game-meta" dir="ltr">${platLabel}${drivePart}</span></span>
                                    <span class="storage-game-size" dir="ltr">${escapeHtml(g.sizeGB)} GB</span>
                                </div>
                                <div class="storage-bar-track storage-bar-track--thin">
                                    <div class="storage-bar-fill" style="width: ${pct}%;"></div>
                                </div>
                            </div>
                            ${g.installPath ? `<button type="button" class="btn storage-game-open-btn" data-storage-open-idx="${idx}" title="${escapeHtml(t('storage.open_folder'))}"><i class="fa-solid fa-folder-open"></i></button>` : ''}
                        </div>`;
                }).join('');

                gamesEl.querySelectorAll('[data-storage-open-idx]').forEach((btn) => {
                    btn.addEventListener('click', () => {
                        const item = topGames[Number(btn.getAttribute('data-storage-open-idx'))];
                        if (item && item.installPath) {
                            tauriInvoke('open_folder', { path: item.installPath }).catch(() => {});
                        }
                    });
                });
            }
        }
    } catch (e) {
        console.error('get_storage_overview:', e);
    }
}

export function initVramOptimizer() {
    const clearBtn = document.getElementById('clearShaderCacheBtn');
    const clearLauncherBtn = document.getElementById('clearLauncherCacheBtn');
    const restartBtn = document.getElementById('restartGpuDriverBtn');
    const freedStats = document.getElementById('vramFreedStats');
    const freedText = document.getElementById('vramFreedText');

    clearLauncherBtn?.addEventListener('click', async () => {
        if (!(await askConfirm(t('vram.confirm_launcher_cache'), { title: t('vram.clear_launcher_cache'), confirmText: t('modal.confirm') }))) return;
        const orig = clearLauncherBtn.innerHTML;
        clearLauncherBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>${t('vram.clearing')}</span>`;
        clearLauncherBtn.disabled = true;
        try {
            const result = await tauriInvoke('clear_launcher_caches');
            if (result && result.success) {
                const mb = parseFloat(result.freedMB);
                const detail = Array.isArray(result.breakdown) && result.breakdown.length
                    ? ' — ' + result.breakdown.map((b) => `${b.launcher}: ${b.freedMB} MB`).join(' • ')
                    : '';
                if (mb > 0 && freedStats && freedText) {
                    freedText.innerText = `${t('vram.freed')} ${result.freedMB} MB${detail}`;
                    freedStats.style.display = 'block';
                    setTimeout(() => { freedStats.style.display = 'none'; }, 10000);
                }
                showToast(mb > 0 ? `${t('vram.freed')} ${result.freedMB} MB` : t('vram.no_files'), mb > 0 ? 'success' : 'info', { title: t('vram.clear_launcher_cache') });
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

    clearBtn?.addEventListener('click', async () => {
        if (!(await askConfirm(t('vram.confirm_cache'), { title: t('vram.clear_cache'), confirmText: t('modal.confirm') }))) return;
        const orig = clearBtn.innerHTML;
        clearBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>${t('vram.clearing')}</span>`;
        clearBtn.disabled = true;
        try {
            const result = await tauriInvoke('clear_shader_cache');
            if (result && result.success) {
                const mb = parseFloat(result.freedMB);
                if (mb > 0 && freedStats && freedText) {
                    freedText.innerText = `${t('vram.freed')} ${result.freedMB} MB (${result.cleanedCount} ${t('vram.folders')})`;
                    freedStats.style.display = 'block';
                    setTimeout(() => { freedStats.style.display = 'none'; }, 8000);
                }
                showToast(mb > 0 ? `${t('vram.freed')} ${result.freedMB} MB` : t('vram.no_files'), mb > 0 ? 'success' : 'info', { title: t('vram.cleared') });
                updatePerformanceUI();
            } else {
                showToast((result && result.error) || 'unknown', 'error', { title: t('common.error') });
            }
        } catch (e) {
            showToast(e.message, 'error', { title: t('common.error') });
        } finally {
            clearBtn.innerHTML = orig;
            clearBtn.disabled = false;
        }
    });

    restartBtn?.addEventListener('click', async () => {
        if (!(await askConfirm(t('vram.confirm_driver'), { title: t('vram.restart_driver'), confirmText: t('modal.confirm') }))) return;
        const orig = restartBtn.innerHTML;
        restartBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>${t('vram.restarting')}</span>`;
        restartBtn.disabled = true;
        try {
            const result = await tauriInvoke('restart_gpu_driver');
            if (result && result.success) {
                showToast(t('vram.vram_cleared'), 'success', { title: t('vram.driver_restarted') });
                setTimeout(updatePerformanceUI, 2000);
            } else {
                showToast((result && result.error) || 'unknown', 'error', { title: t('common.error') });
            }
        } catch (e) {
            showToast(e.message, 'error', { title: t('common.error') });
        } finally {
            restartBtn.innerHTML = orig;
            restartBtn.disabled = false;
        }
    });
}

function getStatusClass(status) {
    const s = (status || '').toLowerCase();
    if (s === 'normal' || s === 'good') return 'normal';
    if (s === 'minor' || s === 'slow') return 'minor';
    if (s === 'major' || s === 'critical') return 'major';
    if (s === 'offline' || s === 'down') return 'offline';
    return 'normal';
}

export async function renderServerStatusWidget() {
    const container = document.getElementById('serverStatusContent');
    if (!container) return;

    container.innerHTML = `<div class="servers-checking"><i class="fa-solid fa-spinner fa-spin"></i> ${t('servers.checking')}</div>`;

    let result;
    try {
        const now = Date.now();
        if (cachedServerStatus && (now - lastServerStatusCheck) < 60000) {
            result = cachedServerStatus;
        } else {
            result = await tauriInvoke('get_steam_status');
            if (result && result.success) {
                cachedServerStatus = result;
                lastServerStatusCheck = now;
            }
        }
    } catch (_) {
        result = { success: false };
    }

    if (!result || !result.success || !result.services) {
        container.innerHTML = `
            <div class="retry-state-box retry-state-box--center">
                <span class="text-danger muted-sm"><i class="fa-solid fa-wifi"></i> ${escapeHtml(t('servers.no_data'))}</span>
                <button type="button" class="btn btn-compact retry-inline-btn">
                    <i class="fa-solid fa-arrows-rotate"></i> ${escapeHtml(t('common.retry'))}
                </button>
            </div>`;
        container.querySelector('.retry-inline-btn')?.addEventListener('click', () => forceRefreshServerStatus());
        return;
    }

    let html = '';
    for (const name in result.services) {
        const svc = result.services[name];
        const cls = getStatusClass(svc.status);
        const latencyText = svc.latency ? ` <span class="server-latency" dir="ltr">${svc.latency}ms</span>` : '';
        html += `
            <div class="server-row">
                <span class="server-name" dir="ltr">${escapeHtml(name)}</span>
                <span class="server-status-badge ${cls}">
                    <span class="pulse"></span>
                    ${t(`servers.${cls}`)}${latencyText}
                </span>
            </div>`;
    }
    const lastTime = new Date().toLocaleTimeString(getLocale());
    container.innerHTML = html + `<div class="server-last-checked">${t('servers.last_checked')}: ${lastTime}</div>`;
}

export function forceRefreshServerStatus() {
    cachedServerStatus = null;
    return renderServerStatusWidget();
}
