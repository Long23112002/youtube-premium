import { configWrite, configRead } from './config.js';
import { enablePip, stopPip } from './features/pictureInPicture.js';
import modernUI, { optionShow } from './ui/settings.js';
import { speedSettings } from './ui/speedUI.js';
import { showToast, buttonItem, showModal, QrCodeRenderer, overlayPanelItemListRenderer, overlayMessageRenderer } from './ui/ytUI.js';
import { t } from 'i18next';
import { requestNextAndNavigateChannel, getFeedbackPanelTokens, sendFeedbackToken } from './utils/innerTubeCalls.js';
import qrcode from 'qrcode-npm';
import showGuideSettings from './ui/sidebarModification.js';

export default function resolveCommand(cmd, _) {
    // resolveCommand function is pretty OP, it can do from opening modals, changing client settings and way more.
    // Because the client might change, we should find it first.

    for (const key in window._yttv) {
        if (window._yttv[key] && window._yttv[key].instance && window._yttv[key].instance.resolveCommand) {
            return window._yttv[key].instance.resolveCommand(cmd, _);
        }
    }
}

export function findFunction(funcName) {
    for (const key in window._yttv) {
        if (window._yttv[key] && window._yttv[key][funcName] && typeof window._yttv[key][funcName] === 'function') {
            return window._yttv[key][funcName];
        }
    }
}

// Patch resolveCommand to be able to change TizenTube settings

