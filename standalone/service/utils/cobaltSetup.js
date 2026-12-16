"use strict";

const {
    writeFileSync,
    readFileSync,
    existsSync,
    statSync,
    mkdirSync,
    readdirSync,
    unlinkSync,
    rmdirSync,
    renameSync
} = require('fs');
const forge = require('node-forge/lib/forge');
require('node-forge/lib/pki');
require('node-forge/lib/asn1');
require('node-forge/lib/sha256');
const { pki, md, asn1 } = forge;
const crypto = require('crypto');
const { join, dirname } = require('path');

const ogPath = '/usr/apps/com.samsung.tv.cobalt/content/app/cobalt/content';
const oldTizenPath = '/usr/apps/com.samsung.tv.cobalt/content/data';
const shareDir = process.env.YTP_SHARE_DIR || '/home/owner/share';
const newPath = join(shareDir, 'ytp-content');
const setupMarkerPath = join(newPath, '.cobalt-setup-ok');
const caCertPath = join(shareDir, 'ytp-ca.crt');
const caKeyPath = join(shareDir, 'ytp-ca.key');

function mkdirpSync(dirPath) {
    if (!dirPath || existsSync(dirPath)) return;
    const parent = dirname(dirPath);
    if (parent && parent !== dirPath && !existsSync(parent)) {
        mkdirpSync(parent);
    }
    try {
        mkdirSync(dirPath);
    } catch (e) {
        if (!e || e.code !== 'EEXIST') throw e;
    }
}

function rmrfSync(targetPath) {
    if (!existsSync(targetPath)) return;
    const stats = statSync(targetPath);
    if (stats.isDirectory()) {
        readdirSync(targetPath).forEach(function (entry) {
            rmrfSync(join(targetPath, entry));
        });
        rmdirSync(targetPath);
    } else {
        unlinkSync(targetPath);
    }
}

function generateRsaKeyPair() {
    // Use native OpenSSL RSA-2048 when available (Node >= 10.12): ~40ms vs 5-20s in pure JS
    if (typeof crypto.generateKeyPairSync === 'function') {
        try {
            const pair = crypto.generateKeyPairSync('rsa', {
                modulusLength: 2048,
                publicKeyEncoding: { type: 'spki', format: 'pem' },
                privateKeyEncoding: { type: 'pkcs1', format: 'pem' }
            });
            return {
                publicKey: pki.publicKeyFromPem(pair.publicKey),
                privateKey: pki.privateKeyFromPem(pair.privateKey)
            };
        } catch (e) {
            // Fall back to node-forge
        }
    }
    return pki.rsa.generateKeyPair(2048);
}

function generateSerialHex() {
    // Leading '01' ensures a strictly positive, even-length ASN.1 INTEGER
    return '01' + crypto.randomBytes(8).toString('hex');
}

function copyRecursiveSync(src, dest) {
    const exists = existsSync(src);
    const stats = exists && statSync(src);
    const isDirectory = exists && stats.isDirectory();

    if (isDirectory) {
        mkdirpSync(dest);
        readdirSync(src).forEach(function (childItemName) {
            copyRecursiveSync(join(src, childItemName), join(dest, childItemName));
        });
    } else {
        writeFileSync(dest, readFileSync(src));
    }
}

function copyCobaltContent() {
    const pathToUse = existsSync(ogPath) ? ogPath : (existsSync(oldTizenPath) ? oldTizenPath : null);
    if (!pathToUse || !existsSync(pathToUse)) return false;
    try {
        const certsDir = join(newPath, 'ssl', 'certs');
        if (existsSync(newPath) && existsSync(setupMarkerPath) && existsSync(certsDir)) {
            return true;
        }
        // Self-heal interrupted or incomplete copy using a staging directory
        mkdirpSync(shareDir);
        const stagePath = newPath + '.tmp';
        if (existsSync(stagePath)) {
            rmrfSync(stagePath);
        }
        copyRecursiveSync(pathToUse, stagePath);
        writeFileSync(
            join(stagePath, '.cobalt-setup-ok'),
            JSON.stringify({ source: pathToUse, createdAt: new Date().toISOString() }),
            'utf8'
        );
        if (existsSync(newPath)) {
            rmrfSync(newPath);
        }
        renameSync(stagePath, newPath);
        return true;
    } catch (err) {
        return false;
    }
}

