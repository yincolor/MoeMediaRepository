/**
 * store.js - 渲染进程本地状态存储
 *
 * 集中管理收藏、观看历史、当前播放上下文等 localStorage 数据，
 * 页面只通过 window.Store 访问，不再各自拼 key / JSON.parse。
 */
(function (global) {
    'use strict';

    const KEYS = {
        favoriteVids: 'favoriteVids',
        historyObjects: 'historyObjects',
        currentVid: 'currentVid',
        currentSite: 'currentSite',
        currentPlayIndex: 'currentPlayIndex',
        catalogFilter: 'catalogFilter',
        catalogPosition: 'catalogPosition'
    };

    function readJson(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (error) {
            console.warn(`[Store] 读取 ${key} 失败，使用默认值`, error);
            return fallback;
        }
    }

    function writeJson(key, value) {
        localStorage.setItem(key, JSON.stringify(value));
    }

    /* ======================== 收藏 ======================== */

    function getFavoriteVids() {
        return readJson(KEYS.favoriteVids, []);
    }

    function setFavoriteVids(vids) {
        writeJson(KEYS.favoriteVids, [...new Set(vids)]);
    }

    function addFavoriteVid(vid) {
        const favoriteVids = getFavoriteVids();
        favoriteVids.push(vid);
        setFavoriteVids(favoriteVids);
    }

    function delFavoriteVid(vid) {
        setFavoriteVids(getFavoriteVids().filter((id) => String(id) !== String(vid)));
    }

    function isFavoriteVid(vid) {
        return getFavoriteVids().some((id) => String(id) === String(vid));
    }

    /* ======================== 观看历史 ======================== */

    /** { maxIndex, vids: { [vid]: { index, site, playIndex } } } */
    function getHistoryObjects() {
        return readJson(KEYS.historyObjects, { maxIndex: 0, vids: {} });
    }

    function setHistoryObjects(historyObjects) {
        writeJson(KEYS.historyObjects, historyObjects);
    }

    function addHistoryObject(vid, site, playIndex) {
        const historyObjects = getHistoryObjects();
        historyObjects.vids[vid] = { index: historyObjects.maxIndex, site, playIndex };
        historyObjects.maxIndex++;
        setHistoryObjects(historyObjects);
    }

    function getHistoryObjectsList() {
        const historyObjects = getHistoryObjects();
        const list = [];
        for (const vid of Object.keys(historyObjects.vids)) {
            const item = historyObjects.vids[vid];
            list.push({ vid, site: item.site, playIndex: item.playIndex, index: item.index });
        }
        list.sort((a, b) => b.index - a.index);
        return list;
    }

    /* ======================== 目录筛选条件 ======================== */

    /** 已确认的目录筛选条件；未保存或数据非法时返回 null */
    function getCatalogFilter() {
        const filter = readJson(KEYS.catalogFilter, null);
        if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
            return null;
        }
        return filter;
    }

    function setCatalogFilter(filter) {
        if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
            return;
        }
        writeJson(KEYS.catalogFilter, filter);
    }

    function clearCatalogFilter() {
        localStorage.removeItem(KEYS.catalogFilter);
    }

    /** 目录页浏览位置：{ vid, page }，用于从详情页返回时恢复焦点 */
    function getCatalogPosition() {
        const position = readJson(KEYS.catalogPosition, null);
        if (!position || typeof position !== 'object') return null;
        const page = Number(position.page);
        if (!position.vid || !Number.isFinite(page) || page < 1) return null;
        return { vid: String(position.vid), page: Math.floor(page) };
    }

    function setCatalogPosition(position) {
        if (!position || !position.vid) return;
        const page = Math.max(1, Math.floor(Number(position.page) || 1));
        writeJson(KEYS.catalogPosition, { vid: String(position.vid), page });
    }

    function clearCatalogPosition() {
        localStorage.removeItem(KEYS.catalogPosition);
    }

    /* ======================== 当前播放上下文 ======================== */

    function getCurrentVid() {
        return localStorage.getItem(KEYS.currentVid);
    }

    function setCurrentVid(vid) {
        localStorage.setItem(KEYS.currentVid, vid);
    }

    function getCurrentSite() {
        return localStorage.getItem(KEYS.currentSite);
    }

    function setCurrentSite(site) {
        localStorage.setItem(KEYS.currentSite, site);
    }

    function getCurrentPlayIndex() {
        return localStorage.getItem(KEYS.currentPlayIndex);
    }

    function setCurrentPlayIndex(index) {
        localStorage.setItem(KEYS.currentPlayIndex, index);
    }

    global.Store = {
        KEYS,
        getFavoriteVids,
        setFavoriteVids,
        addFavoriteVid,
        delFavoriteVid,
        isFavoriteVid,
        getHistoryObjects,
        setHistoryObjects,
        addHistoryObject,
        getHistoryObjectsList,
        getCurrentVid,
        setCurrentVid,
        getCurrentSite,
        setCurrentSite,
        getCurrentPlayIndex,
        setCurrentPlayIndex,
        getCatalogFilter,
        setCatalogFilter,
        clearCatalogFilter,
        getCatalogPosition,
        setCatalogPosition,
        clearCatalogPosition
    };
})(window);