export function patchResolveCommand() {
    for (const key in window._yttv) {
        if (window._yttv[key] && window._yttv[key].instance && window._yttv[key].instance.resolveCommand) {
            if (window._yttv[key].instance.resolveCommand._ytpPatched) continue;

            const ogResolve = window._yttv[key].instance.resolveCommand;
            const patchedResolve = function (cmd, _) {
                if (cmd.setClientSettingEndpoint && Array.isArray(cmd.setClientSettingEndpoint.settingDatas)) {
                    // Command to change client settings. Use YouTube Premium configuration to change settings.
                    for (const setting of cmd.setClientSettingEndpoint.settingDatas) {
                        const itemKey = setting?.clientSettingEnum?.item;
                        if (!itemKey) continue;
                        if (!itemKey.includes('_')) {
                            const valName = Object.keys(setting).find(k => k.includes('Value'));
                            if (!valName) continue;
                            const value = valName === 'intValue' ? Number(setting[valName]) : setting[valName];
                            if (valName === 'arrayValue') {
                                const currentArr = configRead(itemKey);
                                const arr = Array.isArray(currentArr) ? currentArr.slice() : [];
                                const idx = arr.indexOf(value);
                                if (idx !== -1) {
                                    arr.splice(idx, 1);
                                } else {
                                    arr.push(value);
                                }
                                configWrite(itemKey, arr);
                            } else {
                                configWrite(itemKey, value);
                            }
                        } else if (itemKey === 'I18N_LANGUAGE') {
                            const lang = setting.stringValue;
                            const date = new Date();
                            date.setFullYear(date.getFullYear() + 10);
                            document.cookie = `PREF=hl=${lang}; path=/; expires=${date.toUTCString()};`;
                            resolveCommand({
                                signalAction: {
                                    signal: 'RELOAD_PAGE'
                                }
                            });
                            return true;
                        }
                    }
                } else if (cmd.customAction) {
                    customAction(cmd.customAction.action, cmd.customAction.parameters);
                    return true;
                } else if (cmd?.signalAction?.customAction) {
                    customAction(cmd.signalAction.customAction.action, cmd.signalAction.customAction.parameters);
                    return true;
                } else if (cmd?.showEngagementPanelEndpoint?.customAction) {
                    customAction(cmd.showEngagementPanelEndpoint.customAction.action, cmd.showEngagementPanelEndpoint.customAction.parameters);
                    return true;
                } else if (cmd?.playlistEditEndpoint?.customAction) {
                    customAction(cmd.playlistEditEndpoint.customAction.action, cmd.playlistEditEndpoint.customAction.parameters);
                    return true;
                } else if (cmd?.openPopupAction?.uniqueId === 'playback-settings') {
                    // Patch the playback settings popup to use YouTube Premium speed settings
                    const items = cmd.openPopupAction?.popup?.overlaySectionRenderer?.overlay?.overlayTwoPanelRenderer?.actionPanel?.overlayPanelRenderer?.content?.overlayPanelItemListRenderer?.items;
                    if (Array.isArray(items)) {
                        for (const item of items) {
                            const iconType = item?.compactLinkRenderer?.icon?.iconType;
                            if (iconType === 'SLOW_MOTION_VIDEO' || iconType === 'SPEEDOMETER') {
                                item.compactLinkRenderer.subtitle && (item.compactLinkRenderer.subtitle.simpleText = t('player.withYouTubePremium'));
                                item.compactLinkRenderer.serviceEndpoint = {
                                    clickTrackingParams: "null",
                                    signalAction: {
                                        customAction: {
                                            action: 'TT_SPEED_SETTINGS_SHOW',
                                            parameters: []
                                        }
                                    }
                                };
                            }
                        }

                        const hasCustomAction = (actionName) => items.some((it) => {
                            const ep = it?.compactLinkRenderer?.serviceEndpoint;
                            if (ep?.customAction?.action === actionName) return true;
                            const cmds = ep?.commandExecutorCommand?.commands;
                            return Array.isArray(cmds) && cmds.some(c => c?.customAction?.action === actionName);
                        });

                        if (!hasCustomAction('ENTER_MP')) {
                            items.splice(2, 0,
                                buttonItem(
                                    { title: t('player.miniPlayer') },
                                    { icon: 'CLEAR_COOKIES' }, [
                                    {
                                        customAction: {
                                            action: 'ENTER_MP'
                                        }
                                    }
                                ])
                            );
                        }

                        if (!hasCustomAction('SHARE')) {
                            items.splice(3, 0,
                                buttonItem(
                                    { title: t('player.share.button') },
                                    { icon: 'OPEN_IN_NEW' }, [
                                    {
                                        customAction: {
                                            action: 'SHARE'
                                        }
                                    }
                                ])
                            );
                        }

                        if (!hasCustomAction('SCREEN_OFF')) {
                            items.splice(3, 0,
                                buttonItem(
                                    { title: t('player.screenOff') },
                                    { icon: 'EYE_OFF' }, [
                                    {
                                        customAction: {
                                            action: 'SCREEN_OFF'
                                        }
                                    }
                                ])
                            );
                        }

                        if (!hasCustomAction('ENTER_PIP') &&
                            window.h5vcc && window.h5vcc.tizentube && window.h5vcc.tizentube.HasSystemFeature &&
                            window.h5vcc.tizentube.HasSystemFeature('android.software.picture_in_picture')) {
                            items.splice(3, 0,
                                buttonItem(
                                    { title: t('player.pictureInPicture') },
                                    { icon: 'TV' }, [
                                    {
                                        customAction: {
                                            action: 'ENTER_PIP'
                                        }
                                    },
                                    {
                                        signalAction: {
                                            signal: 'POPUP_BACK'
                                        }
                                    }
                                ])
                            );
                        }
                    }
                } else if (cmd?.watchEndpoint?.videoId) {
                    stopPip();
                    const ytlrPlayerContainer = document.querySelector('ytlr-player-container');
                    if (ytlrPlayerContainer) {
                        ytlrPlayerContainer.style.removeProperty('z-index');
                    }
                }

                if (cmd.commandExecutorCommand && cmd.commandExecutorCommand.commands) {
                    for (const command of cmd.commandExecutorCommand.commands) {
                        if (command.customAction) {
                            customAction(command.customAction.action, command.customAction.parameters);
                        } else if (command.signalAction?.customAction) {
                            customAction(command.signalAction.customAction.action, command.signalAction.customAction.parameters);
                        } else if (command.showEngagementPanelEndpoint?.customAction) {
                            customAction(command.showEngagementPanelEndpoint.customAction.action, command.showEngagementPanelEndpoint.customAction.parameters);
                        } else if (command.playlistEditEndpoint?.customAction) {
                            customAction(command.playlistEditEndpoint.customAction.action, command.playlistEditEndpoint.customAction.parameters);
                        } else {
                            window._yttv[key].instance.resolveCommand(command, _);
                        }
                    }
                    return true;
                }

                if (cmd?.requestAccountSelectorCommand
                    && cmd.requestAccountSelectorCommand?.identityActionContext?.eventTrigger === 'ACCOUNT_EVENT_TRIGGER_ON_EXIT') {
                    if (!configRead('enableWhosWatchingMenuOnAppExit')) {
                        ogResolve.call(this, {
                            signalAction: {
                                signal: 'EXIT_APP'
                            }
                        });
                        return false;
                    }
                }

                return ogResolve.call(this, cmd, _);
            };
            patchedResolve._ytpPatched = true;
            window._yttv[key].instance.resolveCommand = patchedResolve;
        }
    }
}

