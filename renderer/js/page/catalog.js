/**
 * catalog.js — catalog.html 页面控制器
 *
 * 页面分两层：
 *   - div.content：海报网格层，显示影视剧海报（poster-card）
 *   - dialog#catalog-menu：筛选弹窗层，由 catalog-menu.js 独立维护
 *
 * 焦点规则：
 *   - 全局同一时刻只有一个元素持有 "focus" 类
 *   - 海报层：按 grid 实时列数上下左右移动；gp:confirm 进入详情页；
 *             移动到最后一排时自动加载下一页
 *   - gp:back：弹窗关闭时打开弹窗；弹窗打开时关闭弹窗
 *
 * 筛选条件：
 *   - 弹窗内选择后，点「确认筛选条件」才生效；「关闭弹窗」放弃未确认的选择
 *   - 所有条件组合为本地 SQLite 筛选，分页每页 30 条
 */
(function () {
    'use strict';

    const DEFAULT_PAGE_SIZE = 30;
    /** 当前每页数量，由全局设置决定 */
    let PAGE_SIZE = DEFAULT_PAGE_SIZE;
    /** 恢复位置时最多补加载的页数，避免一次查询过大 */
    const MAX_RESTORE_PAGES = 20;

    let lastPosterFocus = null;
    // 返回目录页时沿用上次确认的筛选条件
    let currentFilter = null;
    // 仅在「目录 → 详情 → 返回」时恢复一次浏览位置
    let restorePosition = null;
    let currentPage = 1;
    let isLoading = false;
    let hasMore = true;

    function content() {
        return document.querySelector('.content');
    }

    function posters() {
        return window.Posters.cards(content());
    }

    function isInPosterLayer(element) {
        return !!(element && element.closest && element.closest('.content'));
    }

    const focus = new window.FocusController({
        onChange: (element) => {
            if (menu.isIn(element)) {
                menu.lastDialogFocus = element;
            } else if (isInPosterLayer(element)) {
                lastPosterFocus = element;
            }
        }
    });

    function restoreFocusToPosterLayer() {
        const list = posters();
        const target = (lastPosterFocus && list.includes(lastPosterFocus))
            ? lastPosterFocus
            : (list[0] || null);
        focus.set(target);
    }

    const menu = new window.CatalogMenu({
        focus,
        getActiveFilter: () => currentFilter || menu.getDefaultFilter(),
        onApplyFilter: (filter) => {
            window.Store.setCatalogFilter(filter);
            window.Store.clearCatalogPosition();
            restorePosition = null;
            updateCardViewWhenFilterChanged(filter);
        },
        onBackPage: () => window.utils.backPage(),
        onRestoreFocus: restoreFocusToPosterLayer
    });

    /* ======================== 海报层移动 ======================== */

    function handleUp() {
        if (menu.isIn(focus.current)) {
            menu.moveVertically(-1);
            return;
        }
        focus.moveGrid(content(), posters(), 0, -1);
    }

    function handleDown() {
        if (menu.isIn(focus.current)) {
            menu.moveVertically(1);
            return;
        }

        const body = content();
        const list = posters();
        const columns = window.FocusController.getColumns(body);
        const index = list.indexOf(focus.current);
        const lastRowStart = Math.floor((list.length - 1) / columns) * columns;

        if (focus.moveGrid(body, list, 0, 1)) {
            if (list.indexOf(focus.current) >= lastRowStart && !isLoading && hasMore) {
                loadMorePosters();
            }
            return;
        }

        if (index >= lastRowStart && !isLoading && hasMore) {
            loadMorePosters();
        }
    }

    function handleLeft() {
        if (menu.isIn(focus.current)) {
            menu.moveHorizontally(-1);
            return;
        }
        focus.moveGrid(content(), posters(), -1, 0);
    }

    function handleRight() {
        if (menu.isIn(focus.current)) {
            menu.moveHorizontally(1);
            return;
        }
        focus.moveGrid(content(), posters(), 1, 0);
    }

    /* ======================== 确认 / 返回 ======================== */

    function handleConfirm() {
        const element = focus.current;
        if (!element) return;

        if (menu.isIn(element)) {
            menu.handleConfirm(element);
            return;
        }

        const vid = element.getAttribute('data-vid');
        if (vid) {
            window.Store.setCurrentVid(vid);
            // 记录浏览位置，返回目录页时直接聚焦这张卡片
            window.Store.setCatalogPosition({ vid, page: currentPage });
            window.utils.gotoPage('catalog.html', 'detail.html');
        }
    }

    function handleBack() {
        menu.toggle();
    }

    /* ======================== 数据加载 ======================== */

    /** 加载下一页海报（焦点移动到最后一排时触发） */
    async function loadMorePosters() {
        if (isLoading || !hasMore) return;

        isLoading = true;
        currentPage += 1;
        try {
            const vids = await window.moebox.getVidsByFilter(currentFilter, currentPage, PAGE_SIZE);
            if (!vids || vids.length === 0) {
                hasMore = false;
                return;
            }
            if (vids.length < PAGE_SIZE) {
                hasMore = false;
            }

            const infoList = await window.moebox.getInfoListByVidList(vids);
            if (!infoList || infoList.length === 0) return;

            window.Posters.append(content(), infoList);
            window.Posters.fillPosterUrlsLater(vids);
        } catch (error) {
            console.error('[catalog.js] 加载下一页失败:', error);
        } finally {
            isLoading = false;
        }
    }

    /**
     * 筛选条件变更时刷新海报列表视图。
     * @param {object} [newFilter]
     * @param {{vid: string, page: number}|null} [position] - 需要恢复的浏览位置
     */
    async function updateCardViewWhenFilterChanged(newFilter, position = null) {
        currentFilter = newFilter || menu.collectFilter();
        isLoading = false;
        hasMore = true;

        const restorePage = position
            ? Math.min(Math.max(position.page, 1), MAX_RESTORE_PAGES)
            : 1;
        // 用一次请求把目标页之前的数据全部取回，避免多次 IPC 往返
        const fetchSize = PAGE_SIZE * restorePage;

        try {
            const vids = await window.moebox.getVidsByFilter(currentFilter, 1, fetchSize);
            if (!vids || vids.length === 0) {
                currentPage = 1;
                window.Posters.render(content(), []);
                focus.clear();
                return;
            }

            currentPage = restorePage;
            hasMore = vids.length === fetchSize;

            const infoList = await window.moebox.getInfoListByVidList(vids);
            if (!infoList || infoList.length === 0) {
                window.Posters.render(content(), []);
                focus.clear();
                return;
            }

            window.Posters.render(content(), infoList);
            window.Posters.fillPosterUrlsLater(vids);

            const restoredCard = position ? window.Posters.findCard(position.vid) : null;
            if (restoredCard) {
                focus.set(restoredCard);
            } else {
                focus.focusFirst(posters());
            }
        } catch (error) {
            console.error('[catalog.js] 更新海报视图失败:', error);
            window.Posters.render(content(), []);
            focus.clear();
        }
    }

    /* ======================== 启动 ======================== */

    window.Page.start({
        focus,
        posterUpdates: true,
        handlers: {
            up: handleUp,
            down: handleDown,
            left: handleLeft,
            right: handleRight,
            confirm: handleConfirm,
            back: handleBack
        },
        init: async () => {
            PAGE_SIZE = window.Store.getAppSettings().catalogPageSize;
            currentFilter = window.Store.getCatalogFilter();
            restorePosition = window.Store.getCatalogPosition();
            window.Store.clearCatalogPosition();
            menu.init();
            await updateCardViewWhenFilterChanged(
                currentFilter || menu.getDefaultFilter(),
                currentFilter ? restorePosition : null
            );
            restorePosition = null;
        }
    });
})();
