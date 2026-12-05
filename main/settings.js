/**
 * settings.js - 主进程启动设置快照
 *
 * 用户可编辑的设置在渲染进程（localforage）中，渲染进程启动后通过 IPC 推送；
 * 主进程只保存一份只读快照 settings.json，用于「窗口加载前」的启动参数：
 *   - 流媒体缓存目录/上限/开关
 *   - 更新调度（是否自动更新、检查周期、重试次数、日志保留天数）
 *
 * 快照不是用户编辑入口，渲染进程推送后会被校正并重写。
 */
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config.js');

const FILE_NAME = 'settings.json';
const MB = 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

const DEFAULTS = {
    streamCacheEnabled: config.STREAM_CACHE_MAX_MB > 0,
    streamCacheMaxMB: config.STREAM_CACHE_MAX_MB > 0 ? config.STREAM_CACHE_MAX_MB : 4096, // 0 = 无限
    streamCachePlaylistTtlDays: Math.round(config.STREAM_CACHE_PLAYLIST_TTL_MS / DAY_MS),
    autoUpdate: true,
    updateHours: 24,
    updateMaxRetries: config.UPDATE_MAX_RETRIES,
    historyMaxEntries: 2000,
    catalogPageSize: 30,
    logRetainDays: config.LOG_RETAIN_DAYS
};

const CHOICES = {
    streamCacheMaxMB: [1024, 2048, 4096, 8192, 16384, 32768, 65536, 0],
    streamCachePlaylistTtlDays: [1, 7, 30, 0],
    updateHours: [6, 12, 24],
    updateMaxRetries: [3, 5, 10],
    historyMaxEntries: [500, 1000, 2000, 5000],
    catalogPageSize: [20, 30, 50, 100],
    logRetainDays: [7, 30, 90, 180, 365]
};
const BOOLEANS = ['streamCacheEnabled', 'autoUpdate'];

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 把任意输入归一化为合法设置（非法值回落到默认值）
 */
function normalize(raw) {
    const source = isPlainObject(raw) ? raw : {};
    const settings = {};
    for (const key of Object.keys(DEFAULTS)) {
        if (BOOLEANS.includes(key)) {
            settings[key] = typeof source[key] === 'boolean' ? source[key] : DEFAULTS[key];
            continue;
        }
        const value = Number(source[key]);
        settings[key] = CHOICES[key].includes(value) ? value : DEFAULTS[key];
    }
    return settings;
}

function settingsFilePath(userDataDir) {
    return path.join(userDataDir, FILE_NAME);
}

/**
 * 读取启动快照；文件不存在或损坏时返回默认值
 */
function load(userDataDir) {
    const file = settingsFilePath(userDataDir);
    try {
        if (!fs.existsSync(file)) return normalize(DEFAULTS);
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        return normalize(raw);
    } catch (error) {
        console.warn(`[settings] 读取 ${file} 失败，使用默认设置: ${error.message}`);
        return normalize(DEFAULTS);
    }
}

/**
 * 保存启动快照（先写临时文件再 rename，避免写一半损坏）
 */
function save(userDataDir, raw) {
    const settings = normalize(raw);
    const file = settingsFilePath(userDataDir);
    const tmpFile = `${file}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmpFile, JSON.stringify(settings, null, 2), 'utf8');
    fs.renameSync(tmpFile, file);
    return settings;
}

/**
 * 构造 streamCache.init/updateLimits 参数
 * @param {object} settings
 * @param {string} dir
 */
function cacheOptions(settings, dir) {
    const next = normalize(settings);
    return {
        dir,
        enabled: next.streamCacheEnabled,
        maxBytes: next.streamCacheMaxMB * MB, // 0 = 无限
        maxEntryBytes: config.STREAM_CACHE_MAX_ENTRY_BYTES,
        playlistTtlMs: next.streamCachePlaylistTtlDays > 0
            ? next.streamCachePlaylistTtlDays * DAY_MS
            : 0
    };
}

module.exports = {
    DEFAULTS,
    FILE_NAME,
    normalize,
    load,
    save,
    cacheOptions
};
