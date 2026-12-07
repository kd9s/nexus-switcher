// Bilingual (Arabic / English) i18n module with RTL/LTR synchronization.
import { tauriInvoke } from './core.js';

let currentLang = localStorage.getItem('nexus_lang') || 'ar';
let translations = {};

export function getCurrentLang() {
    return currentLang;
}

export function getDir() {
    return currentLang === 'ar' ? 'rtl' : 'ltr';
}

export function getLocale() {
    return currentLang === 'ar' ? 'ar-SA' : 'en-US';
}

export async function loadTranslations() {
    try {
        const res = await fetch(`i18n/${currentLang}.json`);
        translations = res.ok ? await res.json() : {};
    } catch (e) {
        console.error('Failed to load translations:', e);
        translations = {};
    }
}

export function t(key, fallback) {
    const parts = key.split('.');
    let val = translations;
    for (const p of parts) {
        if (val && typeof val === 'object' && p in val) val = val[p];
        else return fallback || key;
    }
    return typeof val === 'string' ? val : (fallback || key);
}

export function getPlatformName(platform) {
    const key = `platforms.${platform}`;
    const label = t(key);
    return label === key ? platform : label;
}

export function applyTranslations() {
    document.querySelectorAll('[data-i18n]').forEach((el) => {
        const key = el.getAttribute('data-i18n');
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            if (!el.hasAttribute('data-i18n-placeholder')) {
                el.innerText = t(key);
            }
        } else {
            el.innerText = t(key);
        }
    });

    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
        el.placeholder = t(el.getAttribute('data-i18n-placeholder'));
    });

    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
        el.title = t(el.getAttribute('data-i18n-title'));
    });

    document.querySelectorAll('[data-i18n-label]').forEach((el) => {
        const label = t(el.getAttribute('data-i18n-label'));
        el.setAttribute('data-launch-label', label);
        if (!el.querySelector('.fa-spin')) el.textContent = label;
    });
}

export async function setLanguage(lang) {
    currentLang = lang === 'en' ? 'en' : 'ar';
    localStorage.setItem('nexus_lang', currentLang);
    await loadTranslations();
    document.documentElement.setAttribute('lang', currentLang);
    document.documentElement.setAttribute('dir', getDir());
    applyTranslations();
    tauriInvoke('set_tray_lang', { lang: currentLang }).catch(() => {});
}
