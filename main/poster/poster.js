/**
 * poster.js - 海报图片文件管理模块
 *
 * 海报图片统一保存在 <用户缓存目录>/MoeMediaRepository/poster/ 目录下，
 * 文件名为 <vid>.<jpg|png|webp|gif|bmp>（vid 为数据库中的字符串主键，可安全用作文件名）。
 *
 * 对外主要接口：
 *   - ensurePosterDir(posterDir)
 *   - getPosterFilePath(posterDir, vid)
 *   - getCachedPosterFilePathListByVids(posterDir, vids)   // 仅返回本地已缓存的文件路径
 *   - processMissingPosterFiles(missingVids, {             // 异步下载缺失海报，成功一个回调一次
 *         posterDir,          // 海报文件保存目录
 *         getPosterUrlsByVids,// 根据 vid 列表查询海报 URL 的函数，返回 { [vid]: [url, ...] }
 *         controller,         // 可选，AbortController，用于取消在途下载
 *         onPosterSaved,      // (vid, filePath) => void，下载保存成功后回调
 *         onInvalidPosterUrl  // (vid, url, reason) => void，确认 URL 失效后回调（用于清理 t_poster）
 *     })
 */
const fs = require('node:fs');
const path = require('node:path');
const log = require('../core/log.js');
const { getAxiosArrayBuffer } = require('../core/req.js');

/** 支持的海报图片扩展名（本地查找时按此顺序匹配） */
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'];

/** URL 无法识别扩展名时使用的默认扩展名 */
const DEFAULT_EXTENSION = '.jpg';

/** 同时下载海报的并发数 */
const DOWNLOAD_CONCURRENCY = 9;

/**
 * 可判定为「该 URL 已失效」的 HTTP 状态码。
 * 只包含明确表示资源不存在的状态：
 *  - 404 Not Found
 *  - 410 Gone
 * 其他状态（403 / 429 / 5xx / 超时 / DNS 失败 / 主动取消）都可能是临时问题，不能删库。
 */
const INVALID_POSTER_STATUS_CODES = new Set([404, 410]);

/**
 * 请求是否由主动取消（页面跳转、退出等）触发。
 * 这类错误不能当作海报 URL 失效。
 * @param {Error|null} error
 * @param {AbortController} [controller]
 * @returns {boolean}
 */
function isCanceledRequest(error, controller) {
    if (controller && controller.signal && controller.signal.aborted) {
        return true;
    }
    if (!error) {
        return false;
    }
    return error.code === 'ERR_CANCELED' ||
        error.name === 'CanceledError' ||
        error.name === 'AbortError';
}

/**
 * 判断一次海报请求失败是否足以证明 URL 失效。
 * @param {Error} error
 * @param {AbortController} [controller]
 * @returns {{canceled: boolean, invalid: boolean, status: number|null, reason: string}}
 */
function classifyPosterFailure(error, controller) {
    if (isCanceledRequest(error, controller)) {
        return { canceled: true, invalid: false, status: null, reason: 'canceled' };
    }

    const status = error && error.response ? error.response.status : null;
    if (status && INVALID_POSTER_STATUS_CODES.has(status)) {
        return { canceled: false, invalid: true, status, reason: `HTTP ${status}` };
    }

    return {
        canceled: false,
        invalid: false,
        status,
        reason: (error && (error.code || error.message)) || 'unknown error'
    };
}

/**
 * 确保海报目录存在
 * @param {string} posterDir - 海报文件保存目录
 * @returns {string} - 传入的目录路径
 */
function ensurePosterDir(posterDir) {
    if (!posterDir) {
        throw new Error('posterDir 不能为空');
    }
    if (!fs.existsSync(posterDir)) {
        fs.mkdirSync(posterDir, { recursive: true });
        log.info('poster', `海报目录已创建: ${posterDir}`);
    }
    return posterDir;
}

/**
 * 在本地海报目录中查找指定 vid 的海报文件
 * @param {string} posterDir - 海报文件保存目录
 * @param {string|number} vid - 影视 ID
 * @returns {string|null} - 存在的海报文件完整路径；不存在返回 null
 */
function getPosterFilePath(posterDir, vid) {
    for (const ext of IMAGE_EXTENSIONS) {
        const filePath = path.join(posterDir, `${vid}${ext}`);
        if (fs.existsSync(filePath)) {
            return filePath;
        }
    }
    return null;
}

/**
 * 从 URL 路径中提取图片扩展名
 * @param {string} url - 海报 URL
 * @returns {string} - 形如 .jpg 的扩展名
 */
function getExtensionFromUrl(url) {
    try {
        const pathname = new URL(url).pathname;
        const match = pathname.match(/\.([a-zA-Z0-9]+)$/);
        if (match) {
            const ext = match[1].toLowerCase();
            if (IMAGE_EXTENSIONS.includes(`.${ext}`)) {
                return `.${ext}`;
            }
        }
    } catch (e) {
        // URL 非法时走默认扩展名
    }
    return DEFAULT_EXTENSION;
}

/**
 * 依次尝试下载指定 vid 的海报并保存到本地，成功一个即返回
 * @param {string} posterDir - 海报文件保存目录
 * @param {string|number} vid - 影视 ID
 * @param {string[]} urls - 海报 URL 列表（按优先级顺序）
 * @param {AbortController} [controller] - 取消控制器
 * @returns {Promise<{filePath: string|null, invalidUrls: Array<{url: string, reason: string}>, canceled: boolean}>}
 *   保存成功的文件路径；以及本轮确认失效的 URL、是否被取消
 */
