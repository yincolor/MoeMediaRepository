/**
 * posters.js - 海报卡片渲染核心模块
 *
 * 统一 poster-card 的创建、批量渲染、本地海报填充与主进程海报更新监听，
 * 页面脚本只需关心数据来源与布局。
 */
(function (global) {
    'use strict';

    const DEFAULT_POSTER = '../img/default.png';
    const UNKNOWN_TITLE = '未知标题';

    /**
     * 创建一张海报卡片
     * @param {{ vid: string|number, name?: string }} info - 影视信息
     * @param {Object<string, string|number>} [extraAttributes] - 额外属性（值为 null/undefined 时忽略）
     * @returns {HTMLElement}
     */
    function createCard(info, extraAttributes) {
        const card = document.createElement('poster-card');
        card.setAttribute('data-vid', info.vid);
        card.setAttribute('img-url', DEFAULT_POSTER);
        card.setAttribute('title', info.name || UNKNOWN_TITLE);
        card.setAttribute('tabindex', '0');

        Object.entries(extraAttributes || {}).forEach(([name, value]) => {
            if (value !== undefined && value !== null) {
                card.setAttribute(name, String(value));
            }
        });
        return card;
    }

    /** 获取容器内的全部海报卡片 */
    function cards(container = document) {
        return Array.from(container.querySelectorAll('poster-card'));
    }

    /** 按 vid 查找海报卡片 */
    function findCard(vid) {
        return document.querySelector('poster-card[data-vid="' + vid + '"]');
    }

    /** 用本地海报 URL 更新指定卡片 */
    function updateCardPoster(vid, posterUrl) {
        const card = findCard(vid);
        if (card && posterUrl) {
            card.setAttribute('img-url', posterUrl);
        }
    }

    /** 根据卡片数量切换容器的空状态样式 */
    function updateEmptyState(container) {
        if (!container) return;
        container.classList.toggle('empty', cards(container).length === 0);
    }

    /**
     * 用一批影视信息重建容器内容
     * @param {Element} container
     * @param {Array<object>} infos
     * @param {{ attributes?: (info: object) => Object<string, string|number>,
     *           emptyState?: boolean }} [options] - emptyState 为 false 时不切换容器空状态
     * @returns {Array<Element>} 渲染出的卡片
     */
    function render(container, infos, options = {}) {
        if (!container) return [];
        const list = infos || [];
        const attributes = options.attributes || null;

        container.innerHTML = '';
        list.forEach((info) => {
            container.appendChild(createCard(info, attributes ? attributes(info) : null));
        });
        if (options.emptyState !== false) {
            updateEmptyState(container);
        }
        return cards(container);
    }

    /**
     * 在容器末尾追加一批影视信息
     * @param {Element} container
     * @param {Array<object>} infos
     * @param {{ attributes?: (info: object) => Object<string, string|number>,
     *           emptyState?: boolean }} [options]
     * @returns {Array<Element>} 追加的卡片
     */
    function append(container, infos, options = {}) {
        if (!container || !infos || infos.length === 0) return [];
        const attributes = options.attributes || null;
        const appended = infos.map((info) => {
            const card = createCard(info, attributes ? attributes(info) : null);
            container.appendChild(card);
            return card;
        });
        if (options.emptyState !== false) {
            updateEmptyState(container);
        }
        return appended;
    }

    /**
     * 请求本地已缓存的海报 URL 并更新对应卡片（缺失海报由主进程异步下载）
     * @param {Array<string|number>} vids
     */
    function fillPosterUrls(vids) {
        if (!vids || vids.length === 0) {
            return;
        }
        global.utils.getPosterObjectUrl(vids, (vid, posterUrl) => {
            updateCardPoster(vid, posterUrl);
        });
    }

    /**
     * 在下一帧后再请求海报，确保卡片先渲染、先绘制，不被海报请求阻塞。
     * @param {Array<string|number>} vids
     */
    function fillPosterUrlsLater(vids) {
        if (!vids || vids.length === 0) {
            return;
        }
        const run = () => fillPosterUrls(vids);
        if (typeof requestAnimationFrame === 'function' && !document.hidden) {
            requestAnimationFrame(() => setTimeout(run, 0));
        } else {
            setTimeout(run, 0);
        }
    }

    let posterUpdatesBound = false;

    /** 监听主进程推送的海报下载完成事件（重复调用只绑定一次） */
    function bindPosterUpdates() {
        if (posterUpdatesBound) return;
        posterUpdatesBound = true;
        global.moebox.onUpdatePoster((posterData) => {
            if (!posterData || !posterData.filePath) return;
            const posterUrl = global.utils.pathToFileUrl(posterData.filePath);
            updateCardPoster(posterData.vid, posterUrl);

            // 详情页等非卡片页面使用 <img data-vid>，同样在下载完成后替换为本地海报
            document.querySelectorAll('img[data-vid]').forEach((img) => {
                if (String(img.getAttribute('data-vid')) === String(posterData.vid)) {
                    img.src = posterUrl;
                }
            });
        });
    }

    global.Posters = {
        DEFAULT_POSTER,
        createCard,
        cards,
        findCard,
        updateCardPoster,
        updateEmptyState,
        render,
        append,
        fillPosterUrls,
        fillPosterUrlsLater,
        bindPosterUpdates
    };
})(window);
