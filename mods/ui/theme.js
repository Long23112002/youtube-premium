import { configChangeEmitter, configRead } from '../config.js';

const STYLE_ID = 'ytp-theme';
const SAFE_COLOR_RE = /^[#a-zA-Z0-9(),.\s%-]+$/;

const THEME_PRESETS = {
    '#0f0f0f': { bar: '#0f0f0f', route: '#0f0f0f', panel: null },
    '#000000': { bar: '#000000', route: '#000000', panel: '#050505' },
    '#0f172a': { bar: '#0b1120', route: '#0f172a', panel: '#111c33' },
    '#14100d': { bar: '#0d0a08', route: '#14100d', panel: '#1a1410' }
};

function sanitizeColor(value, fallback) {
    if (typeof value !== 'string') return fallback;
    const trimmed = value.trim();
    if (!trimmed || !SAFE_COLOR_RE.test(trimmed)) return fallback;
    return trimmed;
}

function getOrCreateThemeStyle() {
    let styleEl = document.getElementById(STYLE_ID);
    if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_ID;
    }

    const nonceEl = document.querySelector('style[nonce]');
    if (nonceEl) {
        const nonce = nonceEl.nonce || nonceEl.getAttribute('nonce');
        if (nonce && styleEl.getAttribute('nonce') !== nonce) {
            styleEl.setAttribute('nonce', nonce);
        }
    }

    if (!styleEl.parentNode && document.head) {
        document.head.appendChild(styleEl);
    }

    return styleEl;
}

function updateStyle() {
    if (!document.head) return;

    const rawRoute = sanitizeColor(configRead('routeColor'), '#0f0f0f');
    const preset = THEME_PRESETS[rawRoute.toLowerCase()];
    const routeColor = preset ? preset.route : rawRoute;
    const barColor = preset ? preset.bar : sanitizeColor(configRead('focusContainerColor'), '#0f0f0f');
    const panelColor = preset ? preset.panel : null;

    let css = `
ytlr-guide-response yt-focus-container {
    background-color: ${barColor} !important;
}

#container {
    background-color: ${routeColor} !important;
}
`;

    if (panelColor) {
        css += `
body,
ytlr-watch-default {
    background-color: ${routeColor} !important;
}

ytlr-overlay-panel-renderer {
    background-color: ${panelColor} !important;
}
`;
    }

    const styleEl = getOrCreateThemeStyle();
    if (styleEl.textContent !== css) {
        styleEl.textContent = css;
    }
}

configChangeEmitter.addEventListener('configChange', (e) => {
    if (e.detail.key === 'routeColor' || e.detail.key === 'focusContainerColor') {
        updateStyle();
    }
});

if (document.head) {
    updateStyle();
}

if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', updateStyle, { once: true });
}

export default updateStyle;
