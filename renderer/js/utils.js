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

/**
 * 解析播放链接文本：
 * 格式：`集名$m3u8URL#集名$m3u8URL`，多个分组用 `$$$` 分隔。
 * @param {string} urlListStr
 * @returns {Array<{name: string, url: string}>}
 */
window.utils.parsePlayList = function (urlListStr) {
    if (!urlListStr) return [];

    return String(urlListStr).split('$$$')
        .flatMap((group) => group.split('#'))
        .map((episode) => episode.trim().split('$'))
        .filter((parts) => parts.length >= 2)
        .map(([name, url]) => ({
            name: (name || '').trim(),
            url: (url || '').trim()
        }))
        .filter((item) => item.url && item.url.toLowerCase().endsWith('.m3u8'));
};

/**
 * 把秒数格式化为播放时长（默认不足 1 小时不显示小时位）。
 * @param {number} seconds
 * @param {{ alwaysHours?: boolean }} [options]
 * @returns {string}
 */
window.utils.formatDuration = function (seconds, options = {}) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = (value) => String(value).padStart(2, '0');

    if (hours > 0 || options.alwaysHours) {
        return `${hours}:${pad(minutes)}:${pad(secs)}`;
    }
    return `${pad(minutes)}:${pad(secs)}`;
};

/**
 * 首页/历史页使用的相对时间描述。
 * @param {number} timestamp - 毫秒时间戳
 * @returns {string} - 今天 / 昨天 / N天前 / YYYY-MM-DD
 */
