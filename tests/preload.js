/**
 * tests/preload.js - 冒烟测试用 preload 桩
 *
 * 不连接真实数据库：注入固定的影视/播放数据，并预置 localStorage，
 * 使各页面可以在无主进程业务逻辑的情况下独立加载验证。
 */
const { contextBridge } = require('electron');

function day(offset) {
    const d = new Date();
    d.setDate(d.getDate() - offset);
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const date = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${month}-${date}`;
}

const INFOS = [
    { vid: 101, name: '测试动画', media_type: '动画', area: '日本', year: '2024', tags: ['奇幻', '冒险'], intro: '测试简介一' },
    { vid: 102, name: '测试电影', media_type: '电影', area: '美国', year: '2023', tags: ['动作'], intro: '测试简介二' },
    { vid: 103, name: '测试剧集', media_type: '电视剧', area: '中国', year: '2022', tags: [], intro: '测试简介三' }
];

// 推荐页候选数据：均带相同的 Top3 标签，排除历史后仍足够选出 10 个
const RECOMMEND = Array.from({ length: 12 }, (_, index) => ({
    vid: 201 + index,
    name: `推荐测试${index + 1}`,
    media_type: '动画',
    area: '日本',
    year: '2024',
    tags: ['奇幻', '冒险', '动作'],
    intro: '推荐测试简介'
}));
INFOS.push(...RECOMMEND);

const PLAYLISTS = {
    101: {
        siteA: '第1集$https://example.com/ep1.m3u8#第2集$https://example.com/ep2.m3u8'
    }
};

const RECENT = [
    { vid: 101, pubdate: day(0), time: `${day(0)} 10:00:00` },
    { vid: 102, pubdate: day(1), time: `${day(1)} 10:00:00` },
    { vid: 103, pubdate: day(3), time: `${day(3)} 10:00:00` }
];

localStorage.setItem('favoriteVids', JSON.stringify([101, 102, 103]));
window.__posterRequestResolved = false;
localStorage.setItem('currentVid', '101');
localStorage.setItem('currentSite', 'siteA');
localStorage.setItem('currentPlayIndex', '0');
localStorage.setItem('currentEpisodeName', '');
localStorage.setItem('currentEpisodeUrl', '');
localStorage.setItem('playFromStart', '0');
// 用空对象覆盖，导入时会清掉上一次测试残留的进度
localStorage.setItem('historyProgress', JSON.stringify({}));
localStorage.setItem('historyObjects', JSON.stringify({
    maxIndex: 2,
    vids: {
        101: {
            index: 1, site: 'siteA', playIndex: 0,
            updatedAt: Date.now() - 2 * 86400000,
            progress: { siteA: { 0: { time: 1200, duration: 3600, completed: false } } }
        },
        102: {
            index: 0, site: 'siteA', playIndex: 0,
            updatedAt: Date.now() - 86400000,
            progress: { siteA: { 0: { time: 3600, duration: 3600, completed: true } } }
        }
    }
}));

const moebox = {
    quit: () => {},
    gotoPage: () => {},
    backPage: () => {},
    getInfoListByVidList: async (vids) => {
        const wanted = (vids || []).map(String);
        return INFOS.filter((info) => wanted.includes(String(info.vid)));
    },
    getPosterFilePathListByVids: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        window.__posterRequestResolved = true;
        return {};
    },
    getPlaylistsListByVidList: async (vids) => {
        const wanted = (vids || []).map(String);
        const result = {};
        Object.keys(PLAYLISTS).forEach((vid) => {
            if (wanted.includes(String(vid))) result[vid] = PLAYLISTS[vid];
        });
        return result;
    },
    getVidsByFilter: async (filter, page, size) => {
        window.__lastFilter = filter;
        window.__lastFilterPage = page;
        window.__lastFilterSize = size;
        return [101, 102, 103];
    },
    getGroupNames: async () => ['动画', '电影', '电视剧'],
    getSiteCfg: async () => ({ siteA: { name: 'siteA', title: '测试站点' } }),
    getRecentVids: async () => RECENT,
    getRecommendCandidates: async () => RECOMMEND.map((item) => ({ vid: item.vid, tags: item.tags, media_type: item.media_type })),
    onUpdatePoster: () => {},
    onDbInitFailed: () => {}
};

if (process.contextIsolated) {
    contextBridge.exposeInMainWorld('moebox', moebox);
} else {
    window.moebox = moebox;
}