function customAction(action, parameters) {
    switch (action) {
        case 'SETTINGS_UPDATE':
            modernUI(true, parameters);
            break;
        case 'OPTIONS_SHOW':
            optionShow(parameters, parameters.update);
            break;
        case 'SKIP': {
            const kE = document.createEvent('Event');
            kE.initEvent('keydown', true, true);
            kE.keyCode = 27;
            kE.which = 27;
            document.dispatchEvent(kE);

            const video = document.querySelector('video');
            if (video && parameters && typeof parameters.time === 'number') {
                video.currentTime = parameters.time;
            }
            break;
        }
        case 'TT_SETTINGS_SHOW':
            modernUI();
            break;
        case 'TT_SPEED_SETTINGS_SHOW':
            speedSettings();
            break;
        case 'SET_PLAYER_SPEED': {
            const speed = Number(parameters);
            const video = document.querySelector('video');
            if (video && !isNaN(speed) && speed > 0) {
                video.playbackRate = speed;
            }
            break;
        }
        case 'ENTER_MP':
            enablePip();
            break;
        case 'ENTER_PIP':
            window.h5vcc?.tizentube?.EnterPIP?.();
            break;
        case 'SHOW_TOAST':
            showToast('YouTube Premium', parameters);
            break;
        case 'ADD_TO_QUEUE':
            if (window.queuedVideos && Array.isArray(window.queuedVideos.videos)) {
                window.queuedVideos.videos.push(parameters);
                showToast('YouTube Premium', t('toasts.videoAddedToQueue'));
            }
            break;
        case 'CLEAR_QUEUE':
            if (window.queuedVideos) {
                window.queuedVideos.videos = [];
                window.queuedVideos.lastVideoId = null;
                showToast('YouTube Premium', t('toasts.videoQueueCleared'));
            }
            break;
        case 'GO_TO_CHANNEL':
            requestNextAndNavigateChannel(parameters);
            break;
        case 'NOT_INTERESTED':
            markFeedback(parameters, 0, true);
            break;
        case 'DONT_RECOMMEND_CHANNEL':
            markFeedback(parameters, 1, false);
            break;
        case 'FEEDBACK_REASON':
            sendFeedbackToken(parameters.token)
                .then(() => {
                    resolveCommand({
                        signalAction: {
                            signal: 'POPUP_BACK'
                        }
                    });
                    showToast('YouTube Premium', t('toasts.feedbackSent'));
                })
                .catch(err => console.error('YouTube Premium: failed to send feedback:', err));
            break;
        case 'SHARE': {
            const videoPlayer = document.querySelector('.html5-video-player');
            const videoData = videoPlayer?.getVideoData?.();
            const videoId = videoData?.video_id;
            if (!videoId) break;
            const shareUrl = `https://www.youtube.com/watch?v=${videoId}`;

            const qr = qrcode.qrcode(6, 'H');
            qr.addData(shareUrl);
            qr.make();

            const qrDataImgTag = qr.createImgTag(8, 8);
            const match = qrDataImgTag.match(/src="([^"]+)"/);
            if (!match) break;
            const qrDataUrl = match[1];

            showModal({
                title: t('player.share.title'),
            }, overlayPanelItemListRenderer([
                overlayMessageRenderer(t('player.share.qrCodeScanMessage')),
                QrCodeRenderer(qrDataUrl)
            ]), 'tt-share-modal');
            break;
        }
        case 'SHOW_GUIDE_BUTTONS':
            showGuideSettings('SHOW_GUIDE_BUTTONS', parameters);
            break;
        case 'RELOAD_GUIDE_OPTIONS':
            showGuideSettings(parameters.settingType, true);
            break;
        case 'MOVE_GUIDE_BUTTON':
            showGuideSettings('MOVE_GUIDE_BUTTON', parameters);
            break;
        case 'SHOW_GUIDE_SETTINGS':
            showGuideSettings(parameters);
            break;
        case 'ADD_OR_REMOVE_CHANNEL_TO_SIDEBAR':
            const sortedSidebarContents = configRead('sidebarContentsOrder');

            if (sortedSidebarContents.find(item => item.browseId === parameters.browseId)) {
                sortedSidebarContents.splice(sortedSidebarContents.findIndex(item => item.browseId === parameters.browseId), 1);
            } else {
                sortedSidebarContents.push({
                    browseId: parameters.browseId,
                    title: parameters.title,
                });
            }
            configWrite('sidebarContentsOrder', sortedSidebarContents);
            showToast(t('toasts.sidebarContentsUpdated.title'), t('toasts.sidebarContentsUpdated.subtitle'));
            break;
        case 'SCREEN_OFF': {
            let overlay = document.getElementById('ytp-screen-off');
            if (!overlay && document.body) {
                overlay = document.createElement('div');
                overlay.id = 'ytp-screen-off';
                overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;inset:0;background:#000;z-index:2147483647;';
                document.body.appendChild(overlay);
            }
            window.isScreenOff = true;
            window.screenTurnedOffAt = Date.now();
            break;
        }
    }
}

