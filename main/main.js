/**
 * main.js - 应用主进程入口
 *
 * 职责：应用生命周期与窗口创建。初始化逻辑见 init.js，IPC 绑定见 ipc.js。
 *
 * 启动流程：
 *   1. 注册流媒体缓存协议，创建窗口并立即加载 loading.html（显示缓冲动画，用户不必等待解压）；
 *   2. 并行准备数据库（首次运行解压 media.db.xz）；
 *   3. 数据库就绪后加载 home.html；失败则在 loading 页显示错误信息。
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const log = require('./core/log.js');
const config = require('./config.js');
const init = require('./init.js');
const settings = require('./settings.js');
const { registerIpcHandlers } = require('./ipc.js');
const streamCache = require('./stream/cache.js');

app.setName(config.APP_NAME);

// 自定义协议必须在 app ready 之前注册（播放页通过它把 hls.js 请求交给主进程缓存）
streamCache.registerPrivilegedScheme();

let mainWindow = null;
let isQuitCleanupDone = false;

/**
 * 创建主窗口
 *
 * 缓存协议名始终注入：主进程始终安装 moe-stream 处理器，
 * 渲染进程根据 Store 中的 streamCacheEnabled 决定是否把请求改写到该协议。
 */
function createWindow() {
    return new BrowserWindow({
        height: 980,
        width: 1910,
        autoHideMenuBar: true,
        fullscreen: true,
        show: false,
        backgroundColor: '#0d0d14',
        icon: path.join(__dirname, './icon.png'),
        webPreferences: {
            preload: path.join(__dirname, '../preload/preload.js'),
            devTools: true,
            additionalArguments: [`--moe-stream-cache=${config.STREAM_CACHE_SCHEME}`]
        }
    });
}

/**
 * 加载渲染页面
 * @param {string} page - renderer/page 下的页面文件名
 */
function loadPage(page) {
    mainWindow.show();
    return mainWindow.loadFile(path.join(__dirname, '../renderer/page', page));
}

async function main() {
    await app.whenReady();

    app.on('window-all-closed', () => {
        app.quit();
    });

    app.on('before-quit', (event) => {
        if (isQuitCleanupDone) return;
        event.preventDefault();
        isQuitCleanupDone = true;
        init.cleanup()
            .catch((error) => {
                log.error('app', `退出清理失败: ${error.message}`);
            })
            .finally(() => {
                app.quit();
            });
    });

    // 启动快照：渲染进程加载后会通过 IPC 推送 localforage 中的权威设置并校正
    const appSettings = settings.load(init.userDataPath());
    init.initializeEnvironment(appSettings.logRetainDays);
    init.configureUpdateSettings(appSettings);

    // 流媒体缓存：先用快照初始化；失败时自动降级为直连
    try {
        await streamCache.init(settings.cacheOptions(
            appSettings,
            config.streamCacheDir(init.userCacheDir())
        ));
    } catch (error) {
        log.error('cache', `流媒体缓存启动失败，本次运行不缓存：${error.message}`);
    }

    log.info('app', '创建主窗口');
    mainWindow = createWindow();
    registerIpcHandlers({ getMainWindow: () => mainWindow });

    mainWindow.on('closed', () => {
        mainWindow = null;
    });

    try {
        // 首次运行（数据库尚未解压）先显示缓冲页，解压期间用户无需干等；
        // 已有数据库时直接初始化并进入主页，避免缓冲页一闪而过。
        if (!init.hasDatabase()) {
            await loadPage('loading.html');
        }

        await init.prepareDatabase();
        log.info('app', '数据库初始化完成，加载界面');

        await loadPage('home.html');
        if (app.isPackaged === false) {
            mainWindow.webContents.openDevTools();
        }
        log.info('page', '界面加载完成');

        init.initUpdateScheduler();
    } catch (error) {
        log.error('app', `数据库初始化失败: ${error.message}`);
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('db-init-failed', error.message);
        }
    }
}

main();
