/**
 * ipc.js - 主进程 IPC 通道注册
 *
 * 只负责渲染进程请求的响应与页面导航状态，业务数据访问委托给 db / poster 模块。
 */
const path = require('node:path');
const fs = require('node:fs');
const { ipcMain } = require('electron');
const log = require('./core/log.js');
const config = require('./config.js');
const init = require('./init.js');
const settings = require('./settings.js');
const streamCache = require('./stream/cache.js');
const {
    getInfosByVidList,
    getPostersByVidList,
    deletePosterUrl,
    getPlaylistsByVidList,
    getVidsByFilter,
    getGroupNames,
    getRecentVids,
    getRecommendCandidates
} = require('./db/sql.js');
const { getCachedPosterFilePathListByVids, processMissingPosterFiles } = require('./poster/poster.js');

const pageHistory = [];
const PosterDownloadControllers = {};
let PosterDownloadTaskIndex = 0;

/**
 * 取消所有在途的海报下载任务
 */
function abortAllPosterDownloads() {
    for (const key in PosterDownloadControllers) {
        if (PosterDownloadControllers[key]) {
            PosterDownloadControllers[key].abort();
        }
    }
}

/**
 * 注册全部 IPC 通道
 * @param {{ getMainWindow: () => Electron.BrowserWindow|null }} options
 */
function registerIpcHandlers({ getMainWindow }) {
    const pagePath = (page) => path.join(__dirname, '../renderer/page', page);

    ipcMain.on('quit-app', () => {
        const win = getMainWindow();
        if (win && !win.isDestroyed()) {
            win.close();
        }
    });

    ipcMain.on('goto-page', (ev, oldPage, newPage) => {
        const win = getMainWindow();
        if (!win || win.isDestroyed()) return;
        log.info('page', `跳转页面: ${oldPage} -> ${newPage}`);
        win.loadFile(pagePath(newPage));
        pageHistory.push(oldPage);
        abortAllPosterDownloads();
    });

    ipcMain.on('back-page', () => {
        const win = getMainWindow();
        if (!win || win.isDestroyed()) return;
        if (pageHistory.length === 0) {
            log.info('page', '返回上一页失败：页面历史为空');
            return;
        }
        const backPage = pageHistory.pop();
        win.loadFile(pagePath(backPage));
        log.info('page', `返回上一页: ${backPage}`);
        abortAllPosterDownloads();
    });

    ipcMain.handle('get-info-list-by-vids', async (ev, vids) => {
        log.info('db', `查询影视信息，vid 列表长度: ${Array.isArray(vids) ? vids.length : 0}`);
        return getInfosByVidList(vids);
    });

    ipcMain.handle('get-poster-file-path-list-by-vids', async (ev, vids) => {
        log.info('poster', `获取海报文件路径，vid 列表长度: ${Array.isArray(vids) ? vids.length : 0}`);

        const cachedMap = getCachedPosterFilePathListByVids(config.posterDir(init.userCacheDir()), vids);

        const vidList = Array.isArray(vids) ? vids : [];
        const missingVids = vidList.filter(vid => !cachedMap[vid]);
        if (missingVids.length > 0) {
            const taskId = PosterDownloadTaskIndex++;
            const controller = new AbortController();
            PosterDownloadControllers[taskId] = controller;

            processMissingPosterFiles(missingVids, {
                posterDir: config.posterDir(init.userCacheDir()),
                getPosterUrlsByVids: getPostersByVidList,
                controller,
                onPosterSaved: (vid, filePath) => {
                    log.info('poster', `海报已下载保存，推送渲染进程: vid=${vid}, filePath=${filePath}`);
                    const win = getMainWindow();
                    if (win && !win.isDestroyed() && win.webContents) {
                        win.webContents.send('update-poster', { vid, filePath });
                    }
                },
                onInvalidPosterUrl: (vid, url, reason) => {
                    const deleted = deletePosterUrl(vid, url);
                    if (deleted > 0) {
                        log.warn('poster', `已从 t_poster 删除失效海报 URL（${reason}）: vid=${vid}, url=${url}`);
                    }
                }
            }).catch(error => {
                log.error('poster', `缺失海报下载任务失败: ${error.message}`);
            }).finally(() => {
                delete PosterDownloadControllers[taskId];
            });
        }

        return cachedMap;
    });

    ipcMain.handle('get-playlists-by-vids', async (ev, vids) => {
        log.info('db', `查询播放链接，vid 列表长度: ${Array.isArray(vids) ? vids.length : 0}`);
        return getPlaylistsByVidList(vids);
    });

    ipcMain.handle('get-vids-by-filter', async (ev, filter, pageIndex, pageSize) => {
        log.info('db', `条件筛选: ${JSON.stringify(filter)}, 页码: ${pageIndex}, 每页: ${pageSize}`);
        return getVidsByFilter(filter, pageIndex, pageSize);
    });

    ipcMain.handle('get-group-names', async () => {
        log.info('db', '查询影视类型列表');
        return getGroupNames();
    });

    ipcMain.handle('get-site-cfg', async () => {
        log.info('config', '获取站点配置');
        const siteCfgPath = path.join(init.getAppRoot(), 'site_cfg.json');
        if (!fs.existsSync(siteCfgPath)) {
            log.warn('config', `站点配置文件不存在: ${siteCfgPath}`);
            return {};
        }
        return JSON.parse(fs.readFileSync(siteCfgPath, 'utf8'));
    });

    ipcMain.handle('get-recent-vids', async () => {
        log.info('db', '查询最近更新影视列表');
        return getRecentVids();
    });

    ipcMain.handle('get-recommend-candidates', async (ev, limit) => {
        log.info('db', `查询随机推荐候选列表，条数: ${limit || 500}`);
        return getRecommendCandidates(limit || 500);
    });

    /* ======================== 全局设置 / 缓存 / 更新 ======================== */

    ipcMain.handle('apply-app-settings', async (ev, raw) => {
        const next = settings.save(init.userDataPath(), raw);
        log.info('settings', `应用全局设置: ${JSON.stringify(next)}`);

        // 日志保留天数立即生效
        log.setRetainDays(next.logRetainDays);
        // 更新调度开关/周期/重试次数
        init.applyUpdateSettings(next);
        // 缓存开关/上限/播放列表有效期（上限调小会立即淘汰）
        const cache = await streamCache.updateLimits(
            settings.cacheOptions(next, config.streamCacheDir(init.userCacheDir()))
        );
        return { settings: next, cache };
    });

    ipcMain.handle('get-stream-cache-stats', async () => {
        return streamCache.getStats();
    });

    ipcMain.handle('get-cached-urls', async (ev, urls) => {
        return streamCache.getCachedUrls(Array.isArray(urls) ? urls : []);
    });

    ipcMain.handle('clear-stream-cache', async () => {
        log.info('cache', '用户请求清空流媒体缓存');
        return streamCache.clearAll();
    });

    ipcMain.handle('check-update-now', async () => {
        const result = init.checkUpdateNow();
        if (!result.started) {
            log.info('update', `立即检查更新未启动: ${result.reason}`);
        }
        return result;
    });
}

module.exports = { registerIpcHandlers };
