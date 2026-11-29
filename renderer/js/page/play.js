/**
 * play.js — play.html 页面控制器（播放页）
 *
 * 播放页结构（play.html）：
 *   - video：通过 hls.js 播放 m3u8 HLS 流媒体（不支持时回退原生 HLS）
 *   - .control-layer
 *       - .process：播放 / 暂停按钮 + 当前时间 + 进度条 + 总时长
 *       - .volume：音量图标 + 音量数值
 *       - .buffering：缓冲中提示
 *
 * 手柄映射：
 *   - gp:confirm：播放 / 暂停
 *   - gp:left / gp:right：快退 / 快进 5 秒
 *   - gp:left-long / gp:right-long：连续时移（暂停 → 步进 3 秒 → 1 秒后恢复播放）
 *   - gp:up / gp:down：音量加 / 减 10（仅单击响应）
 *   - gp:back：返回上一页
 *
 * .playstop 位于 .process 内部，所有进度相关操作统一控制 .process 的显隐，
 * 音量组件 .volume 独立显示；无操作后自动隐藏。
 */
(function () {
    'use strict';

    const GP = window.GamepadBridge ? window.GamepadBridge.EVENTS : {
        UP: 'gp:up', DOWN: 'gp:down', LEFT: 'gp:left', RIGHT: 'gp:right',
        UP_LONG: 'gp:up-long', DOWN_LONG: 'gp:down-long', LEFT_LONG: 'gp:left-long', RIGHT_LONG: 'gp:right-long',
        CONFIRM: 'gp:confirm', BACK: 'gp:back'
    };

    const HIDE_DELAY_MS = 4000;
    const SEEK_STEP = 3;
    const SEEK_RESUME_DELAY_MS = 1000;

    /* ======================== 控制层组件访问 ======================== */

    function qs(selector) {
        return document.querySelector(selector);
    }

    const ui = {
        processBar() {
            return qs('.control-layer .process');
        },
        processInput() {
            const bar = ui.processBar();
            return bar ? bar.querySelector('input[type="range"]') : null;
        },
        processTimes() {
            const bar = ui.processBar();
            return {
                current: bar ? bar.querySelector('.cur_time') : null,
                end: bar ? bar.querySelector('.end_time') : null
            };
        },
        playButton() {
            return qs('.control-layer .playstop icon-btn');
        },
        volume() {
            return qs('.control-layer .volume');
        },
        volumeValue() {
            const volume = ui.volume();
            return volume ? volume.querySelector('.volume-value') : null;
        },
        buffering() {
            return qs('.control-layer .buffering');
        },
        video() {
            return qs('video');
        },
        toggleVisible(element, visible) {
            if (element) {
                element.classList.toggle('visibility-hide', !visible);
            }
        }
    };

    /* ======================== 状态 ======================== */

    let controlBarHideTimerId = null;
    let seekResumeTimerId = null;
    let isSeeking = false;
    let hls = null;

    /* ======================== 控制条显隐 ======================== */

    function showProcessBar() {
        ui.toggleVisible(ui.processBar(), true);
        resetControlBarHideTimer();
    }

    function showVolume() {
        ui.toggleVisible(ui.volume(), true);
        resetControlBarHideTimer();
    }

    function hideControlComponents() {
        ui.toggleVisible(ui.processBar(), false);
        ui.toggleVisible(ui.volume(), false);
    }

    function resetControlBarHideTimer() {
        if (controlBarHideTimerId) {
            clearTimeout(controlBarHideTimerId);
        }
        controlBarHideTimerId = setTimeout(hideControlComponents, HIDE_DELAY_MS);
    }

    /* ======================== 播放状态 ======================== */

    function updatePlayButton(isPlaying) {
        const button = ui.playButton();
        if (button) {
            button.setAttribute('icon-name', isPlaying ? '暂停' : '播放');
        }
    }

    /**
     * 将秒数格式化为 HH:MM:SS
     * @param {number} seconds
     * @param {string} invalidText - 秒数无效时的显示文本
     */
    function formatTime(seconds, invalidText) {
        if (typeof seconds !== 'number' || !isFinite(seconds) || seconds < 0) {
            return invalidText || '--:--:--';
        }

        const total = Math.floor(seconds);
        const pad = (value) => (value < 10 ? '0' + value : String(value));
        return [
            pad(Math.floor(total / 3600)),
            pad(Math.floor((total % 3600) / 60)),
            pad(total % 60)
        ].join(':');
    }

    function updateProgressBar() {
        const video = ui.video();
        const bar = ui.processBar();
        if (!video || !bar) return;

        const duration = video.duration || 0;
        const currentTime = video.currentTime || 0;
        const percent = (isFinite(duration) && duration > 0)
            ? (currentTime / duration) * 100
            : 0;

        const input = ui.processInput();
        if (input) {
            input.value = percent;
            input.style.setProperty('--progress', `${percent}%`);
        }

        const times = ui.processTimes();
        const currentText = formatTime(currentTime, '00:00:00');
        const endText = formatTime(duration, '--:--:--');
        if (times.current && times.current.textContent !== currentText) {
            times.current.textContent = currentText;
        }
        if (times.end && times.end.textContent !== endText) {
            times.end.textContent = endText;
        }
    }

    function updateVolumeDisplay() {
        const video = ui.video();
        const value = ui.volumeValue();
        if (video && value) {
            value.textContent = String(Math.round(video.volume * 100));
        }
    }

    /**
     * 设置播放音量（0-100）
     * @param {number} volumeNumber
     */
    function setVolume(volumeNumber) {
        const video = ui.video();
        if (!video) return;

        let validVolume = parseInt(volumeNumber, 10);
        if (isNaN(validVolume)) validVolume = 100;
        validVolume = Math.max(0, Math.min(100, validVolume));

        if (validVolume > 0 && video.muted) {
            video.muted = false;
        }
        video.volume = validVolume / 100;
        updateVolumeDisplay();
        showVolume();
    }

    function togglePlayPause() {
        const video = ui.video();
        if (!video) return;

        if (video.paused) {
            video.play().catch((error) => {
                console.error('[play.js] 播放失败:', error.message);
            });
            updatePlayButton(true);
        } else {
            video.pause();
            updatePlayButton(false);
        }
        showProcessBar();
    }

    /* ======================== 方向键处理 ======================== */

    function changeVolume(step) {
        const video = ui.video();
        if (!video) return;
        setVolume(Math.round(video.volume * 100) + step);
    }

    /** 在有效时长范围内跳转（直播流 duration 为 Infinity 时不限制上限） */
    function seekTo(video, seconds) {
        const target = video.currentTime + seconds;
        const duration = video.duration;
        video.currentTime = Math.max(0, isFinite(duration) ? Math.min(duration, target) : target);
    }

    function seekBy(seconds) {
        const video = ui.video();
        if (!video) return;
        seekTo(video, seconds);
        updateProgressBar();
        showProcessBar();
    }

    /* ======================== 长按时移 ======================== */

    function startSeek(direction) {
        const video = ui.video();
        if (!video) return;

        if (!isSeeking) {
            isSeeking = true;
            video.pause();
            updatePlayButton(false);
            showProcessBar();
        }

        if (seekResumeTimerId) {
            clearTimeout(seekResumeTimerId);
        }

        seekTo(video, direction * SEEK_STEP);
        updateProgressBar();
    }

    function endSeek() {
        if (!isSeeking) return;

        if (seekResumeTimerId) {
            clearTimeout(seekResumeTimerId);
        }

        seekResumeTimerId = setTimeout(() => {
            const video = ui.video();
            if (video && !video.ended) {
                video.play().catch((error) => {
                    console.error('[play.js] 恢复播放失败:', error.message);
                });
                updatePlayButton(true);
            }
            isSeeking = false;
        }, SEEK_RESUME_DELAY_MS);
    }

    /* ======================== 事件绑定 ======================== */

    function bindGamepadEvents() {
        // 上下键：仅单击响应音量，长按不响应
        window.addEventListener(GP.UP, () => changeVolume(10));
        window.addEventListener(GP.DOWN, () => changeVolume(-10));
        // 左右键：单击快进 / 快退
        window.addEventListener(GP.LEFT, () => seekBy(-5));
        window.addEventListener(GP.RIGHT, () => seekBy(5));
        // 左右长按：连续时移；每次长按事件都重置「恢复播放」定时器
        window.addEventListener(GP.LEFT_LONG, () => {
            startSeek(-1);
            endSeek();
        });
        window.addEventListener(GP.RIGHT_LONG, () => {
            startSeek(1);
            endSeek();
        });
        window.addEventListener(GP.CONFIRM, togglePlayPause);
        window.addEventListener(GP.BACK, () => window.utils.backPage());
    }

    function bindProgressBarEvents() {
        const input = ui.processInput();
        if (!input) return;

        input.addEventListener('input', () => {
            const video = ui.video();
            if (!video || !isFinite(video.duration) || video.duration <= 0) return;

            const percent = parseFloat(input.value);
            if (isNaN(percent)) return;

            video.currentTime = (percent / 100) * video.duration;
            updateProgressBar();
            showProcessBar();
        });
    }

    function bindVideoEvents() {
        const video = ui.video();
        if (!video) return;

        const showBuffering = () => ui.toggleVisible(ui.buffering(), true);
        const hideBuffering = () => ui.toggleVisible(ui.buffering(), false);

        video.addEventListener('timeupdate', updateProgressBar);
        video.addEventListener('durationchange', updateProgressBar);
        video.addEventListener('loadedmetadata', updateProgressBar);

        video.addEventListener('play', () => {
            updatePlayButton(true);
            showProcessBar();
        });
        video.addEventListener('playing', hideBuffering);
        video.addEventListener('pause', () => {
            updatePlayButton(false);
            showProcessBar();
            hideBuffering();
        });
        video.addEventListener('ended', () => {
            updatePlayButton(false);
            const input = ui.processInput();
            if (input) input.value = 0;
            showProcessBar();
            hideBuffering();
        });

        video.addEventListener('waiting', showBuffering);
        video.addEventListener('stalled', showBuffering);
        video.addEventListener('seeked', hideBuffering);
        video.addEventListener('error', hideBuffering);
    }

    /* ======================== 播放源 ======================== */

    function destroyHls() {
        if (!hls) return;
        try {
            hls.destroy();
        } catch (error) {
            console.warn('[play.js] 销毁 hls 实例失败:', error.message);
        }
        hls = null;
    }

    function playWithHlsJs(video, m3u8Url, HlsLib) {
        hls = new HlsLib();
        hls.loadSource(m3u8Url);
        hls.attachMedia(video);

        hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
            video.play().catch((error) => {
                console.log('[play.js] 自动播放被拦截，请手动点击播放:', error.message);
            });
        });

        hls.on(HlsLib.Events.ERROR, (event, data) => {
            if (!data.fatal) return;

            console.error('[play.js] hls.js 致命错误:', data.type, data.details);
            if (data.type === HlsLib.ErrorTypes.NETWORK_ERROR) {
                hls.startLoad();
            } else if (data.type === HlsLib.ErrorTypes.MEDIA_ERROR) {
                hls.recoverMediaError();
            } else {
                ui.toggleVisible(ui.buffering(), false);
                destroyHls();
            }
        });
    }

    function playWithNativeHls(video, m3u8Url) {
        video.src = m3u8Url;
        video.play().catch((error) => {
            console.log('[play.js] 自动播放被拦截，请手动点击播放:', error.message);
        });
    }

    function startPlay() {
        const video = ui.video();
        if (!video) return;

        const m3u8Url = (localStorage.getItem('playingM3U8Url') || '').trim();
        if (!m3u8Url) {
            console.error('[play.js] 没有找到有效的 m3u8 参数，无法播放');
            return;
        }

        destroyHls();

        // 先显示缓冲提示，避免加载期间画面无反馈
        ui.toggleVisible(ui.buffering(), true);

        const HlsLib = window.Hls;
        if (HlsLib && HlsLib.isSupported()) {
            playWithHlsJs(video, m3u8Url, HlsLib);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
            playWithNativeHls(video, m3u8Url);
        } else {
            ui.toggleVisible(ui.buffering(), false);
            console.error('[play.js] 当前环境既不支持 hls.js，也不支持原生 HLS');
        }
    }

    /* ======================== 启动 ======================== */

    function init() {
        const video = ui.video();
        if (video) {
            video.volume = 1;
        }
        updateVolumeDisplay();

        bindProgressBarEvents();
        bindVideoEvents();
        bindGamepadEvents();
        window.addEventListener('beforeunload', destroyHls);

        updateProgressBar();
        hideControlComponents();
        showProcessBar();
        startPlay();
    }

    window.utils.onReady(init);
})();