// YouTube moved the "Not interested" / "Don't recommend channel" feedback tokens
// out of the long press menu into an engagement panel (see getFeedbackPanel in
// adblock.js). Fetch the panel first, then send the feedback with the token it
// returns (token 0 = "Not interested", token 1 = "Don't recommend channel").
// If YouTube asks for a dismissal reason, present the reasons in a modal and send
// the selected one (see FEEDBACK_REASON).
async function markFeedback(parameters, tokenIndex, showReasons) {
    try {
        const tokens = await getFeedbackPanelTokens(parameters.panelId, parameters.params);
        const token = tokens[tokenIndex];
        if (!token) return;

        const response = await sendFeedbackToken(token);
        if (!showReasons) return;

        const dismissal = response?.feedbackResponses?.[0]?.followUpDialog?.dismissalFollowUpRenderer;
        const reasons = dismissal?.reasons;
        if (!Array.isArray(reasons) || !reasons.length) return;

        const buttons = reasons.map((reason) => buttonItem(
            { title: extractText(reason.title) },
            null,
            [
                {
                    signalAction: {
                        signal: 'POPUP_BACK'
                    }
                },
                {
                    customAction: {
                        action: 'FEEDBACK_REASON',
                        parameters: { token: reason.token }
                    }
                }
            ]
        ));
        showModal(extractText(dismissal.dismissalReasonsPrompt), overlayPanelItemListRenderer(buttons), 'tt-feedback-reasons');
    } catch (err) {
        console.error('TizenTube: failed to mark feedback:', err);
    }
}

function extractText(text) {
    if (!text) return '';
    if (text.simpleText) return text.simpleText;
    if (text.content) return text.content;
    if (Array.isArray(text.runs)) return text.runs.map((run) => run?.text ?? '').join('');
    return String(text);
}