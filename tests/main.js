/**
 * tests/main.js - Electron 无头冒烟测试
 *
 * 逐个加载 6 个业务页面 + 启动缓冲页，检查：
 *   - 页面无未捕获异常 / 控制台错误（play 页的假 m3u8 网络错误除外）
 *   - 焦点元素始终不超过 1 个
 *   - 卡片、按钮等关键内容渲染成功
 *   - 手柄事件与键盘事件都能驱动焦点
 *
 * 运行：npm test（脚本内部使用 --headless --no-sandbox --disable-gpu）
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');

app.disableHardwareAcceleration();

const PAGES = ['home.html', 'history.html', 'update.html', 'catalog.html', 'detail.html', 'play.html'];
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
    await assertFocusKept('history', ['gp:down', 'gp:right', 'gp:down', 'gp:left', 'gp:up', 'gp:right']);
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
    const detail = await evaluate(`({
        title: (document.querySelector('.page-header .title') || {}).textContent || '',
        series: document.querySelectorAll('.series-container text-btn').length,
        infoHtml: (document.querySelector('.page-header .info') || {}).innerHTML || ''
    })`);
    check('渲染标题', detail.title.includes('测试动画'), detail.title);
    check('渲染站点与剧集按钮', detail.series === 2, `剧集 ${detail.series}`);
    check('信息行使用 span 安全构建', detail.infoHtml.includes('<span>') && !detail.infoHtml.includes('&lt;'));
    await assertFocusKept('detail', ['gp:down', 'gp:right', 'gp:down', 'gp:left', 'gp:up', 'gp:left', 'gp:up']);
    check('无控制台错误', pageErrors.length === 0, pageErrors.join(' | '));
}

async function testPlay() {
    log('\n[play.html]');
    await loadPage('play.html');
    const hasVideo = await evaluate(`!!document.querySelector('video')`);
    check('渲染 video 元素', hasVideo);
    check('无控制台错误（假 m3u8 网络错误已忽略）', pageErrors.length === 0, pageErrors.join(' | '));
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
        await testLoadingPage();
        await testHome();
        await testHistory();
        await testUpdate();
        await testCatalog();
        await testDetail();
        await testPlay();
    } catch (error) {
        failures++;
        log(`\n测试执行异常: ${error.stack || error.message}`);
    }

    log(`\n结果: ${failures === 0 ? '全部通过' : `${failures} 项失败`}`);
    app.exit(failures === 0 ? 0 : 1);
}

run();