function createX509Certificate() {
    try {
        mkdirpSync(shareDir);

        if (existsSync(caCertPath) && existsSync(caKeyPath)) {
            try {
                const existingCert = pki.certificateFromPem(readFileSync(caCertPath, 'utf8'));
                pki.privateKeyFromPem(readFileSync(caKeyPath, 'utf8'));
                const minValidUntil = Date.now() + 7 * 24 * 60 * 60 * 1000;
                if (existingCert.validity && existingCert.validity.notAfter && existingCert.validity.notAfter.getTime() > minValidUntil) {
                    return existingCert;
                }
            } catch (e) {
                // Corrupt or unreadable CA files — regenerate cleanly
            }
        }

        const keys = generateRsaKeyPair();
        const caCert = pki.createCertificate();
        const now = Date.now();

        caCert.publicKey = keys.publicKey;
        caCert.serialNumber = generateSerialHex();
        // -24h notBefore buffer prevents TLS rejection on TVs before NTP sync
        caCert.validity.notBefore = new Date(now - 24 * 60 * 60 * 1000);
        caCert.validity.notAfter = new Date(now + 10 * 365 * 24 * 60 * 60 * 1000);

        const attrs = [
            { name: 'commonName', value: 'YouTubePremium Proxy CA' }
        ];
        caCert.setSubject(attrs);
        caCert.setIssuer(attrs);

        caCert.setExtensions([
            { name: 'basicConstraints', cA: true, critical: true },
            { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
            { name: 'subjectKeyIdentifier' }
        ]);

        caCert.sign(keys.privateKey, md.sha256.create());

        const caPemCert = pki.certificateToPem(caCert);
        const caPemPrivateKey = pki.privateKeyToPem(keys.privateKey);

        const tmpCert = caCertPath + '.tmp';
        const tmpKey = caKeyPath + '.tmp';
        writeFileSync(tmpCert, caPemCert, 'utf8');
        writeFileSync(tmpKey, caPemPrivateKey, { encoding: 'utf8', mode: 0o600 });
        renameSync(tmpCert, caCertPath);
        renameSync(tmpKey, caKeyPath);
        return caCert;
    } catch (err) {
        return false;
    }
}

function copyCertToCertFolder(ca, maxSlots = 5) {
    try {
        const certsDir = join(newPath, 'ssl', 'certs');
        mkdirpSync(certsDir);

        const pem = pki.certificateToPem(ca);
        const commonName = ca.subject.attributes.find(attribute => attribute.name === 'commonName').value;
        const encodedName = (value, outerSequence) => {
            const oid = asn1.create(
                asn1.Class.UNIVERSAL,
                asn1.Type.OID,
                false,
                asn1.oidToDer('2.5.4.3').getBytes()
            );
            const text = asn1.create(
                asn1.Class.UNIVERSAL,
                asn1.Type.UTF8,
                false,
                value
            );
            const attribute = asn1.create(
                asn1.Class.UNIVERSAL,
                asn1.Type.SEQUENCE,
                true,
                [oid, text]
            );
            const set = asn1.create(
                asn1.Class.UNIVERSAL,
                asn1.Type.SET,
                true,
                [attribute]
            );
            const name = outerSequence
                ? asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [set])
                : set;
            return new Buffer(asn1.toDer(name).getBytes(), 'binary');
        };
        const der = encodedName(commonName, true);
        const canonicalSubject = encodedName(
            commonName.replace(/\s+/g, ' ').trim().toLowerCase(),
            false
        );
        const hashName = (algorithm, value) => {
            const hex = crypto.createHash(algorithm)
                .update(value)
                .digest()
                .readUInt32LE(0)
                .toString(16);
            return ('00000000' + hex).slice(-8);
        };

        const hashes = [
            hashName('sha1', canonicalSubject),
            hashName('md5', der)
        ];

        let allHashesInstalled = true;

        for (const h of hashes) {
            let hashInstalled = false;

            for (let i = 0; i < maxSlots; i++) {
                const file = join(certsDir, `${h}.${i}`);
                try {
                    if (readFileSync(file, 'utf8') === pem) {
                        hashInstalled = true;
                        break;
                    }
                } catch (e) {
                    writeFileSync(file, pem);
                    hashInstalled = true;
                    break;
                }
            }

            // If all slots were occupied by stale rotated copies of our own CA, overwrite slot 0
            if (!hashInstalled) {
                writeFileSync(join(certsDir, `${h}.0`), pem);
                hashInstalled = true;
            }

            if (!hashInstalled) allHashesInstalled = false;
        }

        return allHashesInstalled;
    } catch (err) {
        return false;
    }
}

function checkAndSetupCobaltContent() {
    if (process.env.YTP_LOCAL_TEST === '1') {
        return Boolean(createX509Certificate());
    }

    if (!copyCobaltContent()) {
        return false;
    }

    const caCert = createX509Certificate();
    if (!caCert) {
        return false;
    }

    return copyCertToCertFolder(caCert);
}

checkAndSetupCobaltContent.generateRsaKeyPair = generateRsaKeyPair;
checkAndSetupCobaltContent.generateSerialHex = generateSerialHex;
checkAndSetupCobaltContent.mkdirpSync = mkdirpSync;

module.exports = checkAndSetupCobaltContent;
