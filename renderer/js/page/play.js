/**
 * play.js — play.html 页面控制器（播放页）
 *
 * 播放页结构（play.html）：
 *   - video：通过 hls.js 播放 m3u8 HLS 流媒体（不支持时回退原生 HLS）
 *   - .control-layer：进度条、播放按钮、音量提示、缓冲提示
 *   - .resume-tip：从上次位置继续播放时的提示
 *   - .play-menu：长按确认键打开的播放设置（倍速 / 连播 / 选集 / 从头播放）
 *   - .episode-panel：选集面板
 *
 * 手柄映射：
 *   - gp:confirm：播放 / 暂停；长按打开播放设置
 *   - gp:left / gp:right：快退 / 快进 5 秒
 *   - gp:left-long / gp:right-long：连续时移
 *   - gp:up / gp:down：音量加 / 减 10
 *   - gp:back：返回上一页；菜单打开时关闭菜单
 */
(function () {
    'use strict';

    const GP = window.GamepadBridge ? window.GamepadBridge.EVENTS : {
        UP: 'gp:up', DOWN: 'gp:down', LEFT: 'gp:left', RIGHT: 'gp:right',
        UP_LONG: 'gp:up-long', DOWN_LONG: 'gp:down-long', LEFT_LONG: 'gp:left-long', RIGHT_LONG: 'gp:right-long',
        CONFIRM: 'gp:confirm', CONFIRM_LONG: 'gp:confirm-long', BACK: 'gp:back'
    };

    const HIDE_DELAY_MS = 4000;
    const SEEK_STEP = 3;
    const SEEK_RESUME_DELAY_MS = 1000;
    const PROGRESS_SAVE_INTERVAL_MS = 10000;
    const COMPLETED_RATIOS = [0.9, 0.95, 0.98, 1];
    const PLAY_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];
    const AUTO_NEXT_DELAY_MS = 1200;

    /**
     * hls.js 缓冲/预取配置
     *  - maxBufferLength / maxBufferSize：前向预读目标与字节上限，减少网络抖动导致的卡顿；
     *  - startFragPrefetch：起播阶段提前预取首个分片；
     *  - backBufferLength：保留已播内容，方向键后退回看可直接命中；
     *  - 重试参数：弱网下减少一次分片失败就中断播放的情况。
     */
    const HLS_BUFFER_CONFIG = {
        maxBufferLength: 120,
        maxMaxBufferLength: 200,
        maxBufferSize: 200 * 1000 * 1000,
        startFragPrefetch: true,
        backBufferLength: 160,
        fragLoadingMaxRetry: 6,
        fragLoadingRetryDelay: 500,
        manifestLoadingMaxRetry: 4,
        levelLoadingMaxRetry: 4
    };

    /* ======================== 控制层组件访问 ======================== */

    function qs(selector) {
        return document.querySelector(selector);
    }

    const ui = {
        processBar() {
            return qs('.control-layer .process');
        },
        processTrack() {
            return qs('.control-layer .process-track');
        },
        processCached() {
            return qs('.control-layer .process-cached');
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
        resumeTip() {
            return qs('.resume-tip');
        },
        playMenu() {
            return qs('.play-menu');
        },
        menuItems() {
            const menu = ui.playMenu();
            return menu ? Array.from(menu.querySelectorAll('.play-menu-list text-btn')) : [];
        },
        episodePanel() {
            return qs('.episode-panel');
        },
        episodeList() {
            return qs('.episode-panel .episode-list');
        },
        episodeItems() {
            const list = ui.episodeList();
            return list ? Array.from(list.querySelectorAll('text-btn')) : [];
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
    let autoNextTimerId = null;
    let resumeTipTimerId = null;
    let isSeeking = false;
    let hls = null;
    let lastProgressSaveTime = 0;
    let resumeTime = null;
    let resumeApplied = false;

    let playbackSettings = {
        volume: 1,
        playbackRate: 1,
        autoNext: true,
        completedRatio: 0.98,
        seekStep: 5
    };
    let menuOpen = false;
    let episodePanelOpen = false;
    let menuFocusIndex = 0;
    let episodeFocusIndex = 0;
    let seriesData = [];
    let seriesLoaded = false;
    let seriesLoadingPromise = null;
    let isSwitchingEpisode = false;

    /** 当前 hls 媒体列表的分片（时间区间 + 原始 URL） */
    let fragmentRanges = [];
    /** 已确认存在于磁盘缓存的分片 URL */
    let diskCachedUrls = new Set();
    /** 磁盘缓存对应的时间区间 */
    let diskCacheRanges = [];
    /** 缓存查询请求序号，避免过期响应覆盖新结果 */
    let cacheQueryToken = 0;
    /** 上一次渲染缓存层的区间签名，避免重复操作 DOM */
    let lastCachedRangesKey = '';

    /* ======================== 控制条显隐 ======================== */

    function showProcessBar() {
        if (menuOpen || episodePanelOpen) return;
        ui.toggleVisible(ui.processBar(), true);
        updateProgressBar();
        resetControlBarHideTimer();
    }

    function showVolume() {
        if (menuOpen || episodePanelOpen) return;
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

        const track = ui.processTrack();
        if (track) {
            track.style.setProperty('--progress', `${percent}%`);
            track.setAttribute('aria-valuenow', String(Math.round(percent)));
        }

        updateCachedLayer(video, duration);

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

    /* ======================== 已缓存进度区间 ======================== */

    /** 把 TimeRanges 转成 [{start, end}] */
    function timeRangesToArray(timeRanges) {
        const result = [];
        if (!timeRanges) return result;
        for (let i = 0; i < timeRanges.length; i++) {
            const start = timeRanges.start(i);
            const end = timeRanges.end(i);
            if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
                result.push({ start, end });
            }
        }
        return result;
    }

    /** 合并重叠或相邻的时间区间 */
    function mergeTimeRanges(ranges, gap = 0.25) {
        const sorted = ranges
            .filter(range => range.end > range.start)
            .sort((a, b) => a.start - b.start);
        const merged = [];
        for (const range of sorted) {
            const last = merged[merged.length - 1];
            if (last && range.start <= last.end + gap) {
                last.end = Math.max(last.end, range.end);
            } else {
                merged.push({ start: range.start, end: range.end });
            }
        }
        return merged;
    }

    /**
     * 渲染「已缓存 / 可立即播放」层：
     * MSE 缓冲（预读取 + 回看）与磁盘缓存区间取并集，统一使用同一种样式。
     */
    function updateCachedLayer(video, duration) {
        const container = ui.processCached();
        if (!container) return;

        if (!Number.isFinite(duration) || duration <= 0) {
            if (lastCachedRangesKey !== '') {
                container.replaceChildren();
                lastCachedRangesKey = '';
            }
            return;
        }

        const merged = mergeTimeRanges([
            ...timeRangesToArray(video.buffered),
            ...diskCacheRanges
        ]);
        const key = merged.map(range => `${range.start.toFixed(2)}-${range.end.toFixed(2)}`).join('|');
        if (key === lastCachedRangesKey) return;
        lastCachedRangesKey = key;

        const fragment = document.createDocumentFragment();
        for (const range of merged) {
            const start = Math.max(0, Math.min(duration, range.start));
            const end = Math.max(start, Math.min(duration, range.end));
            if (end - start < 0.05) continue;

            const segment = document.createElement('i');
            segment.style.left = `${(start / duration) * 100}%`;
            segment.style.width = `${((end - start) / duration) * 100}%`;
            fragment.appendChild(segment);
        }
        container.replaceChildren(fragment);
    }

    /** 清空当前剧集的分片/磁盘缓存状态 */
    function resetDiskCacheState() {
        fragmentRanges = [];
        diskCachedUrls = new Set();
        diskCacheRanges = [];
        cacheQueryToken++;
        lastCachedRangesKey = '';
        const container = ui.processCached();
        if (container) container.replaceChildren();
    }

    /** 根据已缓存 URL 重新计算磁盘缓存时间区间 */
    function rebuildDiskCacheRanges() {
        diskCacheRanges = fragmentRanges
            .filter(item => item.url && diskCachedUrls.has(item.url))
            .map(item => ({ start: item.start, end: item.end }));
    }

    /** 从 hls 的 level details 收集分片时间区间 */
    function collectFragmentRanges(details) {
        const fragments = details && Array.isArray(details.fragments) ? details.fragments : [];
        fragmentRanges = fragments
            .map(fragment => ({
                start: Number(fragment.start),
                end: Number(fragment.start) + (Number(fragment.duration) || 0),
                url: fragment.url
            }))
            .filter(item => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start && item.url);
        rebuildDiskCacheRanges();
    }

    /** 向主进程查询当前分片列表中哪些已经落盘 */
    function queryDiskCacheRanges() {
        if (!streamCacheScheme() || fragmentRanges.length === 0) {
            diskCacheRanges = [];
            return;
        }
        if (!window.moebox || typeof window.moebox.getCachedUrls !== 'function') {
            return;
        }

        const token = ++cacheQueryToken;
        const urls = [...new Set(fragmentRanges.map(item => item.url))];
        window.moebox.getCachedUrls(urls)
            .then(cachedUrls => {
                if (token !== cacheQueryToken) return;
                // 合并而不是覆盖，避免查询期间刚下载完成的分片被旧结果覆盖
                for (const url of cachedUrls) {
                    diskCachedUrls.add(url);
                }
                rebuildDiskCacheRanges();
                lastCachedRangesKey = '';
                updateProgressBar();
            })
            .catch(error => {
                console.warn('[play.js] 查询磁盘缓存进度失败:', error.message);
            });
    }

    /** 记录刚下载完成的分片（流缓存开启时，请求返回即已落盘） */
    function markFragmentCached(fragment) {
        if (!fragment || !fragment.url || !streamCacheScheme()) return;
        diskCachedUrls.add(fragment.url);
        rebuildDiskCacheRanges();
        lastCachedRangesKey = '';
        updateProgressBar();
    }

    /* ======================== 播放进度持久化 ======================== */

    /** 当前播放上下文（vid + 站点 + 剧集），缺少任一项时不记录进度 */
    function historyContext() {
        const vid = window.Store.getCurrentVid();
        const site = window.Store.getCurrentSite();
        const playIndex = window.Store.getCurrentPlayIndex();
        if (!vid || !site || playIndex === null || playIndex === undefined || playIndex === '') {
            return null;
        }

        let episodeName = window.Store.getCurrentEpisodeName();
        let episodeUrl = window.Store.getCurrentEpisodeUrl();
        if ((!episodeName || !episodeUrl) && seriesData.length > 0) {
            const item = seriesData[Number(playIndex)];
            if (item) {
                episodeName = episodeName || item.name;
                episodeUrl = episodeUrl || item.url;
            }
        }

        return { vid, site, playIndex, episodeName, episodeUrl };
    }

    /** 根据当前上下文读取进度；不消耗「从头播放」标记 */
    function setResumeFromProgress() {
        resumeTime = null;
        resumeApplied = false;

        const context = historyContext();
        if (!context) return;

        const progress = window.Store.getHistoryProgress(context);
        if (!progress || progress.completed) return;
        if (progress.time < 1 || progress.time >= progress.duration - 1) return;
        resumeTime = progress.time;
    }

    /** 首次进入播放页：处理「从头播放」一次性标记，否则读取续播位置 */
    function loadResumeTime() {
        const forceStart = window.Store.consumePlayFromStart();
        if (forceStart) {
            const context = historyContext();
            if (context) window.Store.clearHistoryProgress(context);
            resumeTime = null;
            resumeApplied = false;
            return;
        }
        setResumeFromProgress();
    }

    function showResumeTip(text) {
        const tip = ui.resumeTip();
        if (!tip) return;
        tip.textContent = text;
        ui.toggleVisible(tip, true);
        if (resumeTipTimerId) clearTimeout(resumeTipTimerId);
        resumeTipTimerId = setTimeout(() => {
            ui.toggleVisible(ui.resumeTip(), false);
        }, HIDE_DELAY_MS);
    }

    /** 在拿到有效时长后跳到上次位置（只执行一次） */
    function applyResumeTime(video) {
        if (resumeApplied || resumeTime === null) return;

        const duration = video.duration;
        if (!Number.isFinite(duration) || duration <= 0) return;

        const target = Math.min(resumeTime, Math.max(0, duration - 1));
        resumeApplied = true;
        if (target > 0) {
            video.currentTime = target;
            updateProgressBar();
            showResumeTip(`已从 ${formatTime(target, '')} 继续播放`);
        }
    }

    /**
     * 保存当前播放进度
     * @param {boolean} [completed] - 是否已播放到结尾
     */
    function saveProgress(completed = false) {
        if (isSwitchingEpisode) return;
        const video = ui.video();
        const context = historyContext();
        if (!video || !context) return;

        const duration = video.duration;
        if (!Number.isFinite(duration) || duration <= 0) return;

        const currentTime = Number(video.currentTime);
        const completedRatio = Number(playbackSettings.completedRatio) || 0.98;
        const isCompleted = Boolean(
            completed ||
            video.ended ||
            (Number.isFinite(currentTime) && currentTime >= duration * completedRatio)
        );
        const saveTime = isCompleted ? duration : currentTime;
        if (!isCompleted && (!Number.isFinite(saveTime) || saveTime < 1)) return;

        window.Store.updateHistoryProgress({
            ...context,
            time: saveTime,
            duration,
            completed: isCompleted
        });
        lastProgressSaveTime = saveTime;
    }

    /** timeupdate 中按固定间隔节流保存，避免频繁写盘 */
    function maybeSaveProgress() {
        const video = ui.video();
        if (!video || !Number.isFinite(video.currentTime)) return;
        if (Math.abs(video.currentTime - lastProgressSaveTime) < PROGRESS_SAVE_INTERVAL_MS) return;
        saveProgress(false);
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
        playbackSettings = { ...playbackSettings, volume: video.volume };
        window.Store.setPlaybackSettings({ volume: video.volume });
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

    /* ======================== 播放设置菜单 ======================== */

    function formatRate(rate) {
        return `${Number(Number(rate).toFixed(2))}x`;
    }

    function updateMenuLabels() {
        const items = ui.menuItems();
        items.forEach((item) => {
            switch (item.dataset.action) {
                case 'speed':
                    item.textContent = `倍速 ${formatRate(playbackSettings.playbackRate)}`;
                    break;
                case 'auto-next':
                    item.textContent = `自动连播 ${playbackSettings.autoNext ? '开' : '关'}`;
                    break;
                case 'completed-ratio':
                    item.textContent = `完成判定 ${Math.round(playbackSettings.completedRatio * 100)}%`;
                    break;
                default:
                    break;
            }
        });
    }

    function setMenuFocus(index) {
        const items = ui.menuItems();
        if (items.length === 0) return;
        menuFocusIndex = Math.min(Math.max(index, 0), items.length - 1);
        items.forEach((item, itemIndex) => {
            item.classList.toggle('focus', itemIndex === menuFocusIndex);
        });
        window.utils.scrollIntoViewWithMargin(items[menuFocusIndex], { behavior: 'auto' });
    }

    function openPlayMenu() {
        updateMenuLabels();
        menuFocusIndex = 0;
        menuOpen = true;
        episodePanelOpen = false;
        ui.toggleVisible(ui.episodePanel(), false);
        ui.toggleVisible(ui.playMenu(), true);
        hideControlComponents();
        setMenuFocus(menuFocusIndex);
    }

    function closePlayMenu() {
        menuOpen = false;
        ui.toggleVisible(ui.playMenu(), false);
        ui.menuItems().forEach((item) => item.classList.remove('focus'));
        showProcessBar();
    }

    function closeAllOverlays() {
        menuOpen = false;
        episodePanelOpen = false;
        ui.toggleVisible(ui.playMenu(), false);
        ui.toggleVisible(ui.episodePanel(), false);
        ui.menuItems().forEach((item) => item.classList.remove('focus'));
        ui.episodeItems().forEach((item) => item.classList.remove('focus'));
        showProcessBar();
    }

    function applyPlaybackRate(rate) {
        const video = ui.video();
        if (video) video.playbackRate = rate;
        playbackSettings = { ...playbackSettings, playbackRate: rate };
        window.Store.setPlaybackSettings({ playbackRate: rate });
        updateMenuLabels();
    }

    function cyclePlaybackRate() {
        const current = Number(playbackSettings.playbackRate) || 1;
        const index = PLAY_RATES.findIndex((rate) => Math.abs(rate - current) < 0.001);
        const nextRate = PLAY_RATES[(index + 1) % PLAY_RATES.length];
        applyPlaybackRate(nextRate);
    }

    function toggleAutoNext() {
        playbackSettings = {
            ...playbackSettings,
            autoNext: !playbackSettings.autoNext
        };
        window.Store.setPlaybackSettings({ autoNext: playbackSettings.autoNext });
        updateMenuLabels();
    }

    function cycleCompletedRatio() {
        const current = Number(playbackSettings.completedRatio) || 0.98;
        const index = COMPLETED_RATIOS.findIndex((ratio) => Math.abs(ratio - current) < 0.001);
        const nextRatio = COMPLETED_RATIOS[(index + 1) % COMPLETED_RATIOS.length];
        playbackSettings = { ...playbackSettings, completedRatio: nextRatio };
        window.Store.setPlaybackSettings({ completedRatio: nextRatio });
        updateMenuLabels();
    }

    /* ======================== 选集 ======================== */

    async function ensureSeriesData() {
        if (seriesLoaded) return seriesData;
        if (seriesLoadingPromise) return seriesLoadingPromise;

        seriesLoadingPromise = (async () => {
            const context = historyContext();
            if (!context) return [];

            const playlists = await window.moebox.getPlaylistsListByVidList([context.vid]);
            const bySite = playlists && playlists[context.vid];
            const urlList = bySite && bySite[context.site];
            seriesData = window.utils.parsePlayList(urlList);
            seriesLoaded = true;
            return seriesData;
        })()
            .catch((error) => {
                console.error('[play.js] 加载剧集列表失败:', error);
                seriesData = [];
                seriesLoaded = true;
                return seriesData;
            })
            .finally(() => {
                seriesLoadingPromise = null;
            });

        return seriesLoadingPromise;
    }

    function currentEpisodeIndex() {
        const index = Number(window.Store.getCurrentPlayIndex());
        return Number.isInteger(index) && index >= 0 ? index : 0;
    }

    function renderEpisodeList() {
        const list = ui.episodeList();
        if (!list) return;

        const currentIndex = currentEpisodeIndex();
        const vid = window.Store.getCurrentVid();
        const site = window.Store.getCurrentSite();
        const resolveProgress = window.Store.createHistoryProgressResolver(vid, site);
        list.innerHTML = '';

        seriesData.forEach((item, index) => {
            const button = document.createElement('text-btn');
            button.dataset.index = String(index);
            button.textContent = item.name || `第${index + 1}集`;

            const progress = resolveProgress(index, item.name, item.url);
            if (progress) {
                const badge = document.createElement('span');
                badge.className = 'episode-badge';
                badge.textContent = progress.completed
                    ? '已看完'
                    : `${Math.round((progress.time / progress.duration) * 100)}%`;
                button.appendChild(badge);
            }
            if (index === currentIndex) button.setAttribute('selected', '');
            list.appendChild(button);
        });

        episodeFocusIndex = Math.min(Math.max(currentIndex, 0), Math.max(0, seriesData.length - 1));
        setEpisodeFocus(episodeFocusIndex);
    }

    function setEpisodeFocus(index) {
        const items = ui.episodeItems();
        if (items.length === 0) return;
        episodeFocusIndex = Math.min(Math.max(index, 0), items.length - 1);
        items.forEach((item, itemIndex) => {
            item.classList.toggle('focus', itemIndex === episodeFocusIndex);
        });
        window.utils.scrollIntoViewWithMargin(items[episodeFocusIndex], { behavior: 'auto' });
    }

    function moveEpisodeFocus(dx, dy) {
        const list = ui.episodeList();
        const items = ui.episodeItems();
        if (!list || items.length === 0) return false;

        const columns = Math.max(1, window.utils.getCardContainerChildNumInRow(list));
        const next = episodeFocusIndex + dx + dy * columns;
        if (next < 0 || next >= items.length) return false;
        setEpisodeFocus(next);
        return true;
    }

    async function openEpisodePanel() {
        const data = await ensureSeriesData();
        if (data.length === 0) {
            showResumeTip('没有可切换的剧集');
            return;
        }

        renderEpisodeList();
        menuOpen = false;
        episodePanelOpen = true;
        ui.toggleVisible(ui.playMenu(), false);
        ui.toggleVisible(ui.episodePanel(), true);
        ui.menuItems().forEach((item) => item.classList.remove('focus'));
        hideControlComponents();
    }

    function closeEpisodePanel() {
        episodePanelOpen = false;
        ui.toggleVisible(ui.episodePanel(), false);
        ui.episodeItems().forEach((item) => item.classList.remove('focus'));
        openPlayMenu();
    }

    async function activateMenuItem() {
        const items = ui.menuItems();
        const item = items[menuFocusIndex];
        if (!item) return;

        switch (item.dataset.action) {
            case 'speed':
                cyclePlaybackRate();
                break;
            case 'auto-next':
                toggleAutoNext();
                break;
            case 'completed-ratio':
                cycleCompletedRatio();
                break;
            case 'episodes':
                await openEpisodePanel();
                break;
            case 'restart':
                await startEpisode(currentEpisodeIndex(), { fromStart: true });
                break;
            case 'close':
                closePlayMenu();
                break;
            default:
                break;
        }
    }

    async function activateEpisode() {
        const item = ui.episodeItems()[episodeFocusIndex];
        if (!item) return;
        const index = Number(item.dataset.index);
        if (!Number.isInteger(index)) return;
        await startEpisode(index);
    }

    /* ======================== 切换剧集 / 连播 ======================== */

    async function startEpisode(index, options = {}) {
        const data = await ensureSeriesData();
        const item = data[index];
        if (!item) return;

        const vid = window.Store.getCurrentVid();
        const site = window.Store.getCurrentSite();
        if (!vid || !site) return;

        // 切换前先保存当前剧集进度，然后阻止旧 video 事件写入新剧集
        saveProgress(false);
        isSwitchingEpisode = true;

        window.Store.setPlayingUrl(item.url);
        window.Store.setCurrentPlayIndex(index);
        window.Store.setCurrentEpisodeName(item.name);
        window.Store.setCurrentEpisodeUrl(item.url);
        window.Store.addHistoryObject(vid, site, index, {
            name: item.name,
            url: item.url
        });

        if (options.fromStart) {
            window.Store.clearHistoryProgress({
                vid,
                site,
                playIndex: index,
                episodeName: item.name,
                episodeUrl: item.url
            });
            resumeTime = null;
            resumeApplied = false;
        } else {
            setResumeFromProgress();
        }

        closeAllOverlays();
        restartPlayback();
    }

    function restartPlayback() {
        if (autoNextTimerId) {
            clearTimeout(autoNextTimerId);
            autoNextTimerId = null;
        }
        hideResumeTip();

        const video = ui.video();
        destroyHls();
        if (video) {
            try {
                video.pause();
            } catch (error) {
                // 忽略暂停失败
            }
            video.removeAttribute('src');
            video.load();
        }

        lastProgressSaveTime = 0;
        updatePlayButton(false);
        ui.toggleVisible(ui.buffering(), true);
        startPlay();
    }

    async function playNextEpisode() {
        if (isSwitchingEpisode) return;
        const data = await ensureSeriesData();
        const nextIndex = currentEpisodeIndex() + 1;
        if (nextIndex >= data.length) return;

        const nextItem = data[nextIndex];
        showResumeTip(`即将播放 ${nextItem.name || `第${nextIndex + 1}集`}`);
        if (autoNextTimerId) clearTimeout(autoNextTimerId);
        autoNextTimerId = setTimeout(() => {
            autoNextTimerId = null;
            startEpisode(nextIndex);
        }, AUTO_NEXT_DELAY_MS);
    }

    function hideResumeTip() {
        if (resumeTipTimerId) {
            clearTimeout(resumeTipTimerId);
            resumeTipTimerId = null;
        }
        ui.toggleVisible(ui.resumeTip(), false);
    }

    /* ======================== 覆盖层按键路由 ======================== */

    /**
     * @param {'up'|'down'|'left'|'right'|'confirm'|'confirm-long'|'back'} action
     * @returns {boolean} 是否已被覆盖层消费
     */
    function handleOverlayKey(action) {
        if (episodePanelOpen) {
            switch (action) {
                case 'up':
                    moveEpisodeFocus(0, -1);
                    return true;
                case 'down':
                    moveEpisodeFocus(0, 1);
                    return true;
                case 'left':
                    moveEpisodeFocus(-1, 0);
                    return true;
                case 'right':
                    moveEpisodeFocus(1, 0);
                    return true;
                case 'confirm':
                    activateEpisode();
                    return true;
                case 'back':
                    closeEpisodePanel();
                    return true;
                case 'confirm-long':
                    closeAllOverlays();
                    return true;
                default:
                    return true;
            }
        }

        if (menuOpen) {
            switch (action) {
                case 'up':
                    setMenuFocus(menuFocusIndex - 1);
                    return true;
                case 'down':
                    setMenuFocus(menuFocusIndex + 1);
                    return true;
                case 'left':
                case 'right':
                    return true;
                case 'confirm':
                    activateMenuItem();
                    return true;
                case 'back':
                    closePlayMenu();
                    return true;
                case 'confirm-long':
                    closePlayMenu();
                    return true;
                default:
                    return true;
            }
        }

        if (action === 'confirm-long') {
            openPlayMenu();
            return true;
        }
        return false;
    }

    /* ======================== 事件绑定 ======================== */

    function bindGamepadEvents() {
        window.addEventListener(GP.UP, () => {
            if (handleOverlayKey('up')) return;
            changeVolume(10);
        });
        window.addEventListener(GP.DOWN, () => {
            if (handleOverlayKey('down')) return;
            changeVolume(-10);
        });
        window.addEventListener(GP.LEFT, () => {
            if (handleOverlayKey('left')) return;
            seekBy(-(playbackSettings.seekStep || 5));
        });
        window.addEventListener(GP.RIGHT, () => {
            if (handleOverlayKey('right')) return;
            seekBy(playbackSettings.seekStep || 5);
        });
        window.addEventListener(GP.LEFT_LONG, () => {
            if (handleOverlayKey('left')) return;
            startSeek(-1);
            endSeek();
        });
        window.addEventListener(GP.RIGHT_LONG, () => {
            if (handleOverlayKey('right')) return;
            startSeek(1);
            endSeek();
        });
        window.addEventListener(GP.CONFIRM, () => {
            if (handleOverlayKey('confirm')) return;
            togglePlayPause();
        });
        window.addEventListener(GP.CONFIRM_LONG, () => {
            handleOverlayKey('confirm-long');
        });
        window.addEventListener(GP.BACK, () => {
            if (handleOverlayKey('back')) return;
            window.utils.backPage();
        });
    }

    function bindProgressBarEvents() {
        const track = ui.processTrack();
        if (!track) return;

        let dragging = false;

        const seekFromPointer = (event) => {
            const video = ui.video();
            if (!video || !isFinite(video.duration) || video.duration <= 0) return;

            const rect = track.getBoundingClientRect();
            if (rect.width <= 0) return;

            const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
            video.currentTime = ratio * video.duration;
            updateProgressBar();
            showProcessBar();
        };

        track.addEventListener('pointerdown', (event) => {
            if (event.button !== undefined && event.button !== 0) return;
            dragging = true;
            if (typeof track.setPointerCapture === 'function') {
                track.setPointerCapture(event.pointerId);
            }
            seekFromPointer(event);
            event.preventDefault();
        });

        track.addEventListener('pointermove', (event) => {
            if (!dragging) return;
            seekFromPointer(event);
        });

        const endDrag = (event) => {
            if (!dragging) return;
            dragging = false;
            if (typeof track.releasePointerCapture === 'function') {
                try {
                    track.releasePointerCapture(event.pointerId);
                } catch (error) {
                    // 指针可能已失效，忽略
                }
            }
            saveProgress(false);
        };

        track.addEventListener('pointerup', endDrag);
        track.addEventListener('pointercancel', endDrag);
    }

    function bindVideoEvents() {
        const video = ui.video();
        if (!video) return;

        const showBuffering = () => ui.toggleVisible(ui.buffering(), true);
        const hideBuffering = () => ui.toggleVisible(ui.buffering(), false);

        video.addEventListener('timeupdate', () => {
            updateProgressBar();
            maybeSaveProgress();
        });
        video.addEventListener('progress', updateProgressBar);
        video.addEventListener('durationchange', () => {
            updateProgressBar();
            applyResumeTime(video);
        });
        video.addEventListener('loadedmetadata', () => {
            isSwitchingEpisode = false;
            updateProgressBar();
            applyResumeTime(video);
        });

        video.addEventListener('play', () => {
            updatePlayButton(true);
            showProcessBar();
        });
        video.addEventListener('playing', hideBuffering);
        video.addEventListener('pause', () => {
            updatePlayButton(false);
            showProcessBar();
            hideBuffering();
            saveProgress(false);
        });
        video.addEventListener('ended', () => {
            updatePlayButton(false);
            showProcessBar();
            hideBuffering();
            saveProgress(true);
            if (playbackSettings.autoNext && !menuOpen && !episodePanelOpen) {
                playNextEpisode();
            }
        });

        video.addEventListener('waiting', showBuffering);
        video.addEventListener('stalled', showBuffering);
        video.addEventListener('seeked', () => {
            hideBuffering();
            updateProgressBar();
            saveProgress(false);
        });
        video.addEventListener('error', hideBuffering);
    }

    /* ======================== 播放源 ======================== */

    function destroyHls() {
        resetDiskCacheState();
        if (!hls) return;
        try {
            hls.destroy();
        } catch (error) {
            console.warn('[play.js] 销毁 hls 实例失败:', error.message);
        }
        hls = null;
    }

    /**
     * 流媒体缓存协议名；主进程启用缓存时由 preload 注入，否则为 null。
     * 使用缓存后，hls.js 请求的 m3u8 / 分片先到主进程，命中磁盘缓存就不再走网络。
     */
    function streamCacheScheme() {
        const scheme = window.moebox && window.moebox.streamCacheScheme;
        if (typeof scheme !== 'string' || !scheme) return null;
        // 设置页关闭缓存后仍可走协议代理，但不再落盘；此处直接不启用缓存改写
        const appSettings = window.Store.getAppSettings();
        return appSettings.streamCacheEnabled ? scheme : null;
    }


    /** base32 小写编码：放进 hostname 后即使被 Chromium 转成小写也不会损坏 */
    const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

    function encodeBase32(text) {
        const bytes = new TextEncoder().encode(text);
        let bits = 0;
        let value = 0;
        let output = '';
        for (const byte of bytes) {
            value = (value << 8) | byte;
            bits += 8;
            while (bits >= 5) {
                output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
                bits -= 5;
            }
        }
        if (bits > 0) {
            output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
        }
        return output;
    }

    function encodeOriginHost(origin) {
        const encoded = encodeBase32(origin);
        const chunks = encoded.match(/.{1,48}/g) || [''];
        return `${chunks.join('.')}.s`;
    }

    /**
     * 把原始流媒体 URL 包装成缓存协议 URL。
     *
     * origin（协议 + 主机 + 端口）用 base32 小写编码后放进 hostname，
     * 路径/查询串保持原样：
     *   moe-stream://<originBase32>.s/a/index.m3u8
     *   + enc.key -> moe-stream://<originBase32>.s/a/enc.key
     * 这样 hls.js 解析播放列表里的相对地址（AES-128 的 enc.key、相对分片）时，
     * hostname 里的 origin 不会丢失，主进程可以还原真实地址。
     * 旧版把整条 URL 塞进 path，相对地址会退化成 moe-stream://s/enc.key 而无法还原。
     *
     * @param {string} scheme
     * @param {string} url
     * @returns {string}
     */
    function toStreamCacheUrl(scheme, url) {
        if (typeof url !== 'string') return url;
        if (url.startsWith(`${scheme}://`)) return url;
        let parsed;
        try {
            parsed = new URL(url);
        } catch (error) {
            return url;
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return url;

        const auth = parsed.username
            ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@`
            : '';
        const origin = `${parsed.protocol}//${auth}${parsed.host}`;
        return `${scheme}://${encodeOriginHost(origin)}${parsed.pathname || '/'}${parsed.search}`;
    }

    /**
     * hls.js 的 xhrSetup：在 open 之前把 URL 换成缓存协议地址。
     * hls.js 的 openAndSendXhr 只在 readyState 为 0 时才 open，因此这里提前 open 即可生效。
     * hls.js 仍按原始 URL 解析相对路径，所以 master / media 播放列表的相对分片地址不会被破坏。
     */
    function createStreamCacheXhrSetup(scheme) {
        return (xhr, url) => {
            const cacheUrl = toStreamCacheUrl(scheme, url);
            if (cacheUrl !== url) {
                xhr.open('GET', cacheUrl, true);
            }
        };
    }

    function playWithHlsJs(video, m3u8Url, HlsLib) {
        const scheme = streamCacheScheme();
        const hlsConfig = { ...HLS_BUFFER_CONFIG };
        if (scheme) {
            hlsConfig.xhrSetup = createStreamCacheXhrSetup(scheme);
        }
        hls = new HlsLib(hlsConfig);
        hls.loadSource(m3u8Url);
        hls.attachMedia(video);

        hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
            video.play().catch((error) => {
                console.log('[play.js] 自动播放被拦截，请手动点击播放:', error.message);
            });
        });

        // 媒体列表加载后，把分片映射成时间区间，并查询其中哪些已落盘
        hls.on(HlsLib.Events.LEVEL_LOADED, (event, data) => {
            collectFragmentRanges(data && data.details);
            queryDiskCacheRanges();
            lastCachedRangesKey = '';
            updateProgressBar();
        });

        // 新分片下载完成即已写入磁盘缓存，直接标记，避免反复 IPC 查询
        hls.on(HlsLib.Events.FRAG_LOADED, (event, data) => {
            markFragmentCached(data && data.frag);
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

        const m3u8Url = (window.Store.getPlayingUrl() || '').trim();
        if (!m3u8Url) {
            console.error('[play.js] 没有找到有效的 m3u8 参数，无法播放');
            return;
        }

        destroyHls();

        // 切换剧集/重新 load 后恢复用户偏好
        video.volume = playbackSettings.volume;
        video.playbackRate = playbackSettings.playbackRate;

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
        playbackSettings = window.Store.getPlaybackSettings();
        if (video) {
            video.volume = playbackSettings.volume;
            video.playbackRate = playbackSettings.playbackRate;
        }
        updateVolumeDisplay();
        updateMenuLabels();

        // 播放页需要长按确认键打开播放设置，其他页面保持普通确认行为
        if (window.GamepadBridge && window.GamepadBridge.setConfirmLongEnabled) {
            window.GamepadBridge.setConfirmLongEnabled(true);
        }
        if (window.KeyboardSimulate && window.KeyboardSimulate.setConfirmLongEnabled) {
            window.KeyboardSimulate.setConfirmLongEnabled(true);
        }

        loadResumeTime();
        bindProgressBarEvents();
        bindVideoEvents();
        bindGamepadEvents();
        window.addEventListener('beforeunload', () => {
            saveProgress(false);
            destroyHls();
            if (window.GamepadBridge && window.GamepadBridge.setConfirmLongEnabled) {
                window.GamepadBridge.setConfirmLongEnabled(false);
            }
            if (window.KeyboardSimulate && window.KeyboardSimulate.setConfirmLongEnabled) {
                window.KeyboardSimulate.setConfirmLongEnabled(false);
            }
        });

        updateProgressBar();
        hideControlComponents();
        showProcessBar();
        startPlay();

        // 后台预取剧集列表，供选集/自动连播使用；失败不影响播放
        ensureSeriesData();
    }

    window.utils.onReady(init);
})();
