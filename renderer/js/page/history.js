/**
 * history.js — history.html 页面控制器
 *
 * 功能：
 *   - 按最近观看顺序分页渲染历史卡片（每页 60 条，底部「加载更多」）
 *   - 全部 / 未看完 / 已看完筛选
 *   - 删除模式：确认键删除单条；清空全部；均带确认弹窗
 *   - 卡片显示剧集名称、相对观看时间、播放进度
 *   - 打开详情页时恢复站点、剧集名称/URL 与播放进度
 */
(function () {
    'use strict';

    const PAGE_SIZE = 60;
    const focus = new window.FocusController();

    let historyList = [];
    let filteredList = [];
    let renderedCount = 0;
    let renderedVids = new Set();
    let currentFilter = 'all';
    let manageMode = false;
    let loadEpoch = 0;
    let loadingEpoch = -1;
    let loadMoreButton = null;
    let dialogOpen = false;
    let dialogConfirm = null;
    let dialogReturnFocus = null;

    /* ======================== DOM 查询 ======================== */

    function pageBody() {
        return document.querySelector('.page-body');
    }

    function pageHint() {
        return document.querySelector('.page-hint');
    }

    function toolbar() {
        return document.querySelector('.page-toolbar');
    }

    function toolbarItems() {
        const bar = toolbar();
        return bar ? Array.from(bar.querySelectorAll('text-btn')) : [];
    }

    function filterButtons() {
        const bar = toolbar();
        return bar ? Array.from(bar.querySelectorAll('text-btn[data-filter]')) : [];
    }

    function manageButton() {
        const bar = toolbar();
        return bar ? bar.querySelector('text-btn[data-action="manage"]') : null;
    }

    function dialogEl() {
        return document.querySelector('#history-confirm');
    }

    function dialogItems() {
        const dialog = dialogEl();
        return dialog ? Array.from(dialog.querySelectorAll('text-btn')) : [];
    }

    function historyCards() {
        return window.Posters.cards(pageBody());
    }

    function gridItems() {
        return loadMoreButton ? historyCards().concat(loadMoreButton) : historyCards();
    }

    /* ======================== 筛选 / 分页 ======================== */

    function matchesFilter(item) {
        if (currentFilter === 'finished') return Boolean(item.completed);
        if (currentFilter === 'unfinished') return !item.completed;
        return true;
    }

    function rebuildFilteredList() {
        filteredList = historyList.filter(matchesFilter);
    }

    function updateEmptyText() {
        const body = pageBody();
        if (!body) return;
        body.dataset.emptyText = currentFilter === 'all'
            ? '没有历史记录'
            : '没有符合条件的历史记录';
    }

    function updateFilterButtons() {
        filterButtons().forEach((button) => {
            button.toggleAttribute('selected', button.dataset.filter === currentFilter);
        });
    }

    function resetBody() {
        const body = pageBody();
        if (!body) return;
        loadEpoch++;
        body.innerHTML = '';
        renderedCount = 0;
        renderedVids = new Set();
        loadMoreButton = null;
        window.Posters.updateEmptyState(body);
    }

    function updateLoadMoreButton() {
        const body = pageBody();
        if (!body) return;

        const remaining = filteredList.length - renderedCount;
        if (remaining <= 0) {
            if (loadMoreButton) {
                loadMoreButton.remove();
                loadMoreButton = null;
            }
            return;
        }

        if (!loadMoreButton) {
            loadMoreButton = document.createElement('text-btn');
            loadMoreButton.dataset.action = 'load_more';
        }
        loadMoreButton.textContent = `加载更多（剩余 ${remaining}）`;
        body.appendChild(loadMoreButton);
    }

    function updateEmptyState() {
        updateEmptyText();
        window.Posters.updateEmptyState(pageBody());
    }

    /**
     * 渲染下一页。遇到数据库中已不存在的 vid 时清理对应历史并重新开始，
     * 避免失效记录影响分页下标。
     */
    async function loadNextPage(options = {}) {
        let epoch = loadEpoch;
        if (loadingEpoch === epoch) return;
        const body = pageBody();
        if (!body) return;

        loadingEpoch = epoch;
        try {
            while (true) {
                const start = renderedCount;
                const pageItems = filteredList.slice(start, start + PAGE_SIZE);
                if (pageItems.length === 0) break;

                const vids = pageItems.map((item) => item.vid);
                let infoList = [];
                try {
                    infoList = await window.moebox.getInfoListByVidList(vids);
                } catch (error) {
                    console.error('[history.js] 加载历史影视信息失败:', error);
                    break;
                }
                if (epoch !== loadEpoch) return;

                const infoMap = new Map();
                (infoList || []).forEach((info) => {
                    infoMap.set(String(info.vid), info);
                });

                const missing = pageItems
                    .filter((item) => !infoMap.has(String(item.vid)))
                    .map((item) => item.vid);

                if (missing.length > 0) {
                    window.Store.removeHistoryObjects(missing);
                    historyList = window.Store.getHistoryObjectsList();
                    rebuildFilteredList();
                    resetBody();
                    epoch = loadEpoch;
                    loadingEpoch = epoch;
                    continue;
                }

                const beforeCards = historyCards().length;
                const fragment = document.createDocumentFragment();
                pageItems.forEach((item) => {
                    const info = infoMap.get(String(item.vid));
                    if (!info) return;

                    const card = window.Posters.createCard(info, {
                        'data-site': item.site,
                        'data-play-index': item.playIndex,
                        'data-episode-name': item.episodeName || '',
                        'data-episode-url': item.episodeUrl || '',
                        'meta-text': historyMetaText(item),
                        ...progressAttributes(item)
                    });
                    renderedVids.add(String(item.vid));
                    fragment.appendChild(card);
                });

                if (loadMoreButton) {
                    body.insertBefore(fragment, loadMoreButton);
                } else {
                    body.appendChild(fragment);
                }

                renderedCount += pageItems.length;
                window.Posters.fillPosterUrlsLater(vids);
                updateLoadMoreButton();
                updateEmptyState();

                if (options.focusNew) {
                    focus.moveToItem(gridItems(), beforeCards);
                }
                break;
            }
        } finally {
            if (loadingEpoch === epoch) {
                loadingEpoch = -1;
                updateLoadMoreButton();
                updateEmptyState();
            }
        }
    }

    async function reloadList() {
        rebuildFilteredList();
        resetBody();
        await loadNextPage();
        if (gridItems().length > 0) {
            focus.focusFirst(gridItems());
        } else {
            focus.focusFirst(toolbarItems());
        }
    }

    function setFilter(filter) {
        if (currentFilter === filter) return;
        currentFilter = filter;
        updateFilterButtons();
        reloadList();
    }

    /* ======================== 卡片属性 ======================== */

    /** 把秒数格式化为 MM:SS / H:MM:SS */
    function formatDuration(seconds) {
        return window.utils.formatDuration(seconds);
    }

    function historyMetaText(item) {
        const parts = [];
        if (item.episodeName) parts.push(item.episodeName);
        const relative = window.utils.formatRelativeTime(item.updatedAt);
        if (relative) parts.push(relative);
        return parts.join(' · ');
    }

    /** 根据历史记录生成进度展示属性（没有进度时不附加） */
    function progressAttributes(item) {
        if (!item || !(item.duration > 0)) return {};

        if (item.completed) {
            return {
                progress: '100',
                'progress-text': '已看完',
                'progress-completed': ''
            };
        }

        if (!(item.time > 0)) return {};

        const percent = Math.min(100, (item.time / item.duration) * 100);
        return {
            progress: String(percent),
            'progress-text': `已看 ${formatDuration(item.time)} / ${formatDuration(item.duration)}`
        };
    }

    /* ======================== 删除模式 / 弹窗 ======================== */

    function setManageMode(enabled) {
        manageMode = enabled;
        const button = manageButton();
        if (button) {
            button.textContent = enabled ? '取消删除' : '删除';
            button.toggleAttribute('selected', enabled);
        }
        const hint = pageHint();
        if (hint) {
            hint.textContent = enabled
                ? '删除模式：确认键删除选中记录 · 返回键退出删除模式'
                : '按返回键回到上一页 · 选择「删除」可删除单条记录';
        }
    }

    function openConfirm(message, onConfirm, confirmText = '删除') {
        const dialog = dialogEl();
        if (!dialog) return;

        const messageEl = dialog.querySelector('.confirm-message');
        if (messageEl) messageEl.textContent = message;
        const confirmButton = dialog.querySelector('text-btn[data-dialog-action="delete"]');
        if (confirmButton) confirmButton.textContent = confirmText;
        dialogConfirm = onConfirm;
        dialogReturnFocus = focus.current;
        dialogOpen = true;
        dialog.setAttribute('open', '');
        focus.moveToItem(dialogItems(), 0);
    }

    function closeConfirm(restoreFocus = true) {
        const dialog = dialogEl();
        if (dialog) dialog.removeAttribute('open');
        dialogOpen = false;
        dialogConfirm = null;

        if (restoreFocus && dialogReturnFocus && dialogReturnFocus.isConnected) {
            focus.set(dialogReturnFocus);
        } else if (gridItems().length > 0) {
            focus.focusFirst(gridItems());
        } else {
            focus.focusFirst(toolbarItems());
        }
        dialogReturnFocus = null;
    }

    function activateDialogAction() {
        const action = focus.current ? focus.current.getAttribute('data-dialog-action') : null;
        if (action === 'delete') {
            const callback = dialogConfirm;
            closeConfirm(false);
            if (callback) callback();
        } else {
            closeConfirm();
        }
    }

    function removeHistoryVids(vids) {
        if (!Array.isArray(vids) || vids.length === 0) return;

        window.Store.removeHistoryObjects(vids);
        historyList = window.Store.getHistoryObjectsList();
        rebuildFilteredList();

        vids.forEach((vid) => {
            renderedVids.delete(String(vid));
            const card = pageBody().querySelector(`poster-card[data-vid="${CSS.escape(String(vid))}"]`);
            if (card) card.remove();
        });

        // 重新计算已渲染前缀长度，保证「加载更多」的起点正确
        renderedCount = 0;
        for (const item of filteredList) {
            if (!renderedVids.has(String(item.vid))) break;
            renderedCount++;
        }

        updateLoadMoreButton();
        updateEmptyState();

        if (historyCards().length === 0) {
            setManageMode(false);
            focus.focusFirst(toolbarItems());
        } else {
            focus.focusFirst(gridItems());
        }
    }

    function clearAllHistory() {
        window.Store.clearHistoryObjects();
        historyList = [];
        filteredList = [];
        setManageMode(false);
        resetBody();
        updateEmptyState();
        focus.focusFirst(toolbarItems());
    }

    /* ======================== 方向移动 ======================== */

    function moveInDialog(step) {
        const items = dialogItems();
        const index = items.indexOf(focus.current);
        if (index < 0) return false;
        const next = index + step;
        if (next < 0 || next >= items.length) return false;
        focus.set(items[next]);
        return true;
    }

    function handleUp() {
        if (dialogOpen) {
            moveInDialog(-1);
            return;
        }
        if (focus.isIn(pageBody())) {
            if (!focus.moveGrid(pageBody(), gridItems(), 0, -1)) {
                focus.moveToGroup(toolbarItems(), 0);
            }
        }
    }

    function handleDown() {
        if (dialogOpen) {
            moveInDialog(1);
            return;
        }
        if (focus.isIn(toolbar())) {
            const items = gridItems();
            if (items.length > 0) focus.moveToItem(items, 0);
            return;
        }
        if (focus.isIn(pageBody())) {
            focus.moveGrid(pageBody(), gridItems(), 0, 1);
        }
    }

    function handleLeft() {
        if (dialogOpen) {
            moveInDialog(-1);
            return;
        }
        if (focus.isIn(toolbar())) {
            focus.moveList(toolbarItems(), -1);
            return;
        }
        focus.moveGrid(pageBody(), gridItems(), -1, 0);
    }

    function handleRight() {
        if (dialogOpen) {
            moveInDialog(1);
            return;
        }
        if (focus.isIn(toolbar())) {
            focus.moveList(toolbarItems(), 1);
            return;
        }
        focus.moveGrid(pageBody(), gridItems(), 1, 0);
    }

    /* ======================== 确认 / 返回 ======================== */

    function navigateToDetail(card) {
        const vid = card.getAttribute('data-vid');
        if (!vid) return;

        window.Store.setCurrentVid(vid);
        window.Store.setCurrentSite(card.getAttribute('data-site') || '');
        window.Store.setCurrentPlayIndex(card.getAttribute('data-play-index') || '');
        window.Store.setCurrentEpisodeName(card.getAttribute('data-episode-name') || '');
        window.Store.setCurrentEpisodeUrl(card.getAttribute('data-episode-url') || '');
        window.utils.gotoPage('history.html', 'detail.html');
    }

    function handleConfirm() {
        if (dialogOpen) {
            activateDialogAction();
            return;
        }

        const element = focus.current;
        if (!element) return;

        if (focus.isIn(toolbar())) {
            const filter = element.getAttribute('data-filter');
            if (filter) {
                setFilter(filter);
                return;
            }

            const action = element.getAttribute('data-action');
            if (action === 'manage') {
                setManageMode(!manageMode);
                return;
            }
            if (action === 'clear') {
                openConfirm('确定清空全部观看历史？该操作不可恢复。', clearAllHistory, '清空');
                return;
            }
            return;
        }

        if (element.dataset.action === 'load_more') {
            loadNextPage({ focusNew: true });
            return;
        }

        if (element.tagName !== 'POSTER-CARD') return;

        if (manageMode) {
            const title = element.getAttribute('title') || '这条记录';
            const vid = element.getAttribute('data-vid');
            openConfirm(`删除《${title}》的观看记录？`, () => removeHistoryVids([vid]));
            return;
        }

        navigateToDetail(element);
    }

    function handleBack() {
        if (dialogOpen) {
            closeConfirm();
            return;
        }
        if (manageMode) {
            setManageMode(false);
            return;
        }
        window.utils.backPage();
    }

    /* ======================== 启动 ======================== */

    async function initCards() {
        updateFilterButtons();
        setManageMode(false);
        historyList = window.Store.getHistoryObjectsList();
        rebuildFilteredList();

        await loadNextPage();
        if (gridItems().length > 0) {
            focus.focusFirst(gridItems());
        } else {
            focus.focusFirst(toolbarItems());
        }
    }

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
        init: initCards
    });
})();
