/**
 * setting.js — 全局设置页
 *
 * 数据来源（唯一可编辑持久层）：Store（localforage）
 *  - 播放设置：Store.getPlaybackSettings / setPlaybackSettings
 *  - 其他设置：Store.getAppSettings / setAppSettings
 * 修改后通过 moebox.applyAppSettings 推送给主进程（缓存/更新/日志立即生效）。
 *
 * 焦点规则：
 *  - 上下在可交互行之间移动（禁用行自动跳过）
 *  - 左右调整滑块 / 切换开关 / 循环选项
 *  - 确认切换开关、循环选项或执行按钮
 *  - 返回键回到上一页
 */
(function () {
    'use strict';

    const focus = new window.FocusController();

    const PLAY_KEYS = ['volume', 'playbackRate', 'autoNext', 'seekStep'];
    const SWITCH_KEYS = ['autoNext', 'streamCacheEnabled', 'autoUpdate'];

    const CHOICES = {
        playbackRate: [0.5, 0.75, 1, 1.25, 1.5, 2],
        seekStep: [5, 10, 15, 30],
        streamCacheMaxMB: [1024, 2048, 4096, 8192, 16384, 32768, 65536, 0],
        streamCachePlaylistTtlDays: [1, 7, 30, 0],
        updateHours: [6, 12, 24],
        updateMaxRetries: [3, 5, 10],
        historyMaxEntries: [500, 1000, 2000, 5000],
        catalogPageSize: [20, 30, 50, 100],
        logRetainDays: [7, 30, 90, 180, 365]
    };

    const BYTE_LABELS = {
        1024: '1 GB',
        2048: '2 GB',
        4096: '4 GB',
        8192: '8 GB',
        16384: '16 GB',
        32768: '32 GB',
        65536: '64 GB',
        0: '无限'
    };

    let playbackSettings = null;
    let appSettings = null;
    let cacheStats = null;
    let saveTimer = null;
    let actionBusy = false;

    /* ======================== DOM / 焦点 ======================== */

    function focusableItems() {
        return Array.from(document.querySelectorAll('[data-setting], [data-action]'))
            .filter((element) => {
                if (element.hasAttribute('disabled')) return false;
                const row = element.closest('.setting-row');
                return !(row && row.dataset.disabled === 'true');
            });
    }

    function rowOf(element) {
        return element ? element.closest('.setting-row') : null;
    }

    function cacheStatsEl() {
        return document.querySelector('[data-cache-stats]');
    }

    function updateStatusEl() {
        return document.querySelector('[data-update-status]');
    }

    /* ======================== 取值 / 格式化 ======================== */

    function isPlayKey(key) {
        return PLAY_KEYS.includes(key);
    }

    function getValue(key) {
        if (key === 'volume') return playbackSettings.volume;
        if (isPlayKey(key)) return playbackSettings[key];
        return appSettings[key];
    }

    function formatBytes(bytes) {
        const value = Number(bytes);
        if (!Number.isFinite(value) || value <= 0) return '0 B';
        const units = ['B', 'KB', 'MB', 'GB', 'TB'];
        let size = value;
        let index = 0;
        while (size >= 1024 && index < units.length - 1) {
            size /= 1024;
            index += 1;
        }
        const text = size >= 100 ? String(Math.round(size))
            : (size >= 10 ? size.toFixed(1) : size.toFixed(2));
        return `${text} ${units[index]}`;
    }

    function labelFor(key, value) {
        switch (key) {
            case 'volume':
                return `${Math.round(Number(value) * 100)}%`;
            case 'playbackRate':
                return `${value}x`;
            case 'autoNext':
            case 'streamCacheEnabled':
            case 'autoUpdate':
                return value ? '开' : '关';
            case 'seekStep':
                return `${value} 秒`;
            case 'streamCacheMaxMB':
                return BYTE_LABELS[value] || `${value} MB`;
            case 'streamCachePlaylistTtlDays':
                return value === 0 ? '永久' : `${value} 天`;
            case 'updateHours':
                return `${value} 小时`;
            case 'updateMaxRetries':
                return `${value} 次`;
            case 'historyMaxEntries':
                return `${value} 条`;
            case 'catalogPageSize':
                return `${value} 条 / 页`;
            case 'logRetainDays':
                return `${value} 天`;
            default:
                return String(value);
        }
    }

    /* ======================== 渲染 ======================== */

    function renderRange(input) {
        const key = input.dataset.setting;
        let value = 0;
        let percent = 0;

        if (key === 'volume') {
            value = Math.round(playbackSettings.volume * 100);
            percent = value;
        } else if (key === 'streamCacheMaxMB') {
            const list = CHOICES.streamCacheMaxMB;
            const index = Math.max(0, list.indexOf(appSettings.streamCacheMaxMB));
            input.value = String(index);
            percent = (index / (list.length - 1)) * 100;
            input.style.setProperty('--progress', `${percent}%`);
            return;
        }

        input.value = String(value);
        input.style.setProperty('--progress', `${percent}%`);
    }

    function renderAll() {
        playbackSettings = window.Store.getPlaybackSettings();
        appSettings = window.Store.getAppSettings();

        document.querySelectorAll('[data-setting]').forEach((element) => {
            const key = element.dataset.setting;
            if (element.tagName === 'INPUT') {
                renderRange(element);
                return;
            }
            element.textContent = labelFor(key, getValue(key));
        });

        document.querySelectorAll('[data-value-for]').forEach((element) => {
            const key = element.dataset.valueFor;
            element.textContent = labelFor(key, getValue(key));
        });

        // 关闭缓存时，缓存上限不可调整并从焦点序列中跳过
        const maxRow = document.querySelector('[data-row="streamCacheMaxMB"]');
        if (maxRow) {
            const disabled = !appSettings.streamCacheEnabled;
            maxRow.dataset.disabled = disabled ? 'true' : 'false';
            const input = maxRow.querySelector('input[data-setting]');
            if (input) input.disabled = disabled;
            if (disabled && focus.current && maxRow.contains(focus.current)) {
                const switchRow = document.querySelector('text-btn[data-setting="streamCacheEnabled"]');
                if (switchRow) focus.set(switchRow);
            }
        }

        renderCacheStats();
    }

    function renderCacheStats() {
        const element = cacheStatsEl();
        if (!element) return;

        if (!cacheStats) {
            element.textContent = '读取中…';
            return;
        }

        const maxText = cacheStats.maxBytes > 0 ? formatBytes(cacheStats.maxBytes) : '无限';
        const disabledText = appSettings.streamCacheEnabled ? '' : '（缓存已关闭）';
        element.textContent = `${formatBytes(cacheStats.usedBytes)} / ${maxText} · ` +
            `${cacheStats.entryCount || 0} 项${disabledText}`;
    }

    /* ======================== 保存 / 推送主进程 ======================== */

    function queuePush() {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            saveTimer = null;
            pushSettings();
        }, 180);
    }

    function pushSettings() {
        const box = window.moebox;
        if (!box || typeof box.applyAppSettings !== 'function') return;
        Promise.resolve(box.applyAppSettings(window.Store.getAppSettings()))
            .then((result) => {
                if (result && result.cache) {
                    cacheStats = result.cache;
                    renderCacheStats();
                }
            })
            .catch((error) => {
                console.warn('[setting.js] 推送设置到主进程失败:', error);
            });
    }

    function applyValue(key, value) {
        if (isPlayKey(key)) {
            const partial = {};
            partial[key] = key === 'volume'
                ? Math.min(1, Math.max(0, Number(value) / 100))
                : value;
            window.Store.setPlaybackSettings(partial);
            playbackSettings = window.Store.getPlaybackSettings();
        } else {
            window.Store.setAppSettings({ [key]: value });
            appSettings = window.Store.getAppSettings();
            if (key === 'historyMaxEntries') {
                window.Store.enforceHistoryLimit();
            }
            queuePush();
        }
        renderAll();
    }

    function adjust(element, direction) {
        if (!element || element.dataset.action) return;
        const key = element.dataset.setting;
        if (!key) return;

        if (key === 'volume') {
            const next = Math.min(100, Math.max(0, Math.round(playbackSettings.volume * 100) + direction * 5));
            applyValue('volume', next);
            return;
        }

        if (SWITCH_KEYS.includes(key)) {
            applyValue(key, !getValue(key));
            return;
        }

        const list = CHOICES[key];
        if (!list) return;
        let index = list.indexOf(getValue(key));
        if (index < 0) index = 0;
        const nextIndex = (index + direction + list.length) % list.length;
        applyValue(key, list[nextIndex]);
    }

    /* ======================== 操作按钮 ======================== */

    function setUpdateStatus(text) {
        const element = updateStatusEl();
        if (element) element.textContent = text;
    }

    async function clearCache() {
        const box = window.moebox;
        const element = cacheStatsEl();
        if (!box || typeof box.clearStreamCache !== 'function') {
            if (element) element.textContent = '当前环境不支持清空';
            return;
        }
        if (actionBusy) return;
        actionBusy = true;
        if (element) element.textContent = '正在清空…';
        try {
            cacheStats = await box.clearStreamCache();
            renderCacheStats();
        } catch (error) {
            console.warn('[setting.js] 清空缓存失败:', error);
            if (element) element.textContent = '清空失败';
        } finally {
            actionBusy = false;
        }
    }

    async function checkUpdate() {
        const box = window.moebox;
        if (!box || typeof box.checkUpdateNow !== 'function') {
            setUpdateStatus('当前环境不支持');
            return;
        }
        if (actionBusy) return;
        actionBusy = true;
        setUpdateStatus('正在启动…');
        try {
            const result = await box.checkUpdateNow();
            if (result && result.started) {
                setUpdateStatus('已开始检查更新');
            } else if (result && result.reason === 'running') {
                setUpdateStatus('更新正在进行中');
            } else {
                setUpdateStatus('启动失败');
            }
        } catch (error) {
            console.warn('[setting.js] 立即检查更新失败:', error);
            setUpdateStatus('启动失败');
        } finally {
            actionBusy = false;
        }
    }

    function runAction(action) {
        if (action === 'clearCache') {
            clearCache();
        } else if (action === 'checkUpdate') {
            checkUpdate();
        }
    }

    /* ======================== 事件处理 ======================== */

    function handleUp() {
        focus.moveList(focusableItems(), -1);
    }

    function handleDown() {
        focus.moveList(focusableItems(), 1);
    }

    function handleLeft() {
        adjust(focus.current, -1);
    }

    function handleRight() {
        adjust(focus.current, 1);
    }

    function handleConfirm() {
        const element = focus.current;
        if (!element) return;
        if (element.dataset.action) {
            runAction(element.dataset.action);
            return;
        }
        const key = element.dataset.setting;
        if (!key) return;
        if (SWITCH_KEYS.includes(key) || CHOICES[key]) {
            adjust(element, 1);
        }
    }

    function handleBack() {
        window.utils.backPage();
    }

    /* ======================== 启动 ======================== */

    function bindPointer() {
        document.addEventListener('click', (event) => {
            const target = event.target.closest('[data-setting], [data-action]');
            if (!target) return;
            if (target.hasAttribute('disabled') || target.closest('.setting-row[data-disabled="true"]')) return;

            focus.set(target);
            if (target.dataset.action) {
                runAction(target.dataset.action);
            } else if (target.tagName === 'TEXT-BTN') {
                adjust(target, 1);
            }
        });

        document.querySelectorAll('input[data-setting]').forEach((input) => {
            input.addEventListener('input', () => {
                const key = input.dataset.setting;
                if (key === 'volume') {
                    applyValue('volume', Number(input.value));
                } else if (key === 'streamCacheMaxMB') {
                    const list = CHOICES.streamCacheMaxMB;
                    applyValue(key, list[Number(input.value)] ?? list[0]);
                }
            });
        });
    }

    function refreshCacheStats() {
        const box = window.moebox;
        const element = cacheStatsEl();
        if (!box || typeof box.getStreamCacheStats !== 'function') {
            if (element) element.textContent = '当前环境不支持';
            return;
        }
        Promise.resolve(box.getStreamCacheStats())
            .then((stats) => {
                cacheStats = stats;
                renderCacheStats();
            })
            .catch((error) => {
                console.warn('[setting.js] 读取缓存统计失败:', error);
                if (element) element.textContent = '读取失败';
            });
    }

    function init() {
        playbackSettings = window.Store.getPlaybackSettings();
        appSettings = window.Store.getAppSettings();
        // 焦点在行内控件上，但视觉边框在整行：滚动目标标记为整行
        document.querySelectorAll('.setting-row').forEach((row) => {
            row.dataset.focusScroll = '';
        });
        renderAll();
        bindPointer();
        refreshCacheStats();
        focus.focusFirst(focusableItems());
    }

    window.Page.start({
        focus,
        handlers: {
            up: handleUp,
            down: handleDown,
            left: handleLeft,
            right: handleRight,
            confirm: handleConfirm,
            back: handleBack,
            longPress: false
        },
        init
    });
})();
