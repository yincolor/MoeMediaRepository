/**
 * detail.js — detail.html 页面控制器
 *
 * 焦点分区：
 *   - .control-bar（收藏 / 开始播放）
 *   - .site-container（播放来源站点）
 *   - .series-container（剧集列表，网格）
 *
 * 功能：
 *   - 展示海报、名称、类型、地区、年份、标签、简介
 *   - 收藏 / 取消收藏（localStorage）
 *   - 切换站点 → 刷新剧集列表
 *   - 选择剧集 → 写入播放上下文与历史 → 跳转播放页
 *   - 从观看历史进入时，恢复上次的站点与剧集
 */
(function () {
    'use strict';

    const focus = new window.FocusController();

    let currentVid = null;
    let playlists = null;
    let currentSite = null;
    let seriesData = null;
    let siteCfg = null;

    /* ======================== DOM 查询 ======================== */

    function controlBar() {
        return document.querySelector('.control-bar');
    }

    function siteContainer() {
        return document.querySelector('.site-container');
    }

    function seriesContainer() {
        return document.querySelector('.series-container');
    }

    function controlBarItems() {
        return Array.from(document.querySelectorAll('.control-bar icon-btn'));
    }

    function siteItems() {
        return Array.from(document.querySelectorAll('.site-container text-btn'));
    }

    function seriesItems() {
        return Array.from(document.querySelectorAll('.series-container text-btn'));
    }

    /* ======================== 方向移动 ======================== */

    function handleUp() {
        if (focus.isIn(seriesContainer())) {
            if (!focus.moveGrid(seriesContainer(), seriesItems(), 0, -1)) {
                const index = seriesItems().indexOf(focus.current);
                focus.moveToGroup(siteItems(), index);
            }
            return;
        }

        if (focus.isIn(siteContainer())) {
            focus.moveToGroup(controlBarItems(), siteItems().indexOf(focus.current));
        }
    }

    function handleDown() {
        if (focus.isIn(controlBar())) {
            focus.moveToGroup(siteItems(), controlBarItems().indexOf(focus.current));
            return;
        }

        if (focus.isIn(siteContainer())) {
            const series = seriesItems();
            if (series.length === 0) return;

            const columns = window.FocusController.getColumns(seriesContainer());
            focus.moveToItem(series, Math.min(siteItems().indexOf(focus.current), columns - 1));
            return;
        }

        if (focus.isIn(seriesContainer())) {
            focus.moveGrid(seriesContainer(), seriesItems(), 0, 1);
        }
    }

    function handleLeft() {
        moveInCurrentGroup(-1);
    }

    function handleRight() {
        moveInCurrentGroup(1);
    }

    function currentGroup() {
        if (focus.isIn(controlBar())) return { container: controlBar(), items: controlBarItems() };
        if (focus.isIn(siteContainer())) return { container: siteContainer(), items: siteItems() };
        if (focus.isIn(seriesContainer())) return { container: seriesContainer(), items: seriesItems() };
        return null;
    }

    function moveInCurrentGroup(step) {
        const group = currentGroup();
        if (!group) return;
        focus.moveGrid(group.container, group.items, step, 0);
    }

    /* ======================== 确认 / 返回 ======================== */

    function handleConfirm() {
        const element = focus.current;
        if (!element) return;

        const action = element.getAttribute('data-action');
        if (action === 'toggle_favorite') {
            toggleFavorite();
            return;
        }
        if (action === 'play') {
            if (currentSite && seriesData && seriesData.length > 0) {
                playSeries(0);
            }
            return;
        }

        if (focus.isIn(siteContainer())) {
            switchSite(element.getAttribute('data-site-name'));
            return;
        }

        if (focus.isIn(seriesContainer())) {
            const seriesIndex = seriesItems().indexOf(element);
            if (seriesData && seriesData[seriesIndex]) {
                playSeries(seriesIndex);
            }
        }
    }

    function handleBack() {
        window.utils.backPage();
    }

    /* ======================== 收藏 / 播放 ======================== */

    function toggleFavorite() {
        if (!currentVid) return;
        if (window.Store.isFavoriteVid(currentVid)) {
            window.Store.delFavoriteVid(currentVid);
        } else {
            window.Store.addFavoriteVid(currentVid);
        }
        updateFavoriteButtonState();
    }

    function updateFavoriteButtonState() {
        const button = document.querySelector('.favorite-btn');
        if (!button) return;
        const isFavorite = !!currentVid && window.Store.isFavoriteVid(currentVid);
        const label = isFavorite ? '已收藏' : '未收藏';
        button.setAttribute('icon-name', label);
        button.textContent = label;
    }

    function playSeries(seriesIndex) {
        const item = seriesData[seriesIndex];
        if (!item) return;

        localStorage.setItem('playingM3U8Url', item.url);
        window.Store.setCurrentSite(currentSite);
        window.Store.setCurrentPlayIndex(seriesIndex);
        if (currentVid) {
            window.Store.addHistoryObject(currentVid, currentSite, seriesIndex);
        }
        window.utils.gotoPage('detail.html', 'play.html');
    }

    /* ======================== 播放链接解析 ======================== */

    /**
     * 解析播放链接文本：
     * 格式：`集名$m3u8URL#集名$m3u8URL`，多个分组用 `$$$` 分隔
     * @param {string} urlListStr - 播放链接文本
     * @returns {Array<{name: string, url: string}>} - 剧集列表
     */
    function parsePlayList(urlListStr) {
        if (!urlListStr) return [];

        return urlListStr.split('$$$')
            .flatMap((group) => group.split('#'))
            .map((episode) => episode.trim().split('$'))
            .filter((parts) => parts.length >= 2)
            .map(([name, url]) => ({
                name: name.trim(),
                url: (url || '').trim()
            }))
            .filter((item) => item.url && item.url.toLowerCase().endsWith('.m3u8'));
    }

    /* ======================== 渲染 ======================== */

    function renderVideoInfo(info) {
        const titleEl = document.querySelector('.page-header .title');
        const infoEl = document.querySelector('.page-header .info');
        const introEl = document.querySelector('.page-header .intro');

        if (titleEl) titleEl.textContent = info.name || '未知标题';

        if (infoEl) {
            const metaParts = [info.media_type, info.area, info.year].filter(Boolean);
            const tags = Array.isArray(info.tags) ? info.tags.filter(Boolean) : [];

            // 逐段用 textContent 构建，避免数据库字段被当作 HTML 解析
            infoEl.textContent = '';
            metaParts.forEach((part) => {
                const span = document.createElement('span');
                span.className = 'info-chip';
                span.textContent = part;
                infoEl.appendChild(span);
            });
            tags.forEach((tag) => {
                const span = document.createElement('span');
                span.className = 'info-tag';
                span.textContent = tag;
                infoEl.appendChild(span);
            });
            if (metaParts.length === 0 && tags.length === 0) {
                const span = document.createElement('span');
                span.className = 'info-chip';
                span.textContent = '暂无分类信息';
                infoEl.appendChild(span);
            }
        }

        if (introEl) introEl.textContent = info.intro || '暂无简介';
    }

    function getSiteTitleBySiteName(siteName) {
        if (siteCfg && siteCfg[siteName] && siteCfg[siteName].title) {
            return siteCfg[siteName].title;
        }
        return siteName;
    }

    function renderSiteList(sites) {
        const container = siteContainer();
        if (!container) return;

        container.innerHTML = '';
        sites.forEach((site, index) => {
            const button = document.createElement('text-btn');
            button.textContent = getSiteTitleBySiteName(site);
            button.setAttribute('data-site-name', site);
            if (index === 0) {
                button.setAttribute('selected', '');
            }
            container.appendChild(button);
        });
    }

    function renderSeriesList(series, focusIndex) {
        const container = seriesContainer();
        if (!container) return;

        container.innerHTML = '';
        series.forEach((item, index) => {
            const button = document.createElement('text-btn');
            button.textContent = item.name;
            button.setAttribute('data-index', index);
            container.appendChild(button);
        });

        const items = seriesItems();
        if (items.length > 0) {
            focus.moveToItem(items, focusIndex || 0);
        }
    }

    function switchSite(siteName, focusIndex = 0) {
        siteItems().forEach((item) => {
            if (item.getAttribute('data-site-name') === siteName) {
                item.setAttribute('selected', '');
            } else {
                item.removeAttribute('selected');
            }
        });

        currentSite = siteName;
        if (playlists && playlists[currentVid]) {
            seriesData = parsePlayList(playlists[currentVid][siteName]);
            renderSeriesList(seriesData, focusIndex);
        }
    }

    /* ======================== 数据加载 ======================== */

    async function loadVideoDetail() {
        currentVid = window.Store.getCurrentVid();
        if (!currentVid) {
            console.error('[detail.js] 未找到 vid');
            return;
        }

        try {
            siteCfg = await window.moebox.getSiteCfg();

            const infoList = await window.moebox.getInfoListByVidList([currentVid]);
            if (infoList && infoList.length > 0) {
                renderVideoInfo(infoList[0]);
            }

            window.utils.getPosterObjectUrl([currentVid], (vid, posterUrl) => {
                const poster = document.querySelector('.poster-container img');
                if (poster && posterUrl) {
                    poster.src = posterUrl;
                }
            });
            const posterImage = document.querySelector('.poster-container img');
            if (posterImage) {
                posterImage.setAttribute('data-vid', String(currentVid));
            }

            playlists = await window.moebox.getPlaylistsListByVidList([currentVid]);
            const sitePlaylists = playlists && playlists[currentVid];
            if (sitePlaylists) {
                const sites = Object.keys(sitePlaylists);
                if (sites.length > 0) {
                    renderSiteList(sites);

                    // 从观看历史进入时，恢复上次的站点与剧集
                    const lastSite = window.Store.getCurrentSite();
                    const lastPlayIndex = parseInt(window.Store.getCurrentPlayIndex(), 10);
                    const initialSite = (lastSite && sites.includes(lastSite)) ? lastSite : sites[0];
                    const initialPlayIndex = Number.isInteger(lastPlayIndex) && lastPlayIndex >= 0
                        ? lastPlayIndex
                        : 0;
                    switchSite(initialSite, initialPlayIndex);
                }
            }

            updateFavoriteButtonState();
        } catch (error) {
            console.error('[detail.js] 加载影视详情失败:', error);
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
            focus.moveToItem(controlBarItems(), 0);
            await loadVideoDetail();
        }
    });
})();
