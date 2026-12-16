import { configRead, configChangeEmitter } from "../config.js";
import { onPlayer } from "../utils/Player.js";

const EVENTS = {
    YT_STATE_CHANGE: 'onStateChange',
    CONFIG_CHANGE: 'configChange',
};

const CONFIG_KEYS = {
    QUALITY: 'preferredVideoQuality',
};

class PreferredQualityHandler {
    constructor() {
        this.player = null;
        this.lastVideoId = null;
        this.hasAppliedQuality = false;
        this.handleStateChange = this.handleStateChange.bind(this);
        this.init();
    }

    init() {
        onPlayer((playerElement) => {
            this.player = playerElement;
            this.player.addEventListener(EVENTS.YT_STATE_CHANGE, this.handleStateChange);
            this.handleStateChange();
        });
        this.setupConfigListener();
    }

    setupConfigListener() {
        configChangeEmitter.addEventListener(EVENTS.CONFIG_CHANGE, (ev) => {
            if (ev.detail?.key === CONFIG_KEYS.QUALITY) {
                this.applyQuality();
            }
        });
    }

    handleStateChange() {
        const state = this.player?.getPlayerStateObject?.();
        const videoData = this.player?.getVideoData?.();
        const videoId = videoData?.video_id;

        if (videoId !== this.lastVideoId) {
            this.lastVideoId = videoId;
            this.hasAppliedQuality = false;
        }

        const stats = this.player?.getVideoStats?.();
        const isShorts = stats && Object.values(stats).some(a => a === 'shortspage');
        if (state?.isPlaying && !this.hasAppliedQuality && !isShorts) {
            this.applyQuality();
            this.hasAppliedQuality = true;
        }
    }

    applyQuality() {
        const preferredQuality = configRead(CONFIG_KEYS.QUALITY);
        if (!this.player) return;

        try {
            if (!preferredQuality || preferredQuality === 'auto') {
                if (typeof this.player.setPlaybackQualityRange === 'function') {
                    this.player.setPlaybackQualityRange('tiny', 'highres');
                }
                return;
            }

            const quality = this.determineQuality(preferredQuality);
            if (quality && typeof this.player.setPlaybackQualityRange === 'function') {
                this.player.setPlaybackQualityRange(quality, quality);
            }
        } catch (e) {
            console.warn('[PreferredQuality] Failed to apply quality:', e);
        }
    }

    determineQuality(preference) {
        const availableQualities = this.player?.getAvailableQualityData?.();
        if (!availableQualities?.length) return 'highres';

        const getQualityValue = (label) => parseInt(label, 10) || 0;
        const targetValue = getQualityValue(preference);
        if (!targetValue) return 'highres';

        const exactMatch = availableQualities.find(q => getQualityValue(q.qualityLabel) === targetValue);
        if (exactMatch) return exactMatch.quality;

        // Fallback to highest available quality <= targetValue instead of jumping to 4K/highres
        let bestBelow = null;
        let bestBelowVal = 0;
        for (let i = 0; i < availableQualities.length; i++) {
            const q = availableQualities[i];
            const val = getQualityValue(q.qualityLabel);
            if (val > 0 && val <= targetValue && val > bestBelowVal) {
                bestBelow = q;
                bestBelowVal = val;
            }
        }
        return bestBelow ? bestBelow.quality : availableQualities[availableQualities.length - 1].quality;
    }
}

window.preferredVideoQualityHandler = new PreferredQualityHandler();
