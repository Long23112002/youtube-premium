// Custom UI for video player

import { extractAssignedFunctions } from "../utils/ASTParser.js";
import { configRead } from "../config.js";
import { ButtonRenderer } from "./ytUI.js";
import { t } from 'i18next';

const MAX_ATTEMPTS = 60;
let attempts = 0;

function extractMethodName(entry) {
    if (!entry || typeof entry.left !== 'string') return null;
    const parts = entry.left.split('.');
    return parts.length > 1 ? parts[1] : null;
}

function applyPatches() {
    if (!configRead('enablePatchingVideoPlayer')) return;
    if (attempts >= MAX_ATTEMPTS) return;
    attempts++;

    if (!window._yttv || !document.querySelector('video')) {
        setTimeout(applyPatches, 250);
        return;
    }

    const methods = Object.keys(window._yttv).filter(key => {
        return typeof window._yttv[key] === 'function' && window._yttv[key].toString().includes('TRANSPORT_CONTROLS_BUTTON_TYPE_FEATURED_ACTION');
    });

    if (methods.length === 0) {
        setTimeout(applyPatches, 250);
        return;
    }

    const origMethod = window._yttv[methods[0]];

    function YtlrPlayerActionsContainer() {
        const args = Array.prototype.slice.call(arguments);
        const isClass = /^class\s/.test(origMethod.toString());

        function constructAsNew(ctor, argsList) {
            if (typeof Reflect !== 'undefined' && typeof Reflect.construct === 'function') {
                return Reflect.construct(ctor, argsList, YtlrPlayerActionsContainer);
            }
            return new origMethod(...argsList);
        }

        if (!(this instanceof YtlrPlayerActionsContainer)) {
            if (isClass) return constructAsNew(origMethod, args);
            return origMethod.apply(this, args);
        }

        let inst;
        if (isClass) {
            inst = constructAsNew(origMethod, args);
        } else {
            origMethod.apply(this, args);
            inst = this;
        }

        const functions = extractAssignedFunctions(origMethod.toString());
        if (!Array.isArray(functions) || functions.length === 0) return inst;

        const useNativePip = Boolean(configRead('enableSwapMPWithPIP') && window.h5vcc && window.h5vcc.tizentube);
        const pipCommand = {
            "type": "TRANSPORT_CONTROLS_BUTTON_TYPE_PIP",
            "button": {
                "buttonRenderer": ButtonRenderer(
                    false,
                    useNativePip ? t('player.pictureInPicture') : t('player.miniPlayer'),
                    'CLEAR_COOKIES',
                    {
                        customAction: {
                            action: useNativePip ? 'ENTER_PIP' : 'ENTER_MP',
                        }
                    }
                )
            }
        };

        const settingActionGroup = extractMethodName(functions.find(func =>
            func && typeof func.rhs === 'string' && func.rhs.includes('TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS')
        ));

        if (!settingActionGroup) return inst;

        const origSettingActionGroup = inst[settingActionGroup];
        if (typeof origSettingActionGroup === 'function' && configRead('enableMPButton')) {
            inst[settingActionGroup] = function () {
                const res = origSettingActionGroup.apply(this, arguments);
                if (!Array.isArray(res)) return res;
                const idx = res.findIndex(item => item && item.type === 'TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS');
                if (!res.find(item => item && item.type === 'TRANSPORT_CONTROLS_BUTTON_TYPE_PIP')) {
                    res.splice(idx >= 0 ? idx : res.length, 0, pipCommand);
                }
                return res;
            };
        }

        const previousButtonName = extractMethodName(functions.find(func => {
            if (func && typeof func.rhs === 'string' && func.rhs.includes('skipNextButton')) {
                const skipNextButtonIndex = func.rhs.indexOf('skipNextButton');
                const skipPreviousButtonIndex = func.rhs.indexOf('skipPreviousButton');
                return skipPreviousButtonIndex > skipNextButtonIndex;
            }
            return false;
        }));

        const nextButtonName = extractMethodName(functions.find(func => {
            if (func && typeof func.rhs === 'string' && func.rhs.includes('skipPreviousButton')) {
                const skipNextButtonIndex = func.rhs.indexOf('skipNextButton');
                const skipPreviousButtonIndex = func.rhs.indexOf('skipPreviousButton');
                return skipNextButtonIndex > skipPreviousButtonIndex;
            }
            return false;
        }));

        const engagementActionButton = extractMethodName(functions.find(func =>
            func && typeof func.rhs === 'string' && func.rhs.includes('props.data.engagementActions')
        ));

        if (engagementActionButton && typeof inst[engagementActionButton] === 'function') {
            if (configRead('enableSpeedControlsButton')) {
                const origEngagementActionButton = inst[engagementActionButton];
                inst[engagementActionButton] = function () {
                    const res = origEngagementActionButton.apply(this, arguments);
                    if (!Array.isArray(res)) return res;
                    if (!res.find(item => item && item.type === 'TRANSPORT_CONTROLS_BUTTON_TYPE_SPEED')) {
                        res.push({
                            type: 'TRANSPORT_CONTROLS_BUTTON_TYPE_SPEED',
                            button: {
                                buttonRenderer: ButtonRenderer(
                                    false,
                                    t('player.playbackSpeed.button'),
                                    'SPEEDOMETER',
                                    {
                                        customAction: {
                                            action: 'TT_SPEED_SETTINGS_SHOW',
                                        }
                                    }
                                )
                            }
                        });
                    }
                    return res;
                };
            }

            if (!configRead('enableSuperThanksButton')) {
                const origEngagementActionButton = inst[engagementActionButton];
                inst[engagementActionButton] = function () {
                    const res = origEngagementActionButton.apply(this, arguments);
                    if (!Array.isArray(res)) return res;
                    return res.filter(item =>
                        item &&
                        item.type !== 'TRANSPORT_CONTROLS_BUTTON_TYPE_SUPER_THANKS' &&
                        item.type !== 'TRANSPORT_CONTROLS_BUTTON_TYPE_SHOPPING'
                    );
                };
            }

            if (!configRead('enableAIAskButton')) {
                const origEngagementActionButton = inst[engagementActionButton];
                inst[engagementActionButton] = function () {
                    const res = origEngagementActionButton.apply(this, arguments);
                    if (!Array.isArray(res)) return res;
                    return res.filter(item => item && item.type !== 'TRANSPORT_CONTROLS_BUTTON_TYPE_YOUCHAT_BUTTON');
                };
            }
        }

        if (configRead('enablePreviousNextButtons')) {
            if (!previousButtonName || !nextButtonName) return inst;
            inst[previousButtonName] = function () {
                return ButtonRenderer(
                    false,
                    t('player.previous'),
                    'SKIP_PREVIOUS',
                    {
                        signalAction: {
                            signal: 'PLAYER_PLAY_PREVIOUS'
                        }
                    }
                );
            };

            inst[nextButtonName] = function () {
                return ButtonRenderer(
                    false,
                    t('player.next'),
                    'SKIP_NEXT',
                    {
                        signalAction: {
                            signal: 'PLAYER_PLAY_NEXT'
                        }
                    }
                );
            };
        }

        return inst;
    }

    YtlrPlayerActionsContainer.prototype = origMethod.prototype;
    window._yttv[methods[0]] = YtlrPlayerActionsContainer;
}

if (document.readyState === 'complete' || document.readyState === 'interactive') {
    applyPatches();
} else {
    window.addEventListener('DOMContentLoaded', applyPatches);
}
