const dial = require("@patrickkfkan/peer-dial");
const express = require('express');
const cors = require('cors');
const uuid = require('uuid');
const app = express();

const corsOptions = {
    origin: '*',
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
    credentials: true,
    optionsSuccessStatus: 204
};

app.use(cors(corsOptions));

const PORT = global.isTizenTube ? 8095 : 8085;
const APP_SUFFIX = 'YouTubePremium';

function getCapabilitySafe(key, fallback) {
    try {
        if (typeof tizen !== 'undefined' && tizen.systeminfo && typeof tizen.systeminfo.getCapability === 'function') {
            return tizen.systeminfo.getCapability(key) || fallback;
        }
    } catch (e) {
        // ignore
    }
    return fallback;
}

const apps = {
    "YouTube": {
        name: "YouTube",
        state: "stopped",
        allowStop: true,
        pid: null,
        additionalData: {},
        launch(launchData) {
            if (typeof tizen === 'undefined' || !tizen.application) return;
            const tbPackageId = tizen.application.getAppInfo().packageId;
            tizen.application.launchAppControl(
                new tizen.ApplicationControl(
                    "http://tizen.org/appcontrol/operation/view",
                    null,
                    null,
                    null,
                    [
                        new tizen.ApplicationControlData("module", [JSON.stringify(
                            {
                                moduleName: 'YouTubePremium',
                                moduleType: 'standalone',
                                args: launchData || ''
                            }
                        )])
                    ]
                ), `${tbPackageId}.${APP_SUFFIX}`);
        }
    }
};

const modelName = getCapabilitySafe('http://tizen.org/system/model_name', 'Samsung TV');
const tizenId = getCapabilitySafe('http://tizen.org/system/tizenid', 'youtubepremium-tv');

const dialServer = new dial.Server({
    expressApp: app,
    port: PORT,
    prefix: "/dial",
    manufacturer: 'YouTubePremium',
    modelName: 'YouTubePremium',
    friendlyName: `YouTube Premium (${modelName})`,
    uuid: uuid.v5(tizenId, '4bcbc514-bdd6-4163-8215-316526fd1d9b'),
    delegate: {
        getApp(appName) {
            return apps[appName];
        },
        launchApp(appName, launchData, callback) {
            console.log(`Got request to launch ${appName} with launch data: ${launchData}`);
            const targetApp = apps[appName];
            if (!targetApp) {
                callback("");
                return;
            }
            const rawData = String(launchData || '');
            const parsedData = rawData ? rawData.split('&').reduce((acc, cur) => {
                const parts = cur.split('=');
                const key = parts[0];
                const value = parts[1];

                if (typeof value !== 'undefined') {
                    acc[key] = value;
                } else {
                    acc[key] = '';
                }

                return acc;
            }, {}) : {};

            if (parsedData.yumi) {
                targetApp.additionalData = parsedData;
                targetApp.state = "running";
                callback("");
                return;
            }
            targetApp.pid = "run";
            targetApp.state = "starting";
            targetApp.launch(rawData);
            targetApp.state = "running";
            callback(targetApp.pid);
        },
        stopApp(appName, pid, callback) {
            console.log(`Got request to stop ${appName} with pid: ${pid}`);
            const targetApp = apps[appName];
            if (targetApp && targetApp.pid === pid) {
                targetApp.pid = null;
                targetApp.state = "stopped";
                callback(true);
            } else {
                callback(false);
            }
        }
    }
});

setInterval(() => {
    if (typeof tizen === 'undefined' || !tizen.application) return;
    try {
        tizen.application.getAppsContext((appsContext) => {
            const tbPackageId = tizen.application.getAppInfo().packageId;
            const running = appsContext.find(a => a.appId === `${tbPackageId}.${APP_SUFFIX}`);
            if (!running) {
                apps["YouTube"].state = "stopped";
                apps["YouTube"].pid = null;
                apps["YouTube"].additionalData = {};
            }
        }, () => {});
    } catch (e) {
        // ignore
    }
}, 5000);

app.listen(PORT, () => {
    dialServer.start();
});
