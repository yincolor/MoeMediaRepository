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

    const focus = new window.FocusController({
        onChange(element) {
            if (!element || !seriesContainer() || !seriesContainer().contains(element)) return;
            const index = seriesItems().indexOf(element);
            if (index < 0 || !Array.isArray(seriesData)) return;
            selectedSeriesIndex = index;
            updateLastWatchHint(seriesData[index], index);
            updatePlayButtonLabel(seriesData[index], index);
        }
    });

    let currentVid = null;
    let playlists = null;
    let currentSite = null;
    let seriesData = null;
    let siteCfg = null;
    let selectedSeriesIndex = 0;
    let progressResolver = null;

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
        if (action === 'play' || action === 'play_from_start') {
            if (currentSite && seriesData && seriesData.length > 0) {
                playSeries(currentSeriesIndex(), { fromStart: action === 'play_from_start' });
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

    /** 当前焦点所在剧集；焦点不在剧集区时退回上次选中的剧集 */
    function currentSeriesIndex() {
        if (focus.isIn(seriesContainer())) {
            const index = seriesItems().indexOf(focus.current);
            if (index >= 0) return index;
        }
        return selectedSeriesIndex;
    }

    function playSeries(seriesIndex, options = {}) {
        const item = seriesData[seriesIndex];
        if (!item) return;

        localStorage.setItem('playingM3U8Url', item.url);
        window.Store.setCurrentSite(currentSite);
        window.Store.setCurrentPlayIndex(seriesIndex);
        window.Store.setCurrentEpisodeName(item.name);
        window.Store.setCurrentEpisodeUrl(item.url);
        window.Store.setPlayFromStart(Boolean(options.fromStart));
        if (currentVid) {
            window.Store.addHistoryObject(currentVid, currentSite, seriesIndex, {
                name: item.name,
                url: item.url
            });
        }
        window.utils.gotoPage('detail.html', 'play.html');
    }

    /* ======================== 剧集进度 / 上次观看 ======================== */

    function getEpisodeProgress(item, index) {
        if (!currentVid || !currentSite || !item) return null;
        if (!progressResolver) {
            progressResolver = window.Store.createHistoryProgressResolver(currentVid, currentSite);
        }
        return progressResolver(index, item.name, item.url);
    }

    function updateLastWatchHint(item, index) {
        const hint = document.querySelector('.last-watch');
        if (!hint) return;

        if (!item) {
            hint.textContent = '';
            return;
        }

        const label = item.name || `第${index + 1}集`;
        const progress = getEpisodeProgress(item, index);
        if (!progress) {
            hint.textContent = `${label} · 尚未观看`;
            return;
        }
        if (progress.completed) {
            hint.textContent = `${label} · 已看完，播放将从头开始`;
            return;
        }

        const current = window.utils.formatDuration(progress.time);
        const total = window.utils.formatDuration(progress.duration);
        hint.textContent = `上次看到 ${label} · ${current} / ${total}`;
    }

    function updatePlayButtonLabel(item, index) {
        const button = document.querySelector('.play-btn');
        if (!button) return;
        const progress = getEpisodeProgress(item, index);
        button.textContent = progress && !progress.completed ? '继续播放' : '开始播放';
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
            button.setAttribute('data-index', index);

            const name = document.createElement('span');
            name.textContent = item.name;
            button.appendChild(name);

            const progress = getEpisodeProgress(item, index);
            if (progress) {
                const badge = document.createElement('span');
                badge.className = 'series-badge';
                badge.textContent = progress.completed
                    ? '已看完'
                    : `${Math.round((progress.time / progress.duration) * 100)}%`;
                button.appendChild(badge);
            }
            container.appendChild(button);
        });

        const items = seriesItems();
        if (items.length > 0) {
            selectedSeriesIndex = Math.min(Math.max(Number(focusIndex) || 0, 0), items.length - 1);
            focus.moveToItem(items, selectedSeriesIndex);
        } else {
            selectedSeriesIndex = 0;
            updateLastWatchHint(null, 0);
            updatePlayButtonLabel(null, 0);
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
        progressResolver = window.Store.createHistoryProgressResolver(currentVid, currentSite);
        if (playlists && playlists[currentVid]) {
            seriesData = window.utils.parsePlayList(playlists[currentVid][siteName]);
            renderSeriesList(seriesData, focusIndex);

            const item = seriesData[selectedSeriesIndex];
            window.Store.setCurrentSite(siteName);
            window.Store.setCurrentPlayIndex(selectedSeriesIndex);
            window.Store.setCurrentEpisodeName(item ? item.name : '');
            window.Store.setCurrentEpisodeUrl(item ? item.url : '');
            updateLastWatchHint(item, selectedSeriesIndex);
            updatePlayButtonLabel(item, selectedSeriesIndex);
        }
    }

    /** 根据历史里保存的剧集名称/URL 找到新列表中的下标，失败时退回旧下标 */
    function findEpisodeIndex(series, historyEntry) {
        if (!Array.isArray(series) || series.length === 0) return 0;
        if (!historyEntry) return 0;

        if (historyEntry.episodeName) {
            const byName = series.findIndex((item) => item.name === historyEntry.episodeName);
            if (byName >= 0) return byName;
        }
        if (historyEntry.episodeUrl) {
            const byUrl = series.findIndex((item) => item.url === historyEntry.episodeUrl);
            if (byUrl >= 0) return byUrl;
        }

        const fallback = parseInt(historyEntry.playIndex, 10);
        return Number.isInteger(fallback) && fallback >= 0
            ? Math.min(fallback, series.length - 1)
            : 0;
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

                    // 仅当当前影视存在观看历史时，恢复上次站点与剧集；否则从第一集开始
                    const historyEntry = window.Store.getHistoryObject(currentVid);
                    const lastSite = historyEntry && historyEntry.site;
                    const initialSite = (lastSite && sites.includes(lastSite)) ? lastSite : sites[0];
                    const initialSeries = window.utils.parsePlayList(sitePlaylists[initialSite]);
                    const initialPlayIndex = findEpisodeIndex(initialSeries, historyEntry);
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