async function downloadAndSavePoster(posterDir, vid, urls, controller) {
    const result = { filePath: null, invalidUrls: [], canceled: false };

    if (!urls || urls.length === 0) {
        log.info('poster', `vid=${vid} 没有海报 URL，跳过下载`);
        return result;
    }

    for (const url of urls) {
        if (isCanceledRequest(null, controller)) {
            result.canceled = true;
            log.info('poster', `海报下载已取消: vid=${vid}`);
            return result;
        }

        try {
            log.info('poster', `开始下载海报: vid=${vid}, url=${url}`);
            const arrayBuffer = await getAxiosArrayBuffer(url, controller);
            if (!arrayBuffer) {
                log.warn('poster', `海报响应为空: vid=${vid}, url=${url}`);
                continue;
            }

            const ext = getExtensionFromUrl(url);
            const filePath = path.join(posterDir, `${vid}${ext}`);
            fs.writeFileSync(filePath, Buffer.from(arrayBuffer));
            log.info('poster', `海报已保存: ${filePath}`);
            result.filePath = filePath;
            return result;
        } catch (error) {
            const failure = classifyPosterFailure(error, controller);
            if (failure.canceled) {
                result.canceled = true;
                log.info('poster', `海报下载已取消: vid=${vid}`);
                return result;
            }

            if (failure.invalid) {
                result.invalidUrls.push({ url, reason: failure.reason });
                log.warn('poster', `海报 URL 已失效（${failure.reason}）: vid=${vid}, url=${url}`);
            } else {
                log.warn('poster', `海报下载失败，尝试下一个 URL: vid=${vid}, url=${url}, 错误: ${failure.reason}`);
            }
        }
    }

    return result;
}

/**
 * 仅从本地海报目录查找一批 vid 的海报文件路径（不做任何网络请求）。
 * @param {string} posterDir - 海报文件保存目录
 * @param {Array<string|number>} vids - 影视 ID 列表
 * @returns {Object<string|number, string>} - 以 vid 为键、已存在的本地海报文件路径为值的对象
 */
function getCachedPosterFilePathListByVids(posterDir, vids) {
    const result = {};
    if (!vids || !Array.isArray(vids) || vids.length === 0) {
        return result;
    }

    ensurePosterDir(posterDir);
    for (const vid of vids) {
        const localPath = getPosterFilePath(posterDir, vid);
        if (localPath) {
            result[vid] = localPath;
        }
    }
    return result;
}

/**
 * 异步处理缺失的海报：查询海报 URL、网络下载并保存到本地。
 * 每保存成功一个，立即通过 onPosterSaved(vid, filePath) 回调（用于推送渲染进程）。
 * 对于明确返回 404/410 的 URL，通过 onInvalidPosterUrl(vid, url, reason) 回调，
 * 由调用方从 t_poster 中删除该条记录；主动取消、超时、5xx 等不会触发删除。
 * @param {Array<string|number>} missingVids - 本地缺失海报的 vid 列表
 * @param {{
 *   posterDir: string,
 *   getPosterUrlsByVids: (vids: Array<string|number>) => Promise<Object<string|number, string[]>>,
 *   controller?: AbortController,
 *   onPosterSaved?: (vid: string|number, filePath: string) => void,
 *   onInvalidPosterUrl?: (vid: string|number, url: string, reason: string) => void
 * }} options - 依赖注入项
 * @returns {Promise<void>}
 */
async function processMissingPosterFiles(missingVids, options = {}) {
    const { posterDir, getPosterUrlsByVids, controller, onPosterSaved, onInvalidPosterUrl } = options;

    if (!missingVids || !Array.isArray(missingVids) || missingVids.length === 0) {
        return;
    }
    if (typeof getPosterUrlsByVids !== 'function') {
        throw new Error('getPosterUrlsByVids 必须为函数');
    }

    ensurePosterDir(posterDir);

    // 1. 查询缺失 vid 的海报 URL 列表
    let urlMap = {};
    try {
        urlMap = (await getPosterUrlsByVids(missingVids)) || {};
    } catch (error) {
        log.warn('poster', `查询海报 URL 失败: ${error.message}`);
    }

    // 2. 并发下载缺失的海报并保存到本地，成功一个回调一个
    let cursor = 0;
    const workerCount = Math.min(DOWNLOAD_CONCURRENCY, missingVids.length);
    const workers = [];
    for (let i = 0; i < workerCount; i++) {
        workers.push((async () => {
            while (cursor < missingVids.length) {
                if (controller && controller.signal && controller.signal.aborted) {
                    return;
                }
                const vid = missingVids[cursor++];
                const downloadResult = await downloadAndSavePoster(posterDir, vid, urlMap[vid], controller);

                if (downloadResult.filePath && typeof onPosterSaved === 'function') {
                    onPosterSaved(vid, downloadResult.filePath);
                }

                if (typeof onInvalidPosterUrl === 'function') {
                    for (const failure of downloadResult.invalidUrls) {
                        try {
                            onInvalidPosterUrl(vid, failure.url, failure.reason);
                        } catch (error) {
                            log.error('poster', `处理失效海报 URL 失败: vid=${vid}, url=${failure.url}, 错误: ${error.message}`);
                        }
                    }
                }
            }
        })());
    }
    await Promise.all(workers);
}

module.exports = {
    ensurePosterDir,
    getPosterFilePath,
    getCachedPosterFilePathListByVids,
    processMissingPosterFiles
};
