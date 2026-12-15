"use strict";

const fs = require('fs');
const path = require('path');

let cachedScript = null;

function getLocalUserScript() {
    if (cachedScript !== null) return cachedScript;

    // 1. Prefer bundled script generated during build (works inside ncc bundle on TV)
    try {
        const bundled = require('./bundledUserScript.js');
        if (typeof bundled === 'string' && bundled.length > 0) {
            cachedScript = bundled;
            return cachedScript;
        }
    } catch (e) {
        // Fallback to reading dist/userScript.js directly (local dev mode)
    }

    const candidates = [
        path.join(__dirname, '../../../dist/userScript.js'),
        path.join(__dirname, '../../../../dist/userScript.js')
    ];

    for (let i = 0; i < candidates.length; i++) {
        try {
            if (fs.existsSync(candidates[i])) {
                cachedScript = fs.readFileSync(candidates[i], 'utf8');
                return cachedScript;
            }
        } catch (e) {
            // Try next candidate
        }
    }

    return 'console.warn("[YouTubePremium] Local userScript.js not built yet.");';
}

module.exports = { getLocalUserScript };
