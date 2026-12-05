/**
 * init.js - 应用初始化逻辑
 *
 * 职责：用户目录准备、数据库准备（首次运行流式解压 media.db.xz）、
 * 更新线程与更新调度、退出前的资源清理。
 * 窗口创建与页面加载由 main.js 负责，IPC 绑定由 ipc.js 负责。
 */
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { Worker } = require('node:worker_threads');
const log = require('./core/log.js');
const { getProjectRoot } = require('./core/rootpath.js');
const { nowDateTimeStr, computeUpdateSchedule } = require('./core/schedule.js');
const config = require('./config.js');
const { openDatabase, closeDatabase, getLastUpdateTime } = require('./db/sql.js');

let updateWorker = null;
let updateStartTimer = null;
let decompressWorker = null;

/** 运行时更新设置（启动时由 settings.json 快照注入，渲染进程推送后校正） */
const updateSettings = {
    autoUpdate: true,
    updateHours: config.UPDATE_HOURS,
    updateMaxRetries: config.UPDATE_MAX_RETRIES,
    logRetainDays: config.LOG_RETAIN_DAYS
};

/**
 * 应用根目录：开发环境为项目根目录，打包后为 process.resourcesPath
 */
function getAppRoot() {
    return app.isPackaged ? process.resourcesPath : getProjectRoot();
}

/**
 * 用户数据目录
 */
function userDataPath() {
    return app.getPath('userData');
}

/**
 * 数据库压缩包路径：
 *  - 开发环境：项目根目录；
 *  - 打包后：可执行文件所在目录（媒体库不随安装包分发，由用户放在程序旁边）。
 */
function getDatabaseSourcePath() {
    const baseDir = app.isPackaged ? path.dirname(app.getPath('exe')) : getProjectRoot();
    return path.join(baseDir, config.DB_XZ_FILE_NAME);
}

/**
 * 用户缓存目录（OS 级缓存目录，Electron 42 已移除 app.getPath('cache')）
 */
function userCacheDir() {
    if (process.platform === 'win32') {
        return process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local');
    }
    if (process.platform === 'darwin') {
        return path.join(app.getPath('home'), 'Library', 'Caches');
    }
    return process.env.XDG_CACHE_HOME || path.join(app.getPath('home'), '.cache');
}

/**
 * 确保用户数据目录结构存在
 */
function ensureUserDataDirs() {
    for (const dir of [
        config.dbDir(userDataPath()),
        config.logsDir(userDataPath()),
        config.tmpDir(userDataPath()),
        config.posterDir(userCacheDir()),
        config.streamCacheDir(userCacheDir())
    ]) {
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
    }
}

/**
 * 若目标文件不存在，则从源路径复制
 */
function copyIfMissing(sourcePath, destPath, label) {
    if (fs.existsSync(destPath)) {
        log.info('app', `使用已存在的${label}：${destPath}`);
        return;
    }
    if (!fs.existsSync(sourcePath)) {
        log.warn('app', `${label}源文件不存在：${sourcePath}`);
        return;
    }
    fs.copyFileSync(sourcePath, destPath);
    log.info('app', `${label}已从 ${sourcePath} 复制到 ${destPath}`);
}

/**
 * 初始化运行环境：目录、日志、静态配置复制。
 * 必须在创建窗口/页面加载前调用。
 */
function initializeEnvironment(logRetainDays = config.LOG_RETAIN_DAYS) {
    ensureUserDataDirs();
    log.init(config.logsDir(userDataPath()), config.LOG_PREFIX_MAIN, logRetainDays);
    log.info('app', `当前主进程根路径：${getAppRoot()}`);
    log.info('app', `当前用户数据路径：${userDataPath()}`);

    copyIfMissing(
        path.join(getAppRoot(), config.UPDATE_PREFIX_FILE),
        config.updatePrefixFilePath(userDataPath()),
        '更新前缀文件'
    );

}

/**
 * 数据库文件是否已存在（已解压过）
 */
function hasDatabase() {
    return fs.existsSync(config.dbFilePath(userDataPath()));
}

/**
 * 在 worker 线程中执行解压；WASM 解码不阻塞主进程事件循环。
 * @param {string} sourcePath
 * @param {string} destPath
 * @returns {Promise<void>}
 */
