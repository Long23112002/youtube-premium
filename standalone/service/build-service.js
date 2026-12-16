const ncc = require('@vercel/ncc');
const crypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const { XMLParser, XMLBuilder } = require('fast-xml-parser');

function patchNodeFetch(code) {
    let urlPatchCount = 0;
    const parseUrlPatchRe = /if\s*\(\/\^\[a-zA-Z\]\[a-zA-Z\\d\+\\-\.\]\*:\/i?\.exec\(([a-zA-Z0-9_$]+)\)\)\s*(?:\{\s*\1\s*=\s*new\s+[a-zA-Z0-9_$]+\(\1\)\.toString\(\);?\s*\}|\1\s*=\s*new\s+[a-zA-Z0-9_$]+\(\1\)\.toString\(\);?)/g;
    let patched = code.replace(parseUrlPatchRe, () => {
        urlPatchCount += 1;
        return '';
    });

    if (urlPatchCount === 0) {
        throw new Error('[build-service] Failed to apply node-fetch parseURL patch on minified bundle');
    }

    let maxHeaderPatchCount = 0;
    const maxHeaderPatchRe = /(Object\.assign\(\{\},\s*[a-zA-Z0-9_$]+,\s*\{\s*method:\s*[a-zA-Z0-9_$]+\.method,)(?=\s*headers:\s*exportNodeCompatibleHeaders\()/;
    patched = patched.replace(maxHeaderPatchRe, (match) => {
        maxHeaderPatchCount += 1;
        return `${match}maxHeaderSize:5*1024*1024,`;
    });

    if (maxHeaderPatchCount === 0) {
        throw new Error('[build-service] Failed to apply node-fetch maxHeaderSize patch on minified bundle');
    }

    console.log(`[build-service] Applied node-fetch patches (parseURL=${urlPatchCount}, maxHeaderSize=${maxHeaderPatchCount})`);
    return patched;
}

async function build() {
    const userScriptSrc = path.join(__dirname, '../../dist/userScript.js');
    const rootPkgPath = path.join(__dirname, '../../package.json');
    const bundledModuleDest = path.join(__dirname, 'transpiled/utils/bundledUserScript.js');

    let appVersion = '1.0.0';
    try {
        if (fs.existsSync(rootPkgPath)) {
            appVersion = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')).version || '1.0.0';
        }
    } catch (e) {
        // Fallback to 1.0.0
    }

    if (fs.existsSync(userScriptSrc)) {
        const scriptContent = fs.readFileSync(userScriptSrc, 'utf8');
        const scriptHash = crypto.createHash('sha256').update(scriptContent, 'utf8').digest('hex');
        const gzipped = zlib.gzipSync(Buffer.from(scriptContent, 'utf8'), { level: 9 });
        const bundledPayload = {
            gzipBase64: gzipped.toString('base64'),
            sha256: scriptHash,
            version: appVersion,
            builtAt: new Date().toISOString()
        };
        fs.writeFileSync(
            bundledModuleDest,
            `module.exports = ${JSON.stringify(bundledPayload)};\n`,
            'utf8'
        );
        console.log(`[build-service] Bundled local userScript.js (${(scriptContent.length / 1024).toFixed(1)} KB raw -> ${(gzipped.length / 1024).toFixed(1)} KB gz, sha256=${scriptHash.slice(0, 12)})`);
    } else {
        console.warn('[build-service] Warning: ../../dist/userScript.js not found. Build mods/ first!');
    }

    const { code } = await ncc(path.join(__dirname, 'transpiled/index.js'), {
        minify: true
    });

    const fixedCode = patchNodeFetch(code);

    const outDir = path.join(__dirname, 'dist');
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir);

    const outFile = path.join(outDir, 'index.js');
    fs.writeFileSync(outFile, fixedCode);
    console.log(`[build-service] Built minified service bundle: ${(Buffer.byteLength(fixedCode, 'utf8') / 1024).toFixed(1)} KB`);

    fs.rmSync(path.join(__dirname, 'transpiled'), { recursive: true, force: true });
}

if (process.argv[2] === 'remove-cobalt-flags') {
    let configXml = fs.readFileSync(path.join(__dirname, '../config.xml'), 'utf8');
    fs.writeFileSync(path.join(__dirname, '../config.xml.bak'), configXml);
    configXml = configXml.replace(/^(\s*)\r?\n/gm, '$1<_blank_line_/>\n');

    const parser = new XMLParser({
        ignoreAttributes: false,
        attributeNamePrefix: '',
        parseAttributeValue: false,
        preserveOrder: true
    });
    const configObj = parser.parse(configXml);

    const widgetNode = configObj.find(node => node.widget);

    if (widgetNode && widgetNode.widget) {
        widgetNode.widget = widgetNode.widget.filter(child => {
            if (child['tizen:metadata']) {
                const attributes = child[':@'];
                if (attributes) {
                    const key = attributes.key;
                    if (
                        key === 'http://samsung.com/tv/metadata/pkgid' ||
                        key === 'http://samsung.com/tv/metadata/nativeID' ||
                        key === 'http://samsung.com/tv/metadata/native.userdata'
                    ) {
                        return false; // Remove these nodes
                    }
                }
            }
            return true;
        });

        const serviceNode = widgetNode.widget.find(child => child['tizen:service']);
        if (serviceNode && serviceNode[':@']) {
            delete serviceNode[':@']['auto-restart'];
            delete serviceNode[':@']['on-boot'];
        }
    }

    const builder = new XMLBuilder({
        ignoreAttributes: false,
        attributeNamePrefix: '',
        format: true,
        indentBy: '    ',
        suppressEmptyNode: false,
        preserveOrder: true
    });

    let updatedConfigXml = builder.build(configObj);
    updatedConfigXml = updatedConfigXml.replace(/^\s*<_blank_line_>([\s\S]*?)<\/_blank_line_>\r?\n/gm, '\n');
    updatedConfigXml = updatedConfigXml.replace(/^\s*<_blank_line_.*\/>\r?\n/gm, '\n');

    fs.writeFileSync(path.join(__dirname, '../config.xml'), updatedConfigXml);
} else if (process.argv[2] === 'set-cobalt-proxy') {
    const configXml = fs.readFileSync(path.join(__dirname, '../config.xml'), 'utf8');
    fs.writeFileSync(path.join(__dirname, '../config.xml.bak'), configXml);
    fs.writeFileSync(path.join(__dirname, '../config.xml'), configXml.replace('http://127.0.0.2:8101', 'http://tizentube:8101'));
} else {
    build().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
