// Enable features that aren't enabled by default due to YT seeing the TV as a low-end device
import { configRead, configChangeEmitter } from '../config.js';

let retries = 0;

configChangeEmitter.addEventListener('configChange', (event) => {
    if (event.detail?.key === 'enablePreviews') {
        enableFeatures();
    }
});

function enableFeatures() {
    if (!window._yttv) {
        if (retries++ < 60) setTimeout(enableFeatures, 250);
        return;
    }
    const yttvValues = Object.values(window._yttv);

    // Enable preview mode
    yttvValues.find(a => a instanceof Map && a.has("ENABLE_PREVIEWS_WITH_SOUND"))?.set("ENABLE_PREVIEWS_WITH_SOUND", configRead('enablePreviews'));
}

if (document.readyState === 'complete') {
    enableFeatures();
} else window.addEventListener('load', enableFeatures);