function decompressInWorker(sourcePath, destPath) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(path.join(__dirname, 'worker/decompress-worker.js'), {
            workerData: { sourcePath, destPath }
        });
        decompressWorker = worker;

        let settled = false;
        const finish = (error) => {
            if (settled) return;
            settled = true;
            decompressWorker = null;
            if (error) {
                reject(error);
            } else {
                resolve();
            }
        };

        worker.on('message', (msg) => {
            if (msg && msg.type === 'done') {
                finish(null);
            } else {
                finish(new Error((msg && msg.message) || '解压线程返回未知错误'));
            }
        });
        worker.on('error', (err) => finish(err));
        worker.on('exit', (code) => {
            if (!settled) {
                finish(new Error(`解压线程异常退出，退出码: ${code}`));
            }
        });
    });
}

/**
 * 首次运行将 media.db.xz 流式解压到用户数据目录，并打开数据库连接。
 * @returns {Promise<string>} 数据库文件路径
 */
async function prepareDatabase() {
    const sourcePath = getDatabaseSourcePath();
    const destPath = config.dbFilePath(userDataPath());

    if (fs.existsSync(destPath)) {
        log.info('app', `使用已存在的数据库：${destPath}`);
    } else {
        if (!fs.existsSync(sourcePath)) {
            throw new Error(`初始数据库压缩包不存在: ${sourcePath}，请将 ${config.DB_XZ_FILE_NAME} 放到程序所在目录`);
        }

        // 清理上次异常退出（如强杀）残留的临时文件
        fs.rmSync(`${destPath}.tmp`, { force: true });
        log.info('app', `首次运行，开始解压数据库：${sourcePath} -> ${destPath}`);
        const startedAt = Date.now();
        try {
            await decompressInWorker(sourcePath, destPath);
        } catch (error) {
            throw new Error(`数据库解压失败: ${sourcePath} -> ${destPath}, ${error.message}`);
        }
        log.info('app', `数据库解压完成，耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
    }

    log.info('db', `初始化数据库 ${destPath}`);
    openDatabase(destPath);
    log.info('db', '数据库初始化完成');
    return destPath;
}

/**
 * 启动更新线程
 */
function startUpdateWorker() {
    if (updateWorker) return;

    const workerData = config.buildWorkerData({
        dbFilePath: config.dbFilePath(userDataPath()),
        logsDir: config.logsDir(userDataPath()),
        updatePrefixFilePath: config.updatePrefixFilePath(userDataPath()),
        updateHours: updateSettings.updateHours,
        maxRetries: updateSettings.updateMaxRetries,
        logRetainDays: updateSettings.logRetainDays
    });

    const worker = new Worker(path.join(__dirname, 'worker', 'update-worker.js'), { workerData });
    updateWorker = worker;

    worker.on('message', (msg) => {
        if (msg && msg.type === 'done') {
            if (msg.success) {
                log.info('update', `更新线程完成: ${JSON.stringify(msg.summary)}`);
            } else {
                log.warn('update', `更新线程结束但未成功: ${JSON.stringify(msg)}`);
            }
            stopUpdateWorker();
        }
    });

    worker.on('error', (err) => {
        log.error('update', `更新线程异常: ${err.message}`);
        updateWorker = null;
    });

    worker.on('exit', (code) => {
        log.info('update', `更新线程已退出，退出码: ${code}`);
        updateWorker = null;
    });
}

/**
 * 停止更新线程：先发送 stop 指令让其清理，超时后强制 terminate。
 * 返回 Promise，在更新线程退出后 resolve，供退出流程等待其释放数据库连接。
 */
async function stopUpdateWorker() {
    if (!updateWorker) return;
    const worker = updateWorker;
    updateWorker = null;

    try {
        worker.postMessage({ type: 'stop' });
    } catch (e) {
        return;
    }

    await new Promise((resolve) => {
        let settled = false;

        function done() {
            if (settled) return;
            settled = true;
            clearTimeout(killTimer);
            resolve();
        }

        const killTimer = setTimeout(() => {
            try {
                worker.terminate().catch(() => {}).finally(done);
            } catch (e) {
                done();
            }
        }, 3000);
        if (killTimer.unref) killTimer.unref();

        worker.once('exit', done);
    });
}

/**
 * 从数据库 t_info.time 获取上次更新时间；
 * 空库或 time 全为空时，按 INITIAL_BACKFILL_DAYS 生成兜底时间。
 */
function getInitialLastUpdateTime() {
    const lastUpdateTime = getLastUpdateTime();
    if (lastUpdateTime) {
        return lastUpdateTime;
    }

    const fallbackTime = nowDateTimeStr(new Date(Date.now() - config.INITIAL_BACKFILL_DAYS * 24 * 60 * 60 * 1000));
    log.info('update', `数据库中无有效更新时间，使用回填兜底 ${fallbackTime}（最近 ${config.INITIAL_BACKFILL_DAYS} 天）`);
    return fallbackTime;
}

/**
 * 合并设置到更新调度参数（只更新合法值，不触发调度）
 * @param {object} settings
 */
function configureUpdateSettings(settings = {}) {
    if (typeof settings.autoUpdate === 'boolean') {
        updateSettings.autoUpdate = settings.autoUpdate;
    }
    const hours = Number(settings.updateHours);
    if ([6, 12, 24].includes(hours)) {
        updateSettings.updateHours = hours;
    }
    const retries = Number(settings.updateMaxRetries);
    if ([3, 5, 10].includes(retries)) {
        updateSettings.updateMaxRetries = retries;
    }
    const retainDays = Number(settings.logRetainDays);
    if (Number.isFinite(retainDays) && retainDays > 0) {
        updateSettings.logRetainDays = Math.floor(retainDays);
    }
}

/**
 * 应用运行时更新设置：关闭自动更新会取消已排期的定时器，重新开启会立即重排。
 * 正在运行的更新线程不会被强制中断。
 * @param {object} settings
 */
function applyUpdateSettings(settings = {}) {
    configureUpdateSettings(settings);
    if (updateStartTimer) {
        clearTimeout(updateStartTimer);
        updateStartTimer = null;
    }
    if (!updateSettings.autoUpdate) {
        log.info('update', '自动更新已关闭，取消后续更新调度');
        return;
    }
    if (updateWorker) return;
    initUpdateScheduler();
}

/**
 * 立即检查更新（设置页按钮）：取消排期并立刻启动更新线程
 * @returns {{started: boolean, reason?: string}}
 */
function checkUpdateNow() {
    if (updateWorker) {
        return { started: false, reason: 'running' };
    }
    if (updateStartTimer) {
        clearTimeout(updateStartTimer);
        updateStartTimer = null;
    }
    log.info('update', '用户手动触发立即检查更新');
    startUpdateWorker();
    return { started: true };
}

/**
 * 初始化更新调度：
 *  - 已到可更新时间 → 立即启动更新线程；
 *  - 否则定时到下次可更新时间再启动更新线程。
 */
function initUpdateScheduler() {
    if (!updateSettings.autoUpdate) return;
    if (updateStartTimer || updateWorker) return;

    const lastUpdateTime = getInitialLastUpdateTime();
    const now = new Date();
    const schedule = computeUpdateSchedule(lastUpdateTime, now, updateSettings.updateHours);

    if (schedule.due) {
        log.info('update', '已到可更新时间，立即启动更新线程');
        startUpdateWorker();
        return;
    }

    const delayMs = Math.max(0, schedule.nextRunAt - now.getTime());
    log.info('update', `距下次可更新时间约 ${(delayMs / 3600000).toFixed(1)} 小时（${Math.round(delayMs / 60000)} 分钟），届时启动更新线程`);
    updateStartTimer = setTimeout(() => {
        updateStartTimer = null;
        startUpdateWorker();
    }, delayMs);
}

/**
 * 退出前清理：清除更新定时器、停止并等待更新线程退出、关闭数据库连接。
 * 必须等 worker 先释放数据库连接，主进程再作为最后一个连接关闭，
 * 这样 WAL 模式下 SQLite 才会执行最终 checkpoint 并删除 -wal/-shm 文件。
 */
async function cleanup() {
    if (updateStartTimer) {
        clearTimeout(updateStartTimer);
        updateStartTimer = null;
    }
    if (decompressWorker) {
        const worker = decompressWorker;
        decompressWorker = null;
        await worker.terminate().catch(() => {});
        fs.rmSync(`${config.dbFilePath(userDataPath())}.tmp`, { force: true });
    }
    await stopUpdateWorker();
    closeDatabase();
}

module.exports = {
    getAppRoot,
    getDatabaseSourcePath,
    userDataPath,
    userCacheDir,
    initializeEnvironment,
    hasDatabase,
    prepareDatabase,
    configureUpdateSettings,
    applyUpdateSettings,
    checkUpdateNow,
    initUpdateScheduler,
    cleanup
};
