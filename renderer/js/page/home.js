/**
 * home.js — home.html 页面控制器
 *
 * 焦点规则：
 *   - titlebar 区域：左右方向在按钮间移动
 *   - page-body 区域：按 grid 列数上下左右移动
 *   - titlebar ↔ page-body：通过上 / 下键切换
 *   - gp:confirm：触发当前焦点元素的动作
 *   - gp:back：不响应
 */
(function () {
    'use strict';

    const focus = new window.FocusController();

    /* ======================== DOM 查询 ======================== */

    function titlebarItems() {
        return Array.from(document.querySelectorAll('.titlebar > .item'));
    }

    function titlebar() {
        return document.querySelector('.titlebar');
    }

    function pageBody() {
        return document.querySelector('.page-body');
    }

    function favoriteCards() {
        return window.Posters.cards(pageBody());
    }

    /* ======================== 方向移动 ======================== */

    function handleUp() {
        const cards = favoriteCards();
        if (focus.isIn(pageBody())) {
            if (!focus.moveGrid(pageBody(), cards, 0, -1)) {
                // 已在卡片第一行 → 回到 titlebar，尽量保持列位置
                const index = cards.indexOf(focus.current);
                const items = titlebarItems();
                if (index >= 0 && items.length > 0) {
                    focus.moveToItem(items, index);
                }
            }
        }
    }

    function handleDown() {
        const cards = favoriteCards();
        if (cards.length === 0) return;

        if (focus.isIn(titlebar())) {
            const titleIndex = titlebarItems().indexOf(focus.current);
            const columns = window.FocusController.getColumns(pageBody());
            // moveToItem 内部会收敛到合法下标，收藏较少时不会越界
            focus.moveToItem(cards, Math.min(titleIndex, columns - 1));
            return;
        }

        focus.moveGrid(pageBody(), cards, 0, 1);
    }

    function handleLeft() {
        if (focus.isIn(pageBody())) {
            focus.moveGrid(pageBody(), favoriteCards(), -1, 0);
            return;
        }
        focus.moveList(titlebarItems(), -1);
    }

    function handleRight() {
        if (focus.isIn(pageBody())) {
            focus.moveGrid(pageBody(), favoriteCards(), 1, 0);
            return;
        }
        focus.moveList(titlebarItems(), 1);
    }

    /* ======================== 确认键 ======================== */

    function handleConfirm() {
        const element = focus.current;
        if (!element) return;

        if (element.tagName === 'ICON-BTN') {
            switch (element.dataset.action) {
                case 'goto_page':
                    window.utils.gotoPage('home.html', element.dataset.page);
                    break;
                case 'exit_app':
                    window.utils.exitApp();
                    break;
                default:
                    console.log('[home.js] 未知操作:', element.dataset.action);
                    break;
            }
            return;
        }

        if (element.tagName === 'POSTER-CARD') {
            window.Store.setCurrentVid(element.getAttribute('data-vid'));
            window.utils.gotoPage('home.html', 'detail.html');
        }
    }

    /* ======================== 收藏卡片 ======================== */

    async function initCards() {
        const body = pageBody();
        const favoriteVids = window.Store.getFavoriteVids();

        if (favoriteVids.length === 0) {
            window.Posters.render(body, []);
            return;
        }

        const infoList = await window.moebox.getInfoListByVidList(favoriteVids);
        window.Posters.render(body, infoList || []);
        window.Posters.fillPosterUrlsLater(favoriteVids);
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
            confirm: handleConfirm
        },
        init: async () => {
            focus.moveToItem(titlebarItems(), 0);
            await initCards();
        }
    });
})();
