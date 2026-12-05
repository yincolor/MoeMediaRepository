/**
 * config.js - 共享配置模块（纯 Node，不依赖 Electron）
 *
 * 集中管理常量与路径计算，供主进程与更新线程复用，避免两处配置不一致。
 */
const path = require('node:path');

const APP_NAME = 'MoeMediaRepository';

const DB_FILE_NAME = 'media.db';
const DB_XZ_FILE_NAME = 'media.db.xz';
const UPDATE_PREFIX_FILE = 'update_url_prefix';

/** 更新线程内的检测/重试间隔（毫秒） */
const UPDATE_INTERVAL_MS = 5 * 60 * 1000;
/** 距上次成功更新多久后可再次更新（小时） */
const UPDATE_HOURS = 23;
/** 更新请求超时时间（毫秒） */
const UPDATE_REQUEST_TIMEOUT_MS = 30000;
/** 更新失败后的最大重试次数（首次尝试不计入，共最多 1 + 10 次尝试） */
const UPDATE_MAX_RETRIES = 10;
/** 空库或 time 全为空时，回填最近多少天的增量数据（兜底） */
const INITIAL_BACKFILL_DAYS = 32;

/** 日志默认保留天数（设置页可调整） */
const LOG_RETAIN_DAYS = 365;

/** 流媒体缓存使用的自定义协议名（渲染进程把 hls.js 请求改写到它，主进程负责磁盘缓存） */
const STREAM_CACHE_SCHEME = 'moe-stream';
/** 流媒体缓存总上限（MB）的首次启动默认值，默认 4096；可用环境变量 MOE_STREAM_CACHE_MAX_MB 覆盖（0 表示首次启动默认关闭缓存，之后以设置页为准） */
const STREAM_CACHE_MAX_MB = envPositiveInt('MOE_STREAM_CACHE_MAX_MB') ?? 4096;
/** 流媒体缓存总上限（字节） */
const STREAM_CACHE_MAX_BYTES = STREAM_CACHE_MAX_MB * 1024 * 1024;
/** 单个缓存条目上限（字节），超过时只代理不落盘，避免整段大 MP4 占满缓存 */
const STREAM_CACHE_MAX_ENTRY_BYTES = 64 * 1024 * 1024;
/** VOD 播放列表缓存有效期（毫秒）：过期后重新回源，避免源站更新后一直使用旧列表 */
const STREAM_CACHE_PLAYLIST_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 读取非负整数环境变量
 * @param {string} name
 * @returns {number|null}
 */
function envPositiveInt(name) {
    const raw = process.env[name];
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const value = Number.parseInt(String(raw), 10);
    return Number.isFinite(value) && value >= 0 ? value : null;
}

/** 日志文件名前缀：主进程与更新线程分文件写日志，避免并发写同一文件 */
const LOG_PREFIX_MAIN = 'main';
const LOG_PREFIX_UPDATE = 'update';

function dbDir(userDataDir) {
    return path.join(userDataDir, 'db');
}

function dbFilePath(userDataDir) {
    return path.join(dbDir(userDataDir), DB_FILE_NAME);
}

function logsDir(userDataDir) {
    return path.join(userDataDir, 'logs');
}

function tmpDir(userDataDir) {
    return path.join(userDataDir, 'tmp');
}

function updatePrefixFilePath(userDataDir) {
    return path.join(userDataDir, UPDATE_PREFIX_FILE);
}

function posterDir(userCacheDir) {
    return path.join(userCacheDir, APP_NAME, 'poster');
}

function streamCacheDir(userCacheDir) {
    return path.join(userCacheDir, APP_NAME, 'stream');
}

/**
 * 构造更新线程的 workerData
 * @param {{dbFilePath: string, logsDir: string, updatePrefixFilePath: string,
 *          updateHours?: number, maxRetries?: number, logRetainDays?: number}} opts
 */
function buildWorkerData({
    dbFilePath: workerDbFilePath,
    logsDir: workerLogsDir,
    updatePrefixFilePath: workerPrefixFilePath,
    updateHours,
    maxRetries,
    logRetainDays
}) {
    return {
        dbFilePath: workerDbFilePath,
        logsDir: workerLogsDir,
        updatePrefixFilePath: workerPrefixFilePath,
        updateHours: updateHours ?? UPDATE_HOURS,
        retryIntervalMs: UPDATE_INTERVAL_MS,
        requestTimeoutMs: UPDATE_REQUEST_TIMEOUT_MS,
        maxRetries: maxRetries ?? UPDATE_MAX_RETRIES,
        initialBackfillDays: INITIAL_BACKFILL_DAYS,
        logRetainDays: logRetainDays ?? LOG_RETAIN_DAYS
    };
}

module.exports = {
    APP_NAME,
    DB_FILE_NAME,
    DB_XZ_FILE_NAME,
    UPDATE_PREFIX_FILE,
    UPDATE_INTERVAL_MS,
    UPDATE_HOURS,
    UPDATE_REQUEST_TIMEOUT_MS,
    UPDATE_MAX_RETRIES,
    INITIAL_BACKFILL_DAYS,
    LOG_RETAIN_DAYS,
    STREAM_CACHE_SCHEME,
    STREAM_CACHE_MAX_BYTES,
    STREAM_CACHE_MAX_ENTRY_BYTES,
    STREAM_CACHE_PLAYLIST_TTL_MS,
    LOG_PREFIX_MAIN,
    LOG_PREFIX_UPDATE,
    dbDir,
    dbFilePath,
    logsDir,
    tmpDir,
    updatePrefixFilePath,
    posterDir,
    streamCacheDir,
    buildWorkerData
};