window.utils.formatRelativeTime = function (timestamp) {
    const time = Number(timestamp);
    if (!Number.isFinite(time) || time <= 0) return '';

    const date = new Date(time);
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const days = Math.round((startOfToday - startOfDate) / 86400000);

    if (days <= 0) return '今天';
    if (days === 1) return '昨天';
    if (days < 7) return `${days}天前`;
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/* ======================== 收藏管理（localforage） ======================== */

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

/**
 * 跳转页面。
 *
 * 很多页面会在跳转前把播放上下文/播放地址写入 Store（localforage 异步落盘）。
 * 如果写入尚未完成就加载新页面，新页面 hydrate 到的可能还是上一个影视剧的旧值，
 * 表现为“很快切换影视剧时仍播放上一个”。因此跳转前等待待写数据落盘（最多 500ms 兜底）。
 *
 * @param {string} oldPage
 * @param {string} newPage
 * @returns {Promise<void>}
 */
/**
 * 跳转页面。
 *
 * 播放地址、当前影视/剧集等临时上下文已放在 sessionStorage（同步），
 * 跳转前不再依赖它们落盘；这里的 flush 只用于保护收藏/历史/进度/设置等
 * localforage 持久数据在页面卸载前尽量写入磁盘。
 */
window.utils.gotoPage = function (oldPage, newPage) {
    const go = () => window.moebox.gotoPage(oldPage, newPage);
    const storage = window.Storage;
    if (!storage || typeof storage.flush !== 'function') {
        go();
        return Promise.resolve();
    }

    const flush = Promise.resolve()
        .then(() => storage.flush())
        .catch((error) => {
            console.warn('[utils.gotoPage] 等待本地数据落盘失败，继续跳转:', error);
        });
    const timeout = new Promise((resolve) => setTimeout(resolve, 500));

    return Promise.race([flush, timeout]).then(go, go);
};

window.utils.backPage = function () {
    window.moebox.backPage();
};

window.utils.exitApp = function () {
    window.moebox.quit();
};

/* ======================== 观看历史管理（localforage） ======================== */

/**
 * 页面脚本统一入口：DOM 就绪且本地存储加载完成后执行（每个页面调用一次）。
 * 先等待 Storage 把 localforage 数据灌入内存，页面控制器才能同步读取 Store。
 * @param {() => void} callback
 */
window.utils.onReady = function (callback) {
    const run = () => {
        const store = window.Store;
        const storage = window.Storage;
        // 优先 Store.ready()：它在等待 Storage 加载后还会把全局设置同步给主进程
        const readyTask = (store && typeof store.ready === 'function')
            ? store.ready()
            : (storage && typeof storage.ready === 'function' ? storage.ready() : null);
        if (!readyTask) {
            callback();
            return;
        }
        Promise.resolve(readyTask).then(
            () => callback(),
            (error) => {
                console.error('[utils.onReady] 本地存储初始化失败，继续以内存状态启动:', error);
                callback();
            }
        );
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', run, { once: true });
    } else {
        run();
    }
};

/* ======================== 焦点滚动 ======================== */

/**
 * 读取焦点滚动安全边距（Theme.css 的 --focus-scroll-margin，默认 32px）
 * @returns {number} 像素值
 */
window.utils.getFocusScrollMargin = function () {
    const rootStyle = window.getComputedStyle(document.documentElement);
    const raw = String(rootStyle.getPropertyValue('--focus-scroll-margin') || '').trim();
    let value = Number.parseFloat(raw);
    if (!Number.isFinite(value)) return 32;
    if (raw.endsWith('em') || raw.endsWith('rem')) {
        const fontSize = Number.parseFloat(rootStyle.fontSize) || 16;
        value *= fontSize;
    }
    return Math.max(0, value);
};

/**
 * 向上查找最近的纵向滚动容器；找不到时退回文档滚动元素。
 * @param {Element} element
 * @returns {Element|null}
 */
window.utils.findFocusScrollContainer = function (element) {
    let node = element.parentElement;
    while (node && node !== document.body && node !== document.documentElement) {
        const overflowY = window.getComputedStyle(node).overflowY;
        const scrollable = overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
        if (scrollable && node.scrollHeight > node.clientHeight + 1) {
            return node;
        }
        node = node.parentElement;
    }

    const documentScroller = document.scrollingElement || document.documentElement;
    if (documentScroller && documentScroller.scrollHeight > documentScroller.clientHeight + 1) {
        return documentScroller;
    }
    return null;
};

/**
 * 滚动焦点目标，并给 outline / 阴影 / 父级边框预留安全边距。
 *
 * 与 scrollIntoView({block:'nearest'}) 的区别：
 *  - 只滚动最近的滚动容器，不会连带滚动外层；
 *  - 目标进入可视区后仍与容器边缘保持 margin 距离，避免焦点环被裁切；
 *  - 支持 [data-focus-scroll] 标记：焦点在子控件上时滚动整个视觉行/卡片。
 *
 * @param {Element} element - 焦点元素
 * @param {{margin?: number, behavior?: 'auto'|'smooth'}} [options]
 */
window.utils.scrollIntoViewWithMargin = function (element, options = {}) {
    if (!(element instanceof Element)) return;

    const target = element.closest('[data-focus-scroll]') || element;
    const container = window.utils.findFocusScrollContainer(target);
    if (!container) return;

    const rect = target.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const borderTop = container.clientTop || 0;
    const borderLeft = container.clientLeft || 0;
    const borderBottom = Math.max(0, container.offsetHeight - container.clientHeight - borderTop);
    const borderRight = Math.max(0, container.offsetWidth - container.clientWidth - borderLeft);
    const margin = options.margin !== undefined
        ? Math.max(0, Number(options.margin) || 0)
        : window.utils.getFocusScrollMargin();

    const viewTop = containerRect.top + borderTop + margin;
    const viewBottom = containerRect.bottom - borderBottom - margin;
    const viewLeft = containerRect.left + borderLeft + margin;
    const viewRight = containerRect.right - borderRight - margin;

    let top = container.scrollTop;
    let left = container.scrollLeft;

    if (rect.top < viewTop) {
        top -= viewTop - rect.top;
    } else if (rect.bottom > viewBottom) {
        top += rect.bottom - viewBottom;
    }

    if (container.scrollWidth > container.clientWidth + 1) {
        if (rect.left < viewLeft) {
            left -= viewLeft - rect.left;
        } else if (rect.right > viewRight) {
            left += rect.right - viewRight;
        }
    }

    const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const maxLeft = Math.max(0, container.scrollWidth - container.clientWidth);
    top = Math.min(Math.max(0, top), maxTop);
    left = Math.min(Math.max(0, left), maxLeft);

    if (top === container.scrollTop && left === container.scrollLeft) return;

    let behavior = options.behavior || 'smooth';
    const reducedMotion = window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // 隐藏/未聚焦页面不驱动平滑滚动动画，直接定位，避免焦点滚不动
    if (behavior === 'smooth' && (document.hidden || !document.hasFocus() || reducedMotion)) {
        behavior = 'auto';
    }

    if (typeof container.scrollTo === 'function') {
        container.scrollTo({ top, left, behavior });
    } else {
        container.scrollTop = top;
        container.scrollLeft = left;
    }
};
