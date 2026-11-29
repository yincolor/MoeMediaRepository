/**
 * history.js — history.html 页面控制器
 *
 * 焦点规则：
 *   - page-body 区域：按 grid 列数上下左右移动
 *   - gp:confirm：点击卡片 → 携带记住的站点与剧集跳转详情页
 *   - gp:back：返回上一页
 */
(function () {
    'use strict';

    const focus = new window.FocusController();

    function pageBody() {
        return document.querySelector('.page-body');
    }

    function historyCards() {
        return window.Posters.cards(pageBody());
    }

    /* ======================== 方向移动 ======================== */

    function handleUp() {
        focus.moveGrid(pageBody(), historyCards(), 0, -1);
    }

    function handleDown() {
        focus.moveGrid(pageBody(), historyCards(), 0, 1);
    }

    function handleLeft() {
        focus.moveGrid(pageBody(), historyCards(), -1, 0);
    }

    function handleRight() {
        focus.moveGrid(pageBody(), historyCards(), 1, 0);
    }

    /* ======================== 确认 / 返回 ======================== */

    function handleConfirm() {
        const element = focus.current;
        if (!element || element.tagName !== 'POSTER-CARD') return;

        const vid = element.getAttribute('data-vid');
        if (!vid) return;

        window.Store.setCurrentVid(vid);
        const site = element.getAttribute('data-site');
        const playIndex = element.getAttribute('data-play-index');
        if (site) window.Store.setCurrentSite(site);
        if (playIndex) window.Store.setCurrentPlayIndex(playIndex);
        window.utils.gotoPage('history.html', 'detail.html');
    }

    function handleBack() {
        window.utils.backPage();
    }

    /* ======================== 历史卡片渲染 ======================== */

    async function initCards() {
        const body = pageBody();
        if (!body) return;

        const historyList = window.Store.getHistoryObjectsList();
        const historyVids = historyList.map((item) => item.vid);
        if (historyVids.length === 0) {
            window.Posters.render(body, []);
            return;
        }

        const infoList = await window.moebox.getInfoListByVidList(historyVids);
        const infoMap = {};
        (infoList || []).forEach((info) => {
            infoMap[info.vid] = info;
        });

        // 按历史顺序（最近观看在前）渲染卡片
        body.innerHTML = '';
        historyList.forEach((item) => {
            const info = infoMap[item.vid];
            if (!info) return;
            body.appendChild(window.Posters.createCard(info, {
                'data-site': item.site,
                'data-play-index': item.playIndex
            }));
        });
        window.Posters.updateEmptyState(body);

        window.Posters.fillPosterUrlsLater(historyVids);
        focus.focusFirst(historyCards());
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
        init: initCards
    });
})();
