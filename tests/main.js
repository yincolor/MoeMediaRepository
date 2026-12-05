/**
 * tests/main.js - Electron 无头冒烟测试
 *
 * 逐个加载 7 个业务页面 + 启动缓冲页，检查：
 *   - 页面无未捕获异常 / 控制台错误（play 页的假 m3u8 网络错误除外）
 *   - 焦点元素始终不超过 1 个
 *   - 卡片、按钮等关键内容渲染成功
 *   - 手柄事件与键盘事件都能驱动焦点
 *
 * 运行：npm test（脚本内部使用 --headless --no-sandbox --disable-gpu）
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const streamCache = require('../main/stream/cache.js');

app.disableHardwareAcceleration();

// 每次测试使用全新 profile：避免 localforage(IndexedDB) 与 localStorage 跨测试残留
const TEST_PROFILE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'moe-test-profile-'));
app.setPath('userData', TEST_PROFILE_DIR);

// 流媒体缓存协议需在任何窗口创建前注册（与 main.js 一致）
streamCache.registerPrivilegedScheme();

const PAGES = ['home.html', 'history.html', 'update.html', 'recommend.html', 'catalog.html', 'detail.html', 'play.html', 'setting.html'];
const ALLOWED_ERROR = /m3u8|networkError|manifest|hls|ERR_|net::/i;

let win = null;
let pageErrors = [];
let failures = 0;

function log(message) {
    console.log(message);
}

function check(name, condition, detail) {
    if (condition) {
        log(`  PASS ${name}`);
    } else {
        failures++;
        log(`  FAIL ${name}${detail ? ` -> ${detail}` : ''}`);
    }
}

function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function collectConsoleErrors(webContents) {
    webContents.on('console-message', (...args) => {
        let level;
        let message;
        if (args[0] && typeof args[0] === 'object' && 'message' in args[0]) {
            level = args[0].level;
            message = args[0].message;
        } else {
            level = args[1];
            message = args[2];
        }
        const isError = level === 'error' || level === 3;
        if (isError && !ALLOWED_ERROR.test(message)) {
            pageErrors.push(message);
        }
    });
}

async function evaluate(script) {
    return win.webContents.executeJavaScript(script, true);
}

async function dispatch(eventName) {
    await evaluate(`window.dispatchEvent(new CustomEvent('${eventName}'));`);
    await wait(120);
}

async function focusState() {
    return evaluate(`(() => {
        const nodes = Array.from(document.querySelectorAll('.focus'));
        return { count: nodes.length, tag: nodes[0] ? nodes[0].tagName : null };
    })()`);
}

async function assertFocusKept(label, events) {
    for (const eventName of events) {
        await dispatch(eventName);
        const state = await focusState();
        check(`${label} ${eventName} 后焦点唯一`, state.count === 1, `实际 ${state.count}`);
    }
}

async function loadPage(page) {
    pageErrors = [];
    await win.loadFile(path.join(__dirname, '../renderer/page', page));
    await wait(1200);
}

async function testLoadingPage() {
    log('\n[loading.html]');
    await loadPage('loading.html');
    const state = await evaluate(`({
        icon: !!document.querySelector('.loading-icon'),
        text: (document.querySelector('.loading-text') || {}).textContent || ''
    })`);
    check('显示 loading.svg', state.icon);
    check('显示等待文案', state.text.includes('准备数据库'));
    check('无控制台错误', pageErrors.length === 0, pageErrors.join(' | '));
}

async function testHome() {
    log('\n[home.html]');
    await loadPage('home.html');

    const cards = await evaluate(`document.querySelectorAll('poster-card').length`);
    check('收藏卡片数 = 3', cards === 3, `实际 ${cards}`);

    let focus = await focusState();
    check('初始焦点数量 = 1', focus.count === 1, `实际 ${focus.count}`);

    await dispatch('gp:down');
    focus = await focusState();
    check('gp:down 后焦点仍在卡片/按钮内且唯一', focus.count === 1, `实际 ${focus.count}`);

    // 键盘事件与手柄事件走同一通道（KeyS = 下）
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', bubbles: true }));`);
    await wait(120);
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS', bubbles: true }));`);
    await wait(120);
    focus = await focusState();
    check('键盘 KeyS 可控制焦点且唯一', focus.count === 1, `实际 ${focus.count}`);

    // 回归：收藏数少于标题栏序号时，从 titlebar 按 down 不应取到 undefined
    await loadPage('home.html');
    await dispatch('gp:right'); // 焦点移到「目录」
    await evaluate(`[...document.querySelectorAll('poster-card')].slice(1).forEach((el) => el.remove());`);
    await dispatch('gp:down');
    focus = await focusState();
    check('收藏仅 1 张时，目录按 down 不丢焦点', focus.count === 1, `实际 ${focus.count}`);

    // 标题栏每一项按 down 都应落到卡片上
    const titleCount = await evaluate(`document.querySelectorAll('.titlebar > .item').length`);
    for (let i = 0; i < titleCount; i++) {
        await loadPage('home.html');
        for (let step = 0; step < i; step++) {
            await dispatch('gp:right');
        }
        await dispatch('gp:down');
        const state = await focusState();
        check(`标题栏第 ${i + 1} 项按 down 后焦点仍在卡片上`,
            state.count === 1 && state.tag === 'POSTER-CARD',
            `count=${state.count}, tag=${state.tag}`);
    }

    // 焦点元素被移出 DOM 后应能自愈
    await loadPage('home.html');
    await evaluate(`(() => { const el = document.querySelector('.focus'); if (el) el.remove(); })()`);
    await dispatch('gp:down');
    focus = await focusState();
    check('焦点元素被移除后可自愈', focus.count === 1, `实际 ${focus.count}`);

    // 下标收敛工具与焦点唯一性自检
    const clamp = await evaluate(`({
        high: FocusController.clampIndex([1, 2, 3], 99),
        low: FocusController.clampIndex([1, 2, 3], -5),
        empty: FocusController.clampIndex([], 0),
        invalid: FocusController.clampIndex([1, 2, 3], 'x')
    })`);
    check('clampIndex 收敛到上界', clamp.high === 2, `实际 ${clamp.high}`);
    check('clampIndex 收敛到下界', clamp.low === 0, `实际 ${clamp.low}`);
    check('clampIndex 空列表返回 -1', clamp.empty === -1, `实际 ${clamp.empty}`);
    check('clampIndex 非法值回落到 0', clamp.invalid === 0, `实际 ${clamp.invalid}`);

    await evaluate(`(() => {
        const items = document.querySelectorAll('.titlebar > .item');
        items[0].classList.add('focus');
        items[1].classList.add('focus');
    })()`);
    await dispatch('gp:right');
    focus = await focusState();
    check('多个 .focus 自动收敛为 1 个', focus.count === 1, `实际 ${focus.count}`);

    await assertFocusKept('home', ['gp:down', 'gp:right', 'gp:down', 'gp:left', 'gp:up', 'gp:left', 'gp:up', 'gp:right']);

    check('无控制台错误', pageErrors.length === 0, pageErrors.join(' | '));
}

async function testHistory() {
    log('\n[history.html]');
    await loadPage('history.html');
    const cards = await evaluate(`document.querySelectorAll('poster-card').length`);
    check('历史卡片数 = 2', cards === 2, `实际 ${cards}`);

    const progress = await evaluate(`(() => {
        const watching = document.querySelector('poster-card[data-vid="101"]');
        const completed = document.querySelector('poster-card[data-vid="102"]');
        return {
            watchingProgress: watching && watching.getAttribute('progress'),
            watchingText: watching && watching.getAttribute('progress-text'),
            completedProgress: completed && completed.getAttribute('progress'),
            completedText: completed && completed.getAttribute('progress-text'),
            completedFlag: completed && completed.hasAttribute('progress-completed')
        };
    })()`);
    check('历史卡片显示观看进度', progress.watchingProgress !== null && /已看/.test(progress.watchingText), JSON.stringify(progress));
    check('历史卡片显示已看完', progress.completedProgress === '100' && progress.completedText === '已看完' && progress.completedFlag === true, JSON.stringify(progress));

    const meta = await evaluate(`(() => {
        const watching = document.querySelector('poster-card[data-vid="101"]');
        const completed = document.querySelector('poster-card[data-vid="102"]');
        return {
            watching: watching && watching.getAttribute('meta-text'),
            completed: completed && completed.getAttribute('meta-text')
        };
    })()`);
    check('历史卡片显示相对观看时间', /天前/.test(meta.watching) && /昨天/.test(meta.completed), JSON.stringify(meta));

    await assertFocusKept('history', ['gp:down', 'gp:right', 'gp:down', 'gp:left', 'gp:up', 'gp:right']);

    // 筛选：未看完 / 已看完 / 全部
    await loadPage('history.html');
    await dispatch('gp:up');
    await dispatch('gp:right');
    await dispatch('gp:confirm');
    await wait(500);
    let filtered = await evaluate(`Array.from(document.querySelectorAll('poster-card')).map((el) => el.getAttribute('data-vid'))`);
    check('历史筛选未看完', filtered.length === 1 && filtered[0] === '101', filtered.join(','));

    await dispatch('gp:up');
    await dispatch('gp:right');
    await dispatch('gp:right');
    await dispatch('gp:confirm');
    await wait(500);
    filtered = await evaluate(`Array.from(document.querySelectorAll('poster-card')).map((el) => el.getAttribute('data-vid'))`);
    check('历史筛选已看完', filtered.length === 1 && filtered[0] === '102', filtered.join(','));

    await dispatch('gp:up');
    await dispatch('gp:confirm');
    await wait(500);
    filtered = await evaluate(`document.querySelectorAll('poster-card').length`);
    check('历史筛选全部', filtered === 2, `实际 ${filtered}`);

    // 删除模式删除单条 -> 清空全部
    await dispatch('gp:up');
    await dispatch('gp:right');
    await dispatch('gp:right');
    await dispatch('gp:right');
    await dispatch('gp:confirm');
    const manageLabel = await evaluate(`document.querySelector('text-btn[data-action="manage"]').textContent.trim()`);
    check('删除模式按钮显示取消删除', manageLabel === '取消删除', manageLabel);
    await dispatch('gp:down');
    await dispatch('gp:confirm');
    let dialog = await evaluate(`(() => {
        const el = document.querySelector('#history-confirm');
        return { open: el.hasAttribute('open'), message: (el.querySelector('.confirm-message') || {}).textContent || '' };
    })()`);
    check('删除模式确认打开删除弹窗', dialog.open && dialog.message.includes('删除'), JSON.stringify(dialog));
    await dispatch('gp:right');
    await dispatch('gp:confirm');
    await wait(500);
    let remaining = await evaluate(`({ cards: document.querySelectorAll('poster-card').length, stored: (window.Store.getHistoryObjectsList() || []).length })`);
    check('删除单条历史', remaining.cards === 1 && remaining.stored === 1, JSON.stringify(remaining));

    await dispatch('gp:up');
    await dispatch('gp:right');
    await dispatch('gp:right');
    await dispatch('gp:right');
    await dispatch('gp:right');
    await dispatch('gp:confirm');
    const clearLabel = await evaluate(`document.querySelector('#history-confirm text-btn[data-dialog-action="delete"]').textContent.trim()`);
    check('清空全部弹窗按钮显示清空', clearLabel === '清空', clearLabel);
    await dispatch('gp:right');
    await dispatch('gp:confirm');
    await wait(500);
    remaining = await evaluate(`({ cards: document.querySelectorAll('poster-card').length, stored: (window.Store.getHistoryObjectsList() || []).length })`);
    check('清空全部历史', remaining.cards === 0 && remaining.stored === 0, JSON.stringify(remaining));

    const stableProgress = await evaluate(`(() => {
        const S = window.Store;
        S.addHistoryObject(999, 'siteA', 0, { name: '稳定集', url: 'https://example.com/stable.m3u8' });
        S.updateHistoryProgress({
            vid: 999, site: 'siteA', playIndex: 0, episodeName: '稳定集',
            episodeUrl: 'https://example.com/stable.m3u8', time: 12, duration: 100
        });
        S.updateHistoryProgress({
            vid: 999, site: 'siteA', playIndex: 99, episodeName: '稳定集',
            episodeUrl: 'https://example.com/stable.m3u8', time: 20, duration: 100
        });
        const p = S.getHistoryProgress({
            vid: 999, site: 'siteA', playIndex: 88, episodeName: '稳定集',
            episodeUrl: 'https://example.com/stable.m3u8'
        });
        return { time: p && p.time, separateKey: !!window.Storage.has('historyProgress') };
    })()`);
    check('进度按剧集名称稳定命中', stableProgress.time === 20, JSON.stringify(stableProgress));
    check('进度已拆分存储', stableProgress.separateKey === true, JSON.stringify(stableProgress));

    check('无控制台错误', pageErrors.length === 0, pageErrors.join(' | '));
}

async function testUpdate() {
    log('\n[update.html]');
    await loadPage('update.html');
    const cards = await evaluate(`document.querySelectorAll('poster-card').length`);
    check('一周更新卡片数 = 3', cards === 3, `实际 ${cards}`);

    const early = await evaluate(`({
        posterResolved: window.__posterRequestResolved,
        focus: document.querySelectorAll('.focus').length
    })`);
    check('海报请求未完成时卡片已展示', early.posterResolved === false, `海报已完成: ${early.posterResolved}`);
    check('海报请求未完成时焦点已就绪', early.focus === 1, `实际 ${early.focus}`);

    // 连续向下：应跨过分组且焦点始终唯一
    let maxFocus = 0;
    for (let i = 0; i < 12; i++) {
        await dispatch('gp:down');
        const state = await focusState();
        maxFocus = Math.max(maxFocus, state.count);
    }
    check('跨分组移动时焦点数量始终 <= 1', maxFocus <= 1, `最大 ${maxFocus}`);
    check('跨分组移动时焦点未丢失', maxFocus === 1, `最大 ${maxFocus}`);
    await assertFocusKept('update', ['gp:down', 'gp:right', 'gp:down', 'gp:left', 'gp:up', 'gp:up', 'gp:left']);
    check('无控制台错误', pageErrors.length === 0, pageErrors.join(' | '));
}

async function testRecommend() {
    log('\n[recommend.html]');
    await evaluate(`localStorage.removeItem('recommendState'); localStorage.removeItem('recommendRestorePending'); window.Storage.remove('recommendState'); window.Session.remove('recommendRestorePending');`);
    await loadPage('recommend.html');
    const state = await evaluate(`({
        cards: document.querySelectorAll('poster-card').length,
        vids: Array.from(document.querySelectorAll('poster-card')).map((el) => el.getAttribute('data-vid')),
        focus: document.querySelectorAll('.focus').length,
        reason: (document.querySelector('.recommend-reason') || {}).textContent || ''
    })`);
    check('随机推荐卡片数 = 10', state.cards === 10, `实际 ${state.cards}`);
    check('推荐结果排除历史 vid', !state.vids.includes('101') && !state.vids.includes('102'), state.vids.join(','));
    check('随机推荐初始焦点唯一', state.focus === 1, `实际 ${state.focus}`);
    check('推荐页显示推荐理由', state.reason.includes('基于你常看'), state.reason);
    await assertFocusKept('recommend', ['gp:down', 'gp:right', 'gp:down', 'gp:left', 'gp:up', 'gp:right']);

    // 推荐批次 + 焦点恢复
    await evaluate(`(() => {
        window.Store.setRecommendState({
            vids: [201, 202], reasons: ['奇幻'], fallback: false, fallbackReason: '', focusVid: 202
        });
        window.Store.setRecommendRestorePending(true);
    })()`);
    await loadPage('recommend.html');
    const restored = await evaluate(`({
        vids: Array.from(document.querySelectorAll('poster-card')).map((el) => el.getAttribute('data-vid')),
        focusVid: (document.querySelector('.focus') || {}).getAttribute && document.querySelector('.focus').getAttribute('data-vid'),
        reason: (document.querySelector('.recommend-reason') || {}).textContent || ''
    })`);
    check('从详情返回恢复推荐批次', restored.vids.join(',') === '201,202', restored.vids.join(','));
    check('从详情返回恢复焦点', restored.focusVid === '202', String(restored.focusVid));
    check('恢复后保留推荐理由', restored.reason.includes('奇幻'), restored.reason);

    // 换一批
    await dispatch('gp:up');
    await dispatch('gp:confirm');
    await wait(800);
    let refreshed = await evaluate(`Array.from(document.querySelectorAll('poster-card')).map((el) => el.getAttribute('data-vid'))`);
    check('换一批重新生成 10 个推荐', refreshed.length === 10, refreshed.join(','));

    // 不感兴趣：移除当前卡片并补一个
    const targetVid = refreshed[0];
    await dispatch('gp:up');
    await dispatch('gp:right');
    await dispatch('gp:confirm');
    await wait(800);
    refreshed = await evaluate(`Array.from(document.querySelectorAll('poster-card')).map((el) => el.getAttribute('data-vid'))`);
    check('不感兴趣后仍保持 10 个推荐', refreshed.length === 10, refreshed.join(','));
    check('不感兴趣移除目标卡片', !refreshed.includes(targetVid), `目标 ${targetVid} / ${refreshed.join(',')}`);

    check('无控制台错误', pageErrors.length === 0, pageErrors.join(' | '));
}

async function testCatalog() {
    log('\n[catalog.html]');
    await loadPage('catalog.html');
    const cards = await evaluate(`document.querySelectorAll('poster-card').length`);
    check('目录卡片数 = 3', cards === 3, `实际 ${cards}`);

    await assertFocusKept('catalog', ['gp:down', 'gp:right', 'gp:down', 'gp:left', 'gp:up', 'gp:right']);

    await dispatch('gp:back');
    let opened = await evaluate(`document.getElementById('catalog-menu').open`);
    check('gp:back 打开筛选弹窗', opened === true);

    let dialogFocus = await focusState();
    check('弹窗打开后焦点存在且唯一', dialogFocus.count === 1, `实际 ${dialogFocus.count}`);
    await assertFocusKept('catalog-dialog',
        ['gp:down', 'gp:right', 'gp:down', 'gp:left', 'gp:up', 'gp:right', 'gp:down', 'gp:left']);

    await dispatch('gp:back');
    opened = await evaluate(`document.getElementById('catalog-menu').open`);
    check('再次 gp:back 关闭筛选弹窗', opened === false);

    // 筛选条件持久化：选中「类型=电影」并确认，重新加载目录页后应回显
    await dispatch('gp:back');
    for (let i = 0; i < 20; i++) {
        await dispatch('gp:up'); // 回到第一层按钮行
    }
    await dispatch('gp:right'); // 返回上一页按钮
    await dispatch('gp:down');  // 类型行第一项（电影）
    await dispatch('gp:confirm'); // 选中电影
    for (let i = 0; i < 40; i++) {
        await dispatch('gp:down'); // 一直下移，末尾会停在「确认筛选条件」
    }
    
    await dispatch('gp:confirm');
    

    const savedFilter = await evaluate(`JSON.stringify(window.Store.getCatalogFilter())`);
    const savedFilterObj = savedFilter ? JSON.parse(savedFilter) : null;
    check('确认筛选后条件已写入本地状态', !!(savedFilterObj && savedFilterObj.group === '电影'), savedFilter);

    await loadPage('catalog.html');
    const restoredFilter = await evaluate(`(() => {
        const row = Array.from(document.querySelectorAll('.selector-row'))
            .find((r) => r.textContent.includes('类型'));
        const selected = row && row.querySelector('text-btn[selected]');
        return selected ? selected.textContent.trim() : '';
    })()`);
    check('返回目录页后筛选条件回显', restoredFilter === '电影', `实际 ${restoredFilter}`);

    const appliedFilter = await evaluate(`JSON.stringify(window.__lastFilter)`);
    const appliedFilterObj = appliedFilter ? JSON.parse(appliedFilter) : null;
    check('返回目录页后按已保存条件查询', !!(appliedFilterObj && appliedFilterObj.group === '电影'), appliedFilter);

    // 浏览位置记忆：目录 → 详情（拦截跳转）→ 返回目录，焦点应回到原卡片
    await dispatch('gp:right'); // 焦点移到第二张卡片
    await evaluate(`(() => { window.__goto = null; window.utils.gotoPage = (from, to) => { window.__goto = [from, to]; }; return true; })()`);
    const confirmVid = await evaluate(`document.querySelector('.focus').getAttribute('data-vid')`);
    await dispatch('gp:confirm');

    const gotoArgs = await evaluate(`JSON.stringify(window.__goto)`);
    const gotoArgsObj = gotoArgs ? JSON.parse(gotoArgs) : null;
    check('确认卡片会跳转详情页', !!(gotoArgsObj && gotoArgsObj[1] === 'detail.html'), gotoArgs);
    const savedPosition = await evaluate(`JSON.stringify(window.Store.getCatalogPosition())`);
    const savedPositionObj = savedPosition ? JSON.parse(savedPosition) : null;
    check('进入详情页前已记录浏览位置', !!(savedPositionObj && savedPositionObj.vid === confirmVid && savedPositionObj.page === 1), savedPosition);

    await loadPage('catalog.html');
    const restoredVid = await evaluate(`(() => { const el = document.querySelector('.focus'); return el && el.getAttribute('data-vid'); })()`);
    const positionAfter = await evaluate(`JSON.stringify(window.Store.getCatalogPosition())`);
    check('返回目录页后焦点回到原卡片', restoredVid === confirmVid, `期望 ${confirmVid}，实际 ${restoredVid}`);
    check('浏览位置只恢复一次', positionAfter === 'null', positionAfter);

    check('无控制台错误', pageErrors.length === 0, pageErrors.join(' | '));
}

async function testDetail() {
    log('\n[detail.html]');
    await loadPage('detail.html');

    // 跳转前必须等待 Store 的异步写入完成，避免快速切换影视剧时新页面读到旧播放地址
    const navOrder = await evaluate(`(async () => {
        const calls = [];
        const originalFlush = window.Storage.flush;
        const originalGoto = window.moebox.gotoPage;
        window.Storage.flush = async () => {
            calls.push('flush');
            await new Promise((resolve) => setTimeout(resolve, 30));
        };
        window.moebox.gotoPage = () => calls.push('goto');
        await window.utils.gotoPage('detail.html', 'play.html');
        window.Storage.flush = originalFlush;
        window.moebox.gotoPage = originalGoto;
        return calls.join(',');
    })()`);
    check('跳转前等待本地数据落盘', navOrder === 'flush,goto', navOrder);

    // 临时播放上下文走 sessionStorage，持久层不落这些 key
    const layers = await evaluate(`(() => {
        window.Store.setPlayingUrl('https://example.com/session-test.m3u8');
        window.Store.setCurrentEpisodeName('会话测试集');
        return {
            sessionUrl: window.Session.get('playingUrl'),
            durableUrl: window.Storage.get('playingUrl', null),
            sessionName: window.Store.getCurrentEpisodeName(),
            durableName: window.Storage.get('currentEpisodeName', null)
        };
    })()`);
    check('播放地址写入会话层', layers.sessionUrl === 'https://example.com/session-test.m3u8', JSON.stringify(layers));
    check('播放地址不写入持久层', layers.durableUrl === null && layers.durableName === null, JSON.stringify(layers));
    check('当前剧集名从会话层读取', layers.sessionName === '会话测试集', JSON.stringify(layers));

    await evaluate(`window.Store.setPlayingUrl('https://example.com/handoff.m3u8')`);
    await loadPage('detail.html');
    const handoff = await evaluate(`({
        value: window.Store.getPlayingUrl(),
        durable: window.Storage.get('playingUrl', null)
    })`);
    check('会话层数据跨页面导航保留', handoff.value === 'https://example.com/handoff.m3u8', JSON.stringify(handoff));
    check('跨页面后仍不写入持久层', handoff.durable === null, JSON.stringify(handoff));
    await evaluate(`window.Session.remove('playingUrl'); window.Session.remove('currentEpisodeName');`);

    const detail = await evaluate(`({
        title: (document.querySelector('.page-header .title') || {}).textContent || '',
        series: document.querySelectorAll('.series-container text-btn').length,
        infoHtml: (document.querySelector('.page-header .info') || {}).innerHTML || '',
        lastWatch: (document.querySelector('.last-watch') || {}).textContent || '',
        playLabel: (document.querySelector('.play-btn') || {}).textContent || '',
        restart: !!document.querySelector('.restart-btn'),
        badges: Array.from(document.querySelectorAll('.series-badge')).map((el) => el.textContent)
    })`);
    check('渲染标题', detail.title.includes('测试动画'), detail.title);
    check('渲染站点与剧集按钮', detail.series === 2, `剧集 ${detail.series}`);
    check('信息行使用 span 安全构建', detail.infoHtml.includes('<span') && !detail.infoHtml.includes('&lt;'));
    check('详情页显示上次观看', detail.lastWatch.includes('上次看到'), detail.lastWatch);
    check('有进度时播放按钮为继续播放', detail.playLabel === '继续播放', detail.playLabel);
    check('详情页提供从头播放', detail.restart === true);
    check('选集列表显示进度标记', detail.badges.length === 1 && detail.badges[0].includes('%'), detail.badges.join(','));
    await assertFocusKept('detail', ['gp:down', 'gp:right', 'gp:down', 'gp:left', 'gp:up', 'gp:left', 'gp:up']);
    check('无控制台错误', pageErrors.length === 0, pageErrors.join(' | '));
}

async function testPlay() {
    log('\n[play.html]');
    await evaluate(`localStorage.removeItem('playbackSettings'); window.Storage.remove('playbackSettings');`);
    await loadPage('play.html');
    const hasVideo = await evaluate(`!!document.querySelector('video')`);
    check('渲染 video 元素', hasVideo);

    // 长按确认打开播放设置，切换倍速
    await dispatch('gp:confirm-long');
    let menu = await evaluate(`!document.querySelector('.play-menu').classList.contains('visibility-hide')`);
    check('长按确认打开播放设置', menu === true);
    await dispatch('gp:confirm');
    const rate = await evaluate(`document.querySelector('video').playbackRate`);
    check('播放设置可切换倍速', Math.abs(rate - 1.25) < 0.001, String(rate));
    await dispatch('gp:back');

    // 自动连播开关
    await dispatch('gp:confirm-long');
    await dispatch('gp:down');
    await dispatch('gp:confirm');
    const settings = await evaluate(`window.Store.getPlaybackSettings()`);
    check('自动连播开关已保存', settings.autoNext === false, JSON.stringify(settings));
    await dispatch('gp:back');

    // 完成判定阈值
    await dispatch('gp:confirm-long');
    await dispatch('gp:down');
    await dispatch('gp:down');
    await dispatch('gp:confirm');
    const ratioSettings = await evaluate(`window.Store.getPlaybackSettings()`);
    check('完成判定阈值可配置并保存', Math.abs(ratioSettings.completedRatio - 1) < 0.001, JSON.stringify(ratioSettings));
    await dispatch('gp:back');

    // 选集面板
    await dispatch('gp:confirm-long');
    await dispatch('gp:down');
    await dispatch('gp:down');
    await dispatch('gp:down');
    await dispatch('gp:confirm');
    await wait(500);
    const episodes = await evaluate(`({
        visible: !document.querySelector('.episode-panel').classList.contains('visibility-hide'),
        count: document.querySelectorAll('.episode-list text-btn').length
    })`);
    check('播放页可打开选集面板', episodes.visible && episodes.count === 2, JSON.stringify(episodes));
    await dispatch('gp:back');
    await dispatch('gp:back');

    check('无控制台错误（假 m3u8 网络错误已忽略）', pageErrors.length === 0, pageErrors.join(' | '));
}

async function testSetting() {
    log('\n[setting.html]');
    await evaluate(`window.Store.setPlaybackSettings({ volume: 1 })`);
    await loadPage('setting.html');

    const initial = await evaluate(`({
        rows: document.querySelectorAll('.setting-row').length,
        focus: document.querySelectorAll('.focus').length,
        volume: (document.querySelector('[data-value-for="volume"]') || {}).textContent || '',
        settings: window.Store.getAppSettings()
    })`);
    check('设置页渲染设置行', initial.rows >= 15, `实际 ${initial.rows}`);
    check('设置页初始焦点唯一', initial.focus === 1, `实际 ${initial.focus}`);
    check('默认音量显示为 100%', initial.volume === '100%', initial.volume);

    // 焦点：默认音量 → 倍速 → 自动连播 → 快进步长 → 启用缓存
    for (let i = 0; i < 4; i++) await dispatch('gp:down');
    await dispatch('gp:confirm');
    let state = await evaluate(`({
        enabled: window.Store.getAppSettings().streamCacheEnabled,
        maxDisabled: !!document.querySelector('input[data-setting="streamCacheMaxMB"]').disabled,
        label: (document.querySelector('text-btn[data-setting="streamCacheEnabled"]') || {}).textContent || ''
    })`);
    check('可关闭流媒体缓存', state.enabled === false && state.label === '关', JSON.stringify(state));
    check('关闭缓存后上限滑块禁用', state.maxDisabled === true, JSON.stringify(state));

    await dispatch('gp:right');
    state = await evaluate(`({
        enabled: window.Store.getAppSettings().streamCacheEnabled,
        maxDisabled: !!document.querySelector('input[data-setting="streamCacheMaxMB"]').disabled
    })`);
    check('可重新开启流媒体缓存', state.enabled === true, JSON.stringify(state));
    check('重新开启后上限滑块恢复', state.maxDisabled === false, JSON.stringify(state));

    // 焦点下移到缓存上限并右调一档：4GB → 8GB
    await dispatch('gp:down');
    await dispatch('gp:right');
    const maxMB = await evaluate(`window.Store.getAppSettings().streamCacheMaxMB`);
    check('可调整缓存上限（4GB → 8GB）', maxMB === 8192, String(maxMB));

    // 继续下移到日志保留天数并循环：365 → 7
    for (let i = 0; i < 9; i++) await dispatch('gp:down');
    await dispatch('gp:confirm');
    const retainDays = await evaluate(`window.Store.getAppSettings().logRetainDays`);
    check('可调整日志保留天数（365 → 7）', retainDays === 7, String(retainDays));

    // 滚动到底部：焦点行与容器底边应保留安全间距（避免外框被裁掉）
    await wait(600);
    const bottomGap = await evaluate(`(() => {
        const el = document.querySelector('.focus');
        const target = (el && el.closest('[data-focus-scroll]')) || el;
        const container = document.querySelector('.setting-page .page-body');
        const r = target.getBoundingClientRect();
        const c = container.getBoundingClientRect();
        return { top: r.top - c.top, bottom: c.bottom - r.bottom, scrollTop: container.scrollTop };
    })()`);
    check('滚动到底部时焦点行保留安全间距', bottomGap.bottom >= 16, JSON.stringify(bottomGap));

    // 回到第一行：顶部同样应保留安全间距
    for (let i = 0; i < 14; i++) await dispatch('gp:up');
    await wait(600);
    const topGap = await evaluate(`(() => {
        const el = document.querySelector('.focus');
        const target = (el && el.closest('[data-focus-scroll]')) || el;
        const container = document.querySelector('.setting-page .page-body');
        const r = target.getBoundingClientRect();
        const c = container.getBoundingClientRect();
        return { top: r.top - c.top, bottom: c.bottom - r.bottom, scrollTop: container.scrollTop };
    })()`);
    check('滚动到顶部时焦点行保留安全间距', topGap.top >= 16, JSON.stringify(topGap));

    check('设置页焦点始终唯一', (await focusState()).count === 1);
    check('无控制台错误', pageErrors.length === 0, pageErrors.join(' | '));
}

async function testStreamCache() {
    log('\n[stream cache]');
    const counts = new Map();
    const data = '0123456789';
    const server = http.createServer((req, res) => {
        counts.set(req.url, (counts.get(req.url) || 0) + 1);
        if (req.url === '/live.m3u8') {
            res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
            res.end('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg1.ts\n');
            return;
        }
        if (req.url === '/vod.m3u8') {
            res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
            res.end('#EXTM3U\n#EXT-X-ENDLIST\n');
            return;
        }
        if (req.url === '/data.bin') {
            const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
            if (match) {
                const start = Number(match[1]);
                const end = match[2] ? Number(match[2]) : data.length - 1;
                res.writeHead(206, {
                    'content-type': 'video/mp4',
                    'content-length': String(end - start + 1),
                    'content-range': `bytes ${start}-${end}/${data.length}`
                });
                res.end(data.slice(start, end + 1));
                return;
            }
            res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(data.length) });
            res.end(data);
            return;
        }
        if (req.url.endsWith('.ts')) {
            const body = Buffer.alloc(4096, req.url.charCodeAt(1));
            res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': body.length });
            res.end(body);
            return;
        }
        res.writeHead(404);
        res.end();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moe-stream-cache-'));
    const maxBytes = 20 * 1024;
    const enabled = await streamCache.init({
        dir: cacheDir,
        maxBytes,
        maxEntryBytes: 1024 * 1024,
        playlistTtlMs: 0
    });
    check('缓存初始化成功', enabled === true);

    await loadPage('loading.html');
    await evaluate(`window.__cacheTest = {
        wrap: (url) => {
            const parsed = new URL(url);
            const auth = parsed.username
                ? parsed.username + (parsed.password ? ':' + parsed.password : '') + '@'
                : '';
            const origin = parsed.protocol + '//' + auth + parsed.host;
            const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
            const bytes = new TextEncoder().encode(origin);
            let bits = 0;
            let value = 0;
            let encoded = '';
            for (const byte of bytes) {
                value = (value << 8) | byte;
                bits += 8;
                while (bits >= 5) {
                    encoded += alphabet[(value >>> (bits - 5)) & 31];
                    bits -= 5;
                }
            }
            if (bits > 0) encoded += alphabet[(value << (5 - bits)) & 31];
            const host = (encoded.match(/.{1,48}/g) || ['']).join('.') + '.s';
            return '${streamCache.SCHEME}://' + host + (parsed.pathname || '/') + parsed.search;
        },
        get: (url, headers) => new Promise((resolve) => {
            const xhr = new XMLHttpRequest();
            xhr.open('GET', url, true);
            if (headers) for (const name in headers) xhr.setRequestHeader(name, headers[name]);
            xhr.responseType = 'arraybuffer';
            xhr.onload = () => resolve({
                status: xhr.status,
                text: xhr.response ? new TextDecoder().decode(new Uint8Array(xhr.response)).slice(0, 16) : '',
                length: xhr.response ? xhr.response.byteLength : -1,
                contentRange: xhr.getResponseHeader('content-range')
            });
            xhr.onerror = () => resolve({ error: true, status: xhr.status });
            xhr.send();
        })
    }; true`);
    const get = (urlPath, headers) => evaluate(
        `window.__cacheTest.get(window.__cacheTest.wrap(${JSON.stringify(base + urlPath)}), ${JSON.stringify(headers || null)})`
    );

    const first = await get('/seg1.ts');
    const second = await get('/seg1.ts');
    check('分片首次回源并返回完整数据', first.status === 200 && first.length === 4096, JSON.stringify(first));
    check('分片第二次命中缓存', second.status === 200 && second.length === 4096 && counts.get('/seg1.ts') === 1,
        `请求次数 ${counts.get('/seg1.ts')}`);

    await get('/data.bin');
    const ranged = await get('/data.bin', { Range: 'bytes=2-5' });
    check('缓存命中支持 Range / 206', ranged.status === 206 && ranged.text === '2345' &&
        ranged.contentRange === 'bytes 2-5/10', JSON.stringify(ranged));
    check('Range 命中缓存不再回源', counts.get('/data.bin') === 1, `请求次数 ${counts.get('/data.bin')}`);

    await get('/live.m3u8');
    await get('/live.m3u8');
    check('直播播放列表不缓存', counts.get('/live.m3u8') === 2, `请求次数 ${counts.get('/live.m3u8')}`);
    await get('/vod.m3u8');
    await get('/vod.m3u8');
    check('VOD 播放列表命中缓存', counts.get('/vod.m3u8') === 1, `请求次数 ${counts.get('/vod.m3u8')}`);

    const beforeEvict = counts.get('/seg1.ts');
    for (const name of ['/segA.ts', '/segB.ts', '/segC.ts', '/segD.ts', '/segE.ts']) {
        await get(name);
    }
    const binFiles = fs.readdirSync(cacheDir, { recursive: true })
        .filter((name) => String(name).endsWith('.bin'));
    const totalSize = binFiles.reduce((sum, name) => sum + fs.statSync(path.join(cacheDir, name)).size, 0);
    check('缓存总量不超过上限', totalSize <= maxBytes, `${totalSize} > ${maxBytes}`);
    check('超出上限时删除最旧条目', binFiles.length < 7, `剩余 ${binFiles.length} 个`);

    await get('/seg1.ts');
    check('最旧条目已被淘汰并重新回源', counts.get('/seg1.ts') === beforeEvict + 1,
        `请求次数 ${counts.get('/seg1.ts')}`);

    // 相对地址解析：播放列表里的 enc.key / 相对分片必须仍能还原
    const wrappedPlaylist = streamCache.wrapUrl(base + '/dir/index.m3u8');
    const relativeKey = new URL('enc.key', wrappedPlaylist).href;
    const rootKey = new URL('/root.key', wrappedPlaylist).href;
    check('相对地址保留 origin token',
        relativeKey.includes('.s/dir/enc.key') && rootKey.includes('.s/root.key'),
        `${relativeKey} | ${rootKey}`);
    check('相对地址可还原',
        streamCache.unwrapUrl(relativeKey) === base + '/dir/enc.key' &&
        streamCache.unwrapUrl(rootKey) === base + '/root.key',
        `${streamCache.unwrapUrl(relativeKey)} | ${streamCache.unwrapUrl(rootKey)}`);

    // 运行时设置（设置页开关 / 上限 / 清空）
    const disabled = await streamCache.updateLimits({ enabled: false });
    check('可运行时关闭缓存', disabled.enabled === false, JSON.stringify(disabled));
    const unlimited = await streamCache.updateLimits({ enabled: true, maxBytes: 0 });
    check('缓存上限 0 表示无限', unlimited.enabled === true && unlimited.maxBytes === 0,
        JSON.stringify(unlimited));
    const cleared = await streamCache.clearAll();
    check('可一键清空缓存', cleared.entryCount === 0 && cleared.usedBytes === 0, JSON.stringify(cleared));

    server.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
}

async function run() {
    await app.whenReady();

    win = new BrowserWindow({
        show: false,
        width: 1280,
        height: 800,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: false,
            nodeIntegration: false
        }
    });
    collectConsoleErrors(win.webContents);

    win.webContents.on('preload-error', (ev, preloadPath, error) => {
        failures++;
        log(`  FAIL preload 加载失败 ${preloadPath}: ${error.message}`);
    });
    win.webContents.on('render-process-gone', (ev, details) => {
        failures++;
        log(`  FAIL 渲染进程退出: ${details.reason}`);
    });

    try {
        await testStreamCache();
        await testLoadingPage();
        await testHome();
        await testHistory();
        await testUpdate();
        await testRecommend();
        await testCatalog();
        await testDetail();
        await testPlay();
        await testSetting();
    } catch (error) {
        failures++;
        log(`\n测试执行异常: ${error.stack || error.message}`);
    }

    log(`\n结果: ${failures === 0 ? '全部通过' : `${failures} 项失败`}`);
    app.exit(failures === 0 ? 0 : 1);
}

run();
