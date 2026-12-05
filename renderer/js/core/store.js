/**
 * store.js - 渲染进程本地状态存储
 *
 * 集中管理收藏、观看历史、播放进度、当前播放上下文、全局设置等数据。
 *
 * 数据分两层：
 *  - 持久数据（收藏/历史/进度/设置）→ core/storage.js（localforage，异步落盘）；
 *  - 临时跨页数据（当前播放上下文/一次性标记/浏览位置）→ core/session.js（sessionStorage，同步）。
 * 因此播放页传递地址不再依赖异步落盘，快速切换影视剧不会读到上一个地址。
 *
 * 历史与进度分开存储：
 *  - historyObjects：观看历史（顺序、最近剧集、剧集名称/URL）
 *  - historyProgress：按「vid + 站点 + 剧集稳定 key」保存的进度
 * 这样每 10 秒保存进度时只重写进度，不会反复序列化整份历史。
 */
(function (global) {
    'use strict';

    const KEYS = {
        favoriteVids: 'favoriteVids',
        historyObjects: 'historyObjects',
        historyProgress: 'historyProgress',
        currentVid: 'currentVid',
        currentSite: 'currentSite',
        currentPlayIndex: 'currentPlayIndex',
        currentEpisodeName: 'currentEpisodeName',
        currentEpisodeUrl: 'currentEpisodeUrl',
        playingUrl: 'playingUrl',
        playFromStart: 'playFromStart',
        playbackSettings: 'playbackSettings',
        appSettings: 'appSettings',
        recommendState: 'recommendState',
        recommendRestorePending: 'recommendRestorePending',
        catalogFilter: 'catalogFilter',
        catalogPosition: 'catalogPosition'
    };

    /** 观看历史默认保留条数（可在设置页调整） */
    const DEFAULT_HISTORY_ENTRIES = 2000;

    const DEFAULT_PLAYBACK_SETTINGS = {
        volume: 1,
        playbackRate: 1,
        autoNext: true,
        completedRatio: 0.98,
        seekStep: 5
    };
    const PLAY_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];
    const SEEK_STEPS = [5, 10, 15, 30];

    /** 全局设置默认值与允许取值（设置页与 Store 共用，保证落盘数据合法） */
    const DEFAULT_APP_SETTINGS = {
        streamCacheEnabled: true,
        streamCacheMaxMB: 4096,          // 0 = 无限
        streamCachePlaylistTtlDays: 7,  // 0 = 永久
        autoUpdate: true,
        updateHours: 24,
        updateMaxRetries: 10,
        historyMaxEntries: DEFAULT_HISTORY_ENTRIES,
        catalogPageSize: 30,
        logRetainDays: 365
    };
    const APP_SETTING_CHOICES = {
        streamCacheMaxMB: [1024, 2048, 4096, 8192, 16384, 32768, 65536, 0],
        streamCachePlaylistTtlDays: [1, 7, 30, 0],
        updateHours: [6, 12, 24],
        updateMaxRetries: [3, 5, 10],
        historyMaxEntries: [500, 1000, 2000, 5000],
        catalogPageSize: [20, 30, 50, 100],
        logRetainDays: [7, 30, 90, 180, 365]
    };
    const APP_SETTING_BOOLEANS = ['streamCacheEnabled', 'autoUpdate'];

    function isSessionKey(key) {
        return !!(global.Session && global.Session.isTransient(key));
    }

    function readValue(key, fallback) {
        if (isSessionKey(key)) return global.Session.get(key, fallback);
        return global.Storage ? global.Storage.get(key, fallback) : fallback;
    }

    function writeValue(key, value) {
        if (isSessionKey(key)) {
            global.Session.set(key, value);
        } else if (global.Storage) {
            global.Storage.set(key, value);
        }
        return true;
    }

    function removeValue(key) {
        if (isSessionKey(key)) {
            global.Session.remove(key);
        } else if (global.Storage) {
            global.Storage.remove(key);
        }
    }

    function isPlainObject(value) {
        return !!value && typeof value === 'object' && !Array.isArray(value);
    }

    /** 归一化全局设置：非法值回落到默认值 */
    function normalizeAppSettings(raw) {
        const source = isPlainObject(raw) ? raw : {};
        const settings = {};
        for (const key of Object.keys(DEFAULT_APP_SETTINGS)) {
            const fallback = DEFAULT_APP_SETTINGS[key];
            if (APP_SETTING_BOOLEANS.includes(key)) {
                settings[key] = typeof source[key] === 'boolean' ? source[key] : fallback;
                continue;
            }
            const value = Number(source[key]);
            settings[key] = APP_SETTING_CHOICES[key].includes(value) ? value : fallback;
        }
        return settings;
    }

    function getAppSettings() {
        return normalizeAppSettings(readValue(KEYS.appSettings, null));
    }

    function setAppSettings(partial) {
        const next = normalizeAppSettings({
            ...getAppSettings(),
            ...(isPlainObject(partial) ? partial : {})
        });
        writeValue(KEYS.appSettings, next);
        return next;
    }

    let settingsSyncStarted = false;

    /** 把渲染进程持有的全局设置推送给主进程（缓存/更新/日志由主进程执行） */
    function syncAppSettingsToMain() {
        const box = global.moebox;
        if (settingsSyncStarted || !box || typeof box.applyAppSettings !== 'function') return;
        settingsSyncStarted = true;
        Promise.resolve(box.applyAppSettings(getAppSettings())).catch((error) => {
            console.warn('[Store] 推送全局设置到主进程失败:', error);
        });
    }

    /** 页面初始化前必须等待存储加载完成（utils.onReady 已统一等待） */
    function ready() {
        const base = global.Storage ? global.Storage.ready() : Promise.resolve();
        return base.then(() => {
            syncAppSettingsToMain();
        });
    }

    /* ======================== 收藏 ======================== */

    function getFavoriteVids() {
        const vids = readValue(KEYS.favoriteVids, []);
        return Array.isArray(vids) ? vids : [];
    }

    function setFavoriteVids(vids) {
        writeValue(KEYS.favoriteVids, [...new Set(Array.isArray(vids) ? vids : [])]);
    }

    function addFavoriteVid(vid) {
        const favoriteVids = getFavoriteVids();
        favoriteVids.push(vid);
        setFavoriteVids(favoriteVids);
    }

    function delFavoriteVid(vid) {
        setFavoriteVids(getFavoriteVids().filter((id) => String(id) !== String(vid)));
    }

    function isFavoriteVid(vid) {
        return getFavoriteVids().some((id) => String(id) === String(vid));
    }

    /* ======================== 观看历史 / 进度 ======================== */

    /**
     * 生成剧集稳定 key：优先用剧集名，其次 URL，最后退回播放下标。
     * 这样源站剧集增删/重排后，进度仍能命中同一集。
     */
    function makeEpisodeKey(episodeName, episodeUrl, playIndex) {
        if (episodeName) return `n:${String(episodeName).trim()}`;
        if (episodeUrl) return `u:${String(episodeUrl)}`;
        if (playIndex !== undefined && playIndex !== null && playIndex !== '') {
            return `i:${String(playIndex)}`;
        }
        return '';
    }

    function readHistoryObjectsRaw() {
        const historyObjects = readValue(KEYS.historyObjects, { maxIndex: 0, vids: {} });
        if (!isPlainObject(historyObjects)) {
            return { maxIndex: 0, vids: {} };
        }
        if (!isPlainObject(historyObjects.vids)) {
            historyObjects.vids = {};
        }
        return historyObjects;
    }

    function readHistoryProgressRaw() {
        const progress = readValue(KEYS.historyProgress, {});
        return isPlainObject(progress) ? progress : {};
    }

    /**
     * 归一化 maxIndex：非法或小于现有最大 index 时，按现有记录重新推导。
     * 避免本地数据被改坏后新增历史与原记录下标冲突。
     */
    function normalizeMaxIndex(historyObjects) {
        let derived = 0;
        Object.values(historyObjects.vids).forEach((item) => {
            if (!isPlainObject(item)) return;
            const index = Number(item.index);
            if (Number.isFinite(index) && index >= derived) {
                derived = Math.floor(index) + 1;
            }
        });

        const current = Number(historyObjects.maxIndex);
        if (!Number.isFinite(current) || current < derived) {
            historyObjects.maxIndex = derived;
        } else {
            historyObjects.maxIndex = Math.floor(current);
        }
        return historyObjects.maxIndex;
    }

    /**
     * 将旧版本嵌套在 historyObjects.vids[vid].progress 中的数据迁移到独立 key。
     * 迁移后删除旧字段，后续读取不再产生写入。
     */
    function migrateLegacyProgress() {
        const historyObjects = readHistoryObjectsRaw();
        const progressStore = readHistoryProgressRaw();
        let historyChanged = false;
        let progressChanged = false;

        Object.keys(historyObjects.vids).forEach((vid) => {
            const entry = historyObjects.vids[vid];
            if (!isPlainObject(entry) || !isPlainObject(entry.progress)) return;

            if (!isPlainObject(progressStore[vid])) progressStore[vid] = {};
            Object.keys(entry.progress).forEach((site) => {
                const legacyBySite = entry.progress[site];
                if (!isPlainObject(legacyBySite)) return;
                if (!isPlainObject(progressStore[vid][site])) progressStore[vid][site] = {};

                Object.keys(legacyBySite).forEach((key) => {
                    if (!isPlainObject(progressStore[vid][site][key])) {
                        progressStore[vid][site][key] = legacyBySite[key];
                        progressChanged = true;
                    }
                });
            });

            delete entry.progress;
            historyChanged = true;
        });

        normalizeMaxIndex(historyObjects);
        if (progressChanged) writeValue(KEYS.historyProgress, progressStore);
        if (historyChanged) writeValue(KEYS.historyObjects, historyObjects);

        return { historyObjects, progressStore };
    }

    function readState() {
        return migrateLegacyProgress();
    }

    function getHistoryObjects() {
        return readState().historyObjects;
    }

    function setHistoryObjects(historyObjects) {
        if (!isPlainObject(historyObjects)) return;
        historyObjects.vids = isPlainObject(historyObjects.vids) ? historyObjects.vids : {};
        normalizeMaxIndex(historyObjects);
        writeValue(KEYS.historyObjects, historyObjects);
    }

    function setHistoryProgressStore(progressStore) {
        if (!isPlainObject(progressStore)) return;
        writeValue(KEYS.historyProgress, progressStore);
    }

    /** 立即按当前设置裁剪历史（设置页调小保留条数时调用） */
    function enforceHistoryLimit() {
        const { historyObjects, progressStore } = readState();
        if (!pruneHistoryEntries(historyObjects, progressStore)) return false;
        setHistoryObjects(historyObjects);
        setHistoryProgressStore(progressStore);
        return true;
    }

    /** 删除超出上限的最旧历史记录（同时清理对应进度），上限由设置页控制 */
    function pruneHistoryEntries(historyObjects, progressStore) {
        const limit = getAppSettings().historyMaxEntries;
        const entries = Object.entries(historyObjects.vids)
            .filter(([, item]) => isPlainObject(item))
            .map(([vid, item]) => ({ vid, index: Number(item.index) || 0 }))
            .sort((a, b) => b.index - a.index);

        if (entries.length <= limit) return false;

        entries.slice(limit).forEach(({ vid }) => {
            delete historyObjects.vids[vid];
            delete progressStore[vid];
        });
        console.warn(`[Store] 观看历史超过 ${limit} 条，已清理最旧记录`);
        return true;
    }

    /** 兼容旧版本的进度查找：稳定 key -> 播放下标 -> 名称/URL 匹配 */
    function findProgressInSite(bySite, playIndex, episodeName, episodeUrl) {
        if (!isPlainObject(bySite)) return null;

        const key = makeEpisodeKey(episodeName, episodeUrl, playIndex);
        if (key && isPlainObject(bySite[key])) {
            return { key, progress: bySite[key] };
        }

        if (playIndex !== undefined && playIndex !== null && playIndex !== '') {
            const legacyKey = String(playIndex);
            if (isPlainObject(bySite[legacyKey])) {
                return { key: legacyKey, progress: bySite[legacyKey] };
            }
        }

        for (const entryKey of Object.keys(bySite)) {
            const item = bySite[entryKey];
            if (!isPlainObject(item)) continue;
            if (episodeName && item.name === episodeName) {
                return { key: entryKey, progress: item };
            }
            if (episodeUrl && item.url === episodeUrl) {
                return { key: entryKey, progress: item };
            }
        }
        return null;
    }

    function findProgressEntry(progressStore, vid, site, playIndex, episodeName, episodeUrl) {
        const bySite = progressStore[vid] && progressStore[vid][site];
        return findProgressInSite(bySite, playIndex, episodeName, episodeUrl);
    }

    /**
     * 创建一份「当前 vid + 站点」的进度解析器。
     * 只读取一次内存存储，适合详情页/播放页一次渲染大量剧集时逐集查询。
     * @param {string|number} vid
     * @param {string} site
     * @returns {(playIndex: string|number, episodeName?: string, episodeUrl?: string) => object|null}
     */
    function createHistoryProgressResolver(vid, site) {
        if (vid === undefined || vid === null || !site) {
            return () => null;
        }
        const { progressStore } = readState();
        const bySite = progressStore[String(vid)] && progressStore[String(vid)][site];
        return (playIndex, episodeName, episodeUrl) => {
            const found = findProgressInSite(bySite, playIndex, episodeName, episodeUrl);
            return found ? normalizeProgress(found.progress) : null;
        };
    }

    function normalizeProgress(progress) {
        if (!isPlainObject(progress)) return null;
        const time = Number(progress.time);
        const duration = Number(progress.duration);
        if (!Number.isFinite(time) || !Number.isFinite(duration) || duration <= 0) return null;
        return {
            time: Math.max(0, Math.min(time, duration)),
            duration,
            completed: Boolean(progress.completed)
        };
    }

    function addHistoryObject(vid, site, playIndex, episode = {}) {
        if (vid === undefined || vid === null) return;

        const { historyObjects, progressStore } = readState();
        const key = String(vid);
        const existing = historyObjects.vids[key];

        historyObjects.vids[key] = {
            ...(isPlainObject(existing) ? existing : {}),
            index: historyObjects.maxIndex,
            site,
            playIndex,
            episodeName: episode.name || '',
            episodeUrl: episode.url || '',
            updatedAt: Date.now()
        };
        historyObjects.maxIndex++;
        normalizeMaxIndex(historyObjects);

        const pruned = pruneHistoryEntries(historyObjects, progressStore);
        setHistoryObjects(historyObjects);
        if (pruned) setHistoryProgressStore(progressStore);
    }

    /**
     * 读取某一集的播放进度。
     * @param {{vid: string|number, site: string, playIndex?: string|number,
     *          episodeName?: string, episodeUrl?: string}} context
     * @returns {{time: number, duration: number, completed: boolean}|null}
     */
    function getHistoryProgress(context = {}) {
        const { vid, site, playIndex, episodeName, episodeUrl } = context;
        if (vid === undefined || vid === null || !site) return null;

        const { progressStore } = readState();
        const found = findProgressEntry(
            progressStore,
            String(vid),
            site,
            playIndex,
            episodeName,
            episodeUrl
        );
        return found ? normalizeProgress(found.progress) : null;
    }

    function removeProgressEntry(progressStore, vid, site, playIndex, episodeName, episodeUrl) {
        const byVid = progressStore[vid];
        const bySite = byVid && byVid[site];
        if (!isPlainObject(bySite)) return false;

        let changed = false;
        const key = makeEpisodeKey(episodeName, episodeUrl, playIndex);
        [key, playIndex !== undefined && playIndex !== null ? String(playIndex) : '']
            .filter(Boolean)
            .forEach((candidate) => {
                if (isPlainObject(bySite[candidate])) {
                    delete bySite[candidate];
                    changed = true;
                }
            });

        if (Object.keys(bySite).length === 0) delete byVid[site];
        if (Object.keys(byVid).length === 0) delete progressStore[vid];
        return changed;
    }

    /**
     * 保存某一集的播放进度（只重写 historyProgress，不动历史顺序）。
     * @param {{vid: string|number, site: string, playIndex?: string|number,
     *          episodeName?: string, episodeUrl?: string,
     *          time: number, duration: number, completed?: boolean}} context
     * @returns {boolean} - 是否成功保存
     */
    function updateHistoryProgress(context = {}) {
        const { vid, site, playIndex, episodeName, episodeUrl, time, duration, completed = false } = context;
        if (vid === undefined || vid === null || !site) return false;

        const currentTime = Number(time);
        const totalDuration = Number(duration);
        if (!Number.isFinite(currentTime) || !Number.isFinite(totalDuration) || totalDuration <= 0) {
            return false;
        }

        const { historyObjects, progressStore } = readState();
        const vidKey = String(vid);
        if (!isPlainObject(historyObjects.vids[vidKey])) return false;

        const key = makeEpisodeKey(episodeName, episodeUrl, playIndex);
        if (!key) return false;
        if (!isPlainObject(progressStore[vidKey])) progressStore[vidKey] = {};
        if (!isPlainObject(progressStore[vidKey][site])) progressStore[vidKey][site] = {};

        const bySite = progressStore[vidKey][site];
        const normalizedTime = Math.round(Math.max(0, Math.min(currentTime, totalDuration)));
        const normalizedDuration = Math.round(totalDuration);
        const nextCompleted = Boolean(completed);

        const old = bySite[key];
        if (isPlainObject(old) &&
            Number(old.time) === normalizedTime &&
            Number(old.duration) === normalizedDuration &&
            Boolean(old.completed) === nextCompleted) {
            return true;
        }

        bySite[key] = {
            time: normalizedTime,
            duration: normalizedDuration,
            completed: nextCompleted,
            playIndex: playIndex === undefined || playIndex === null ? null : String(playIndex),
            name: episodeName || '',
            url: episodeUrl || '',
            updatedAt: Date.now()
        };

        // 旧版本以播放下标为 key，迁移后删除，避免同一集出现两份进度
        const legacyKey = playIndex === undefined || playIndex === null ? '' : String(playIndex);
        if (legacyKey && legacyKey !== key && isPlainObject(bySite[legacyKey])) {
            const legacy = bySite[legacyKey];
            const sameEpisode = !legacy.name ||
                (episodeName && legacy.name === episodeName) ||
                (episodeUrl && legacy.url === episodeUrl);
            if (sameEpisode) delete bySite[legacyKey];
        }

        // 进度不再做「每部影视最多 N 集」限制，完整保留用户看过的每一集
        writeValue(KEYS.historyProgress, progressStore);
        return true;
    }

    /** 清除某一集的进度（用于「从头播放」） */
    function clearHistoryProgress(context = {}) {
        const { vid, site, playIndex, episodeName, episodeUrl } = context;
        if (vid === undefined || vid === null || !site) return false;

        const { progressStore } = readState();
        const changed = removeProgressEntry(
            progressStore,
            String(vid),
            site,
            playIndex,
            episodeName,
            episodeUrl
        );
        if (changed) setHistoryProgressStore(progressStore);
        return changed;
    }

    function getHistoryObject(vid) {
        if (vid === undefined || vid === null) return null;
        const { historyObjects } = readState();
        const entry = historyObjects.vids[String(vid)];
        return isPlainObject(entry) ? entry : null;
    }

    function removeHistoryObjects(vids) {
        if (!Array.isArray(vids) || vids.length === 0) return;
        const keys = new Set(vids.map(String));
        const { historyObjects, progressStore } = readState();
        let historyChanged = false;
        let progressChanged = false;

        keys.forEach((vid) => {
            if (Object.prototype.hasOwnProperty.call(historyObjects.vids, vid)) {
                delete historyObjects.vids[vid];
                historyChanged = true;
            }
            if (Object.prototype.hasOwnProperty.call(progressStore, vid)) {
                delete progressStore[vid];
                progressChanged = true;
            }
        });

        if (historyChanged) setHistoryObjects(historyObjects);
        if (progressChanged) setHistoryProgressStore(progressStore);
    }

    function clearHistoryObjects() {
        removeValue(KEYS.historyObjects);
        removeValue(KEYS.historyProgress);
    }

    function getHistoryObjectsList() {
        const { historyObjects, progressStore } = readState();
        const list = [];
        for (const vid of Object.keys(historyObjects.vids)) {
            const item = historyObjects.vids[vid];
            if (!isPlainObject(item)) continue;

            const found = findProgressEntry(
                progressStore,
                vid,
                item.site,
                item.playIndex,
                item.episodeName,
                item.episodeUrl
            );
            const progress = found ? normalizeProgress(found.progress) : null;
            const updatedAt = found && Number(found.progress.updatedAt)
                ? Number(found.progress.updatedAt)
                : (Number(item.updatedAt) || 0);

            list.push({
                vid,
                site: item.site,
                playIndex: item.playIndex,
                episodeName: item.episodeName || (found && found.progress.name) || '',
                episodeUrl: item.episodeUrl || (found && found.progress.url) || '',
                index: item.index,
                updatedAt,
                time: progress ? progress.time : 0,
                duration: progress ? progress.duration : 0,
                completed: Boolean(progress && progress.completed)
            });
        }
        list.sort((a, b) => (Number(b.index) || 0) - (Number(a.index) || 0));
        return list;
    }

    /* ======================== 目录筛选条件 ======================== */

    /** 已确认的目录筛选条件；未保存或数据非法时返回 null */
    function getCatalogFilter() {
        const filter = readValue(KEYS.catalogFilter, null);
        if (!isPlainObject(filter)) {
            return null;
        }
        return filter;
    }

    function setCatalogFilter(filter) {
        if (!isPlainObject(filter)) {
            return;
        }
        writeValue(KEYS.catalogFilter, filter);
    }

    function clearCatalogFilter() {
        removeValue(KEYS.catalogFilter);
    }

    /** 目录页浏览位置：{ vid, page }，用于从详情页返回时恢复焦点 */
    function getCatalogPosition() {
        const position = readValue(KEYS.catalogPosition, null);
        if (!isPlainObject(position)) return null;
        const page = Number(position.page);
        if (!position.vid || !Number.isFinite(page) || page < 1) return null;
        return { vid: String(position.vid), page: Math.floor(page) };
    }

    function setCatalogPosition(position) {
        if (!position || !position.vid) return;
        const page = Math.max(1, Math.floor(Number(position.page) || 1));
        writeValue(KEYS.catalogPosition, { vid: String(position.vid), page });
    }

    function clearCatalogPosition() {
        removeValue(KEYS.catalogPosition);
    }

    /* ======================== 当前播放上下文 ======================== */

    function getCurrentVid() {
        return readValue(KEYS.currentVid, null);
    }

    function setCurrentVid(vid) {
        writeValue(KEYS.currentVid, String(vid));
    }

    function getCurrentSite() {
        return readValue(KEYS.currentSite, null);
    }

    function setCurrentSite(site) {
        if (site === undefined || site === null || site === '') {
            removeValue(KEYS.currentSite);
            return;
        }
        writeValue(KEYS.currentSite, String(site));
    }

    function getCurrentPlayIndex() {
        return readValue(KEYS.currentPlayIndex, null);
    }

    function setCurrentPlayIndex(index) {
        if (index === undefined || index === null || index === '') {
            removeValue(KEYS.currentPlayIndex);
            return;
        }
        writeValue(KEYS.currentPlayIndex, String(index));
    }

    function getCurrentEpisodeName() {
        return readValue(KEYS.currentEpisodeName, '') || '';
    }

    function setCurrentEpisodeName(name) {
        if (!name) {
            removeValue(KEYS.currentEpisodeName);
            return;
        }
        writeValue(KEYS.currentEpisodeName, String(name));
    }

    function getCurrentEpisodeUrl() {
        return readValue(KEYS.currentEpisodeUrl, '') || '';
    }

    function setCurrentEpisodeUrl(url) {
        if (!url) {
            removeValue(KEYS.currentEpisodeUrl);
            return;
        }
        writeValue(KEYS.currentEpisodeUrl, String(url));
    }

    /** 详情页 → 播放页传递的当前 m3u8 地址（不参与历史迁移） */
    function getPlayingUrl() {
        return readValue(KEYS.playingUrl, '') || '';
    }

    function setPlayingUrl(url) {
        if (!url) {
            removeValue(KEYS.playingUrl);
            return;
        }
        writeValue(KEYS.playingUrl, String(url));
    }

    /** 一次性标记：本次进入播放页是否强制从头播放 */
    function setPlayFromStart(flag) {
        if (flag) {
            writeValue(KEYS.playFromStart, true);
        } else {
            removeValue(KEYS.playFromStart);
        }
    }

    function consumePlayFromStart() {
        const flag = readValue(KEYS.playFromStart, false);
        removeValue(KEYS.playFromStart);
        return flag === true || flag === '1';
    }

    /* ======================== 播放设置 ======================== */

    function getPlaybackSettings() {
        const raw = readValue(KEYS.playbackSettings, {});
        const volume = Number(raw && raw.volume);
        const rate = Number(raw && raw.playbackRate);
        const ratio = Number(raw && raw.completedRatio);
        const seekStep = Number(raw && raw.seekStep);
        return {
            volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : DEFAULT_PLAYBACK_SETTINGS.volume,
            playbackRate: Number.isFinite(rate) && rate >= 0.25 && rate <= 4
                ? rate
                : DEFAULT_PLAYBACK_SETTINGS.playbackRate,
            autoNext: raw && typeof raw.autoNext === 'boolean'
                ? raw.autoNext
                : DEFAULT_PLAYBACK_SETTINGS.autoNext,
            completedRatio: Number.isFinite(ratio) && ratio >= 0.5 && ratio <= 1
                ? ratio
                : DEFAULT_PLAYBACK_SETTINGS.completedRatio,
            seekStep: SEEK_STEPS.includes(seekStep) ? seekStep : DEFAULT_PLAYBACK_SETTINGS.seekStep
        };
    }

    function setPlaybackSettings(partial) {
        const next = {
            ...getPlaybackSettings(),
            ...(isPlainObject(partial) ? partial : {})
        };
        const volume = Number(next.volume);
        const rate = Number(next.playbackRate);
        const ratio = Number(next.completedRatio);
        const seekStep = Number(next.seekStep);
        writeValue(KEYS.playbackSettings, {
            volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : DEFAULT_PLAYBACK_SETTINGS.volume,
            playbackRate: Number.isFinite(rate) && rate >= 0.25 && rate <= 4
                ? rate
                : DEFAULT_PLAYBACK_SETTINGS.playbackRate,
            autoNext: Boolean(next.autoNext),
            completedRatio: Number.isFinite(ratio) && ratio >= 0.5 && ratio <= 1
                ? ratio
                : DEFAULT_PLAYBACK_SETTINGS.completedRatio,
            seekStep: SEEK_STEPS.includes(seekStep) ? seekStep : DEFAULT_PLAYBACK_SETTINGS.seekStep
        });
    }

    /* ======================== 推荐页状态 ======================== */

    function getRecommendState() {
        const state = readValue(KEYS.recommendState, null);
        if (!isPlainObject(state) || !Array.isArray(state.vids)) return null;
        return {
            vids: state.vids,
            reasons: Array.isArray(state.reasons) ? state.reasons.filter(Boolean) : [],
            fallback: Boolean(state.fallback),
            fallbackReason: typeof state.fallbackReason === 'string' ? state.fallbackReason : '',
            focusVid: state.focusVid === undefined || state.focusVid === null ? '' : state.focusVid
        };
    }

    function setRecommendState(state) {
        if (!isPlainObject(state) || !Array.isArray(state.vids)) return;
        writeValue(KEYS.recommendState, {
            vids: state.vids,
            reasons: Array.isArray(state.reasons) ? state.reasons.filter(Boolean) : [],
            fallback: Boolean(state.fallback),
            fallbackReason: typeof state.fallbackReason === 'string' ? state.fallbackReason : '',
            focusVid: state.focusVid === undefined || state.focusVid === null ? '' : state.focusVid
        });
    }

    function setRecommendRestorePending(flag) {
        if (flag) {
            writeValue(KEYS.recommendRestorePending, true);
        } else {
            removeValue(KEYS.recommendRestorePending);
        }
    }

    function consumeRecommendRestorePending() {
        const pending = readValue(KEYS.recommendRestorePending, false);
        removeValue(KEYS.recommendRestorePending);
        return pending === true || pending === '1';
    }

    global.Store = {
        KEYS,
        ready,
        getAppSettings,
        setAppSettings,
        syncAppSettingsToMain,
        getFavoriteVids,
        setFavoriteVids,
        addFavoriteVid,
        delFavoriteVid,
        isFavoriteVid,
        getHistoryObjects,
        setHistoryObjects,
        addHistoryObject,
        getHistoryProgress,
        createHistoryProgressResolver,
        updateHistoryProgress,
        clearHistoryProgress,
        getHistoryObject,
        getHistoryObjectsList,
        removeHistoryObjects,
        clearHistoryObjects,
        enforceHistoryLimit,
        getCurrentVid,
        setCurrentVid,
        getCurrentSite,
        setCurrentSite,
        getCurrentPlayIndex,
        setCurrentPlayIndex,
        getCurrentEpisodeName,
        setCurrentEpisodeName,
        getCurrentEpisodeUrl,
        setCurrentEpisodeUrl,
        getPlayingUrl,
        setPlayingUrl,
        setPlayFromStart,
        consumePlayFromStart,
        getPlaybackSettings,
        setPlaybackSettings,
        getRecommendState,
        setRecommendState,
        setRecommendRestorePending,
        consumeRecommendRestorePending,
        getCatalogFilter,
        setCatalogFilter,
        clearCatalogFilter,
        getCatalogPosition,
        setCatalogPosition,
        clearCatalogPosition
    };
})(window);
