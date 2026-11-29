/**
 * utils.js - 页面共享纯工具
 * 提供：网格列数计算、海报路径转换、页面导航、DOM 就绪回调。
 * 本地状态（收藏 / 历史 / 播放上下文）见 core/store.js。
 */
window.utils = window.utils || {};

/**
 * 检查当前 grid 布局下，每一行显示几个子元素
 * @param {HTMLDivElement} cardsParentElement - 容器元素
 * @returns {number} 每行元素数量
 */
window.utils.getCardContainerChildNumInRow = function (cardsParentElement) {
    const style = getComputedStyle(cardsParentElement);
    const columns = style.gridTemplateColumns.split(' ').length;
    return columns;
};

/* ======================== 收藏管理（localStorage） ======================== */

/* ======================== 海报本地文件路径 ======================== */

/**
 * 将本地文件路径转换为 file:// URL（用于 CSS url() 与 img.src）
 * @param {string} filePath - 本地文件绝对路径
 * @returns {string} - file:// URL
 */
window.utils.pathToFileUrl = function (filePath) {
    if (!filePath) return filePath;
    var normalized = String(filePath).replace(/\\/g, '/');
    if (/^file:\/\//i.test(normalized)) return normalized;

    var parts = normalized.split('/');
    var encoded = parts.map(function (part, index) {
        // Windows 盘符（如 C:）不编码
        if (index === 0 && /^[a-zA-Z]:$/.test(part)) return part;
        return encodeURIComponent(part);
    });
    var encodedPath = encoded.join('/');
    if (encodedPath.charAt(0) === '/') encodedPath = encodedPath.slice(1);
    return 'file:///' + encodedPath;
};

/**
 * 获取已缓存到本地的海报图片 file:// URL 列表（该调用不等待网络下载）。
 * 主进程只返回本地海报目录中已存在的文件路径；缺失的海报由主进程异步下载，
 * 下载保存成功后通过 onUpdatePoster（update-poster 事件）逐个推送给页面。
 * @param {Array<string|number>} vids - 影视 ID 列表
 * @param {(vid: string|number, fileUrl: string|null) => void} callback - 每个已缓存海报回调一次
 * @returns {Promise<Object<string|number, string>>} - 以 vid 为键、本地海报文件路径为值的对象（仅缓存部分）
 */
window.utils.getPosterObjectUrl = async function (vids, callback) {
    if (!vids || vids.length === 0) {
        return null;
    }

    const filePathMap = await window.moebox.getPosterFilePathListByVids(vids);
    if (!filePathMap) {
        return null;
    }

    vids.forEach(function (vid) {
        const filePath = filePathMap[vid];
        if (filePath && callback) {
            callback(vid, window.utils.pathToFileUrl(filePath));
        }
    });
    return filePathMap;
};

/* ======================== 页面导航 ======================== */

window.utils.gotoPage = function (oldPage, newPage) {
    window.moebox.gotoPage(oldPage, newPage);
};

window.utils.backPage = function () {
    window.moebox.backPage();
};

window.utils.exitApp = function () {
    window.moebox.quit();
};

/* ======================== 观看历史管理（localStorage） ======================== */

/**
 * 页面脚本统一入口：DOM 就绪后执行（每个页面调用一次）
 * @param {() => void} callback
 */
window.utils.onReady = function (callback) {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', callback, { once: true });
    } else {
        callback();
    }
};
