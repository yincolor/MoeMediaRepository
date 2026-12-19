# MoeMediaRepository · 萌萌影视仓库

当前版本：**1.1.1**

基于 Electron 的 PC 桌面在线影视剧播放器。提供影视库浏览、筛选、详情查看、多站点 / 多剧集切换、HLS 流媒体播放、海报缓存、观看历史与每日增量数据更新。界面以「手柄 / 键盘焦点导航」为核心，适合大屏与遥控器操作。

## 功能特性

- 影视库浏览：分类、年份、地区、标签、字母等条件筛选，支持分页
- 目录页记忆：已确认的筛选条件与上次浏览到的卡片会持久化，从详情页返回后继续浏览
- 详情页：海报、简介、演员 / 导演 / 编剧、多播放来源站点与剧集列表切换
- 播放页：使用本地内置的 [hls.js](https://github.com/video-dev/hls.js) 播放 m3u8 HLS 流媒体（不支持时回退原生 HLS）
- 流媒体磁盘缓存：反复观看同一站点 / 同一剧集时，m3u8 与分片命中本地缓存，不再重复占用网络带宽；缓存总量达到上限后从最久未访问的条目开始删除
- 收藏与观看历史（localforage 持久化）：进度按「站点 + 剧集名称/URL」稳定记录，源站剧集增删/重排后仍能命中同一集；再次播放自动续播，并显示「已从 xx:xx 继续播放」提示
- 历史页：分页加载、全部 / 未看完 / 已看完筛选、删除模式删除单条、清空全部（均带确认弹窗），卡片显示剧集名、相对观看时间与进度
- 详情页：显示上次观看位置，提供「继续播放 / 从头播放」；选集列表标记已看完 / 观看百分比
- 播放页：长按确认键打开播放设置，可调倍速、自动连播、完成判定阈值，支持选集面板与自动下一集；记住音量 / 倍速
- 全局设置页：播放默认值、流媒体缓存开关 / 上限 / 有效期、自动更新与重试、历史条数、目录分页、日志保留天数，修改后立即生效
- 随机推荐：根据观看历史的 Top3 标签按比例从最近更新的影视中随机推荐 10 部；支持推荐理由、换一批、不感兴趣、类型多样性与随机探索；从详情返回保留同一批推荐与焦点
- 一周更新页渐进渲染：影视信息分块拉取、先展示卡片再异步补海报（首页入口已隐藏，页面与逻辑保留）
- 海报图片按需下载并缓存到本地，缺失海报异步补下并推送渲染进程；明确返回 404 / 410 的失效 URL 会从 `t_poster` 删除，等待后续每日更新补充新 URL（主动取消、超时、5xx 等临时失败不会删除）
- 每日增量更新：独立 worker 线程下载 → 解压 → 解析 → 写库，不阻塞主进程 / 渲染进程
- 游戏手柄 / 键盘模拟导航（TV 风格操作），焦点唯一性自愈与自动收敛

## 技术栈

| 类别 | 技术 |
| --- | --- |
| 框架 | Electron 45 |
| 数据库 | better-sqlite3（WAL 模式） |
| 网络 | axios + axios-retry |
| 流媒体 | hls.js（本地内置 `renderer/js/hls/hls.min.js`） |
| 压缩 | `node:zlib`（增量数据 gzip）、`xz-decompress`（WASM，初始数据库 xz） |
| 构建 | electron-builder |

## 目录结构

```
.
├── main/                        # 主进程
│   ├── main.js                  #   入口：应用生命周期、窗口创建、启动流程
│   ├── init.js                  #   初始化：目录/日志/配置复制、数据库准备、更新线程与清理
│   ├── ipc.js                   #   IPC 注册（页面跳转、查询、海报下载、全局设置等）
│   ├── settings.js              #   主进程启动设置快照（settings.json，只读兜底）
│   ├── config.js                #   共享配置（常量、路径、workerData）
│   ├── core/                    #   主进程与 worker 共用模块
│   │   ├── log.js               #     日志（main_*.log / update_*.log 分文件）
│   │   ├── compress.js          #     gzip 压缩 / 解压
│   │   ├── xz.js                #     xz 流式解压 + SQLite 文件头校验
│   │   ├── lzma.js              #     xz 压缩/解压（可选，懒加载 node-liblzma）
│   │   ├── req.js               #     axios 网络请求封装
│   │   ├── rootpath.js          #     项目根路径
│   │   └── schedule.js          #     更新调度纯函数
│   ├── db/
│   │   ├── sql.js               #     数据库连接与查询
│   │   └── update.js            #     增量数据清洗与写库
│   ├── poster/
│   │   └── poster.js            #     海报缓存与下载
│   ├── stream/
│   │   └── cache.js             #     流媒体磁盘缓存（moe-stream:// 协议、LRU 淘汰）
│   └── worker/
│       ├── decompress-worker.js #     首次运行解压初始数据库（不阻塞主进程）
│       └── update-worker.js     #     每日增量更新线程
├── preload/
│   └── preload.js               # contextBridge 暴露 window.moebox API
├── renderer/                    # 渲染进程
│   ├── css/                     #   Theme.css（主题/组件）、common.css（共享布局）
│   ├── js/
│   │   ├── core/                #   渲染进程共享核心
│   │   │   ├── focus.js         #     FocusController：焦点模型 / 列表与网格移动 / 自愈
│   │   │   ├── posters.js       #     海报卡片渲染、批量填充、下载完成更新
│   │   │   ├── page.js          #     页面启动流程（DOM ready → 绑定 → init）
│   │   │   ├── storage.js       #     localforage 持久层（同步内存 + 异步落盘）
│   │   │   ├── session.js       #     sessionStorage 临时跨页状态（同步，窗口关闭即清）
│   │   │   └── store.js         #     状态与全局设置（收藏/历史/筛选/设置）
│   │   ├── components/          #   icon-btn / poster-card / text-btn 组件
│   │   ├── hls/                 #   hls.js（hls.min.js）
│   │   ├── page/                #   各页面控制器（catalog 的筛选弹窗独立为 catalog-menu.js）
│   │   ├── gamepad.js           #   手柄事件桥接
│   │   ├── keyboard_simulate.js #   键盘 → 手柄事件模拟
│   │   └── utils.js             #   网格列数、海报路径、页面导航等纯工具
│   ├── img/                     #   图标与默认海报
│   └── page/                    #   loading / home / catalog / detail / history / update / recommend / play / setting
├── tests/                       # Electron 无头端到端冒烟测试
├── media.db.xz                  # 初始数据库压缩包（首次运行解压；打包时放到可执行文件同级）
├── site_cfg.json                # 站点配置（site_name → 标题映射）
├── sql_cfg.json                 # 数据库表结构定义
├── update_url_prefix            # 更新源 URL 前缀
└── package.json
```

## 快速开始（开发）

```bash
# 安装依赖
npm install

# 启动应用
npm start
```

首次启动流程：

1. 主进程立即创建窗口并加载 `loading.html`，同时并行准备数据库；
2. 在用户数据目录下创建 `db/`、`logs/`、`tmp/` 等目录，并复制 `update_url_prefix`；
3. 若数据库不存在，则在 worker 线程中把项目根目录的 `media.db.xz` 流式解压为 `db/media.db`：
   - 先写入 `media.db.tmp`，完成后校验前 16 字节是否为 `SQLite format 3\0`，再原子重命名；
   - 失败时删除临时文件并在 loading 页显示错误；
4. 数据库就绪后加载 `home.html`；已存在数据库时直接进入首页；
5. 读取状态表 `t_update_state` 中记录的上次更新时间判断是否到期，按需启动更新线程。

### 运行期数据位置（Linux）

| 内容 | 路径 |
| --- | --- |
| 用户数据 | `~/.config/MoeMediaRepository/` |
| 数据库 | `~/.config/MoeMediaRepository/db/media.db` |
| 初始数据库来源（开发） | `<项目根>/media.db.xz` |
| 初始数据库来源（打包） | `<可执行文件目录>/media.db.xz` |
| 日志 | `~/.config/MoeMediaRepository/logs/main_*.log`、`update_*.log` |
| 更新前缀 | `~/.config/MoeMediaRepository/update_url_prefix` |
| 海报缓存 | `<系统缓存目录>/MoeMediaRepository/poster/` |
| 流媒体缓存 | `<系统缓存目录>/MoeMediaRepository/stream/` |
| 启动设置快照 | `<用户数据目录>/settings.json`（渲染进程 localforage 为权威来源，此文件仅用于启动兜底） |

## 配置说明

### `config.js`（`main/config.js`）

| 常量 | 默认值 | 说明 |
| --- | --- | --- |
| `UPDATE_INTERVAL_MS` | `5 * 60 * 1000` | 更新线程检测 / 重试间隔 |
| `UPDATE_HOURS` | `23` | 距上次更新多久后可再次更新 |
| `UPDATE_REQUEST_TIMEOUT_MS` | `30000` | 更新请求超时 |
| `UPDATE_MAX_RETRIES` | `10` | 更新失败后的最大重试次数（首次不计入，共最多 1 + 10 次） |
| `INITIAL_BACKFILL_DAYS` | `32` | 空库或 `time` 全为空时回填最近多少天 |
| `STREAM_CACHE_SCHEME` | `moe-stream` | 流媒体缓存自定义协议名 |
| `STREAM_CACHE_MAX_BYTES` | `4 GB` | 流媒体缓存默认总上限；设置页可调整，环境变量 `MOE_STREAM_CACHE_MAX_MB` 作为首次启动默认值 |
| `STREAM_CACHE_MAX_ENTRY_BYTES` | `64 MB` | 单个缓存条目上限，超过时只代理不落盘 |
| `STREAM_CACHE_PLAYLIST_TTL_MS` | `7 天` | VOD 播放列表缓存有效期，过期后重新回源 |

### `update_url_prefix`

更新源 URL 前缀。更新线程会拼接为：

```
<prefix>/<年>/<月>/<日>.json.gz
```

例如前缀为 `https://example.com/moemedia` 时，会请求 `https://example.com/moemedia/2026/10/18.json.gz`。

### 更新数据格式

`.json.gz` 解压后为 JSON 对象，结构为「站点名 → 影视记录数组」：

```json
{
  "站点名": [
    {
      "vid": "记录唯一ID",
      "vod_name": "标题",
      "vod_pic": "海报URL",
      "vod_play_url": "集名$m3u8URL#集名$m3u8URL",
      "...": "其他 MacCMS 风格字段"
    }
  ]
}
```

## 数据与更新机制

### 数据库

使用 better-sqlite3 单连接（WAL 模式 + `busy_timeout`），四张表：

- `t_info`：影视基础信息（`vid` 主键，含 `media_type`、`name`、`time` 等）
- `t_poster`：海报 URL（`vid` 关联）
- `t_playlist`：播放链接（`vid + site_name`，`url_list` 为 base64 编码文本）
- `t_update_state`：单行状态表，保存上次成功更新时间（`last_update_time`，`yyyy-MM-dd HH:mm:ss`）

`t_update_state` 由 `openDatabase()` 自动创建；旧版数据库升级时，若状态表为空则一次性从 `t_info` 的 `MAX(time)` 迁移，避免重复拉取历史更新。

中文等文本字段入库前经 URL-safe Base64 编码，出库时统一解码。

### 更新调度

- 上次成功更新时间保存在数据库 `t_update_state.last_update_time`（无需额外状态文件，随 `media.db` 一起备份迁移）。
- 主进程启动时读取该时间：
  - 已到期 → 立即启动更新线程；
  - 未到期 → 定时到下次可更新时间再启动。
- 更新线程完成全部写库后写入新的更新时间（日期部分为本次处理的最后文件日期，时间部分为完成时刻）。
- 空库或无有效状态时，按 `INITIAL_BACKFILL_DAYS` 回填最近 N 天。

### 更新线程（`worker_threads`）

独立于主进程执行「下载 → 解压 → 解析 → 写库」：

- 先请求全部待更新日期的 `.json.gz`，再按日期顺序统一写库；解压后按 `vid` 查重（存在则更新、不存在则新增），单次调用在一个事务内执行，失败自动回滚；
- 写库后按日期顺序计算可推进到的最新日期并写入 `t_update_state`；若后续日期失败，已完成的部分不会在下次重试时重复请求；
- 历史日期返回 404 视为当天无更新文件，跳过并允许进度越过该日期（更新文件不保证每天都有）；今天的 404 视为可能尚未发布，本轮结束并等待重试；
- 网络错误、解析错误等临时失败会阻断进度推进到该日期之前，避免永久漏掉该日期的更新；
- 失败每 `UPDATE_INTERVAL_MS` 重试一次，超过 `UPDATE_MAX_RETRIES` 后放弃并退出线程；
- 更新成功后线程退出，下次启动应用时再次检测。

## 流媒体缓存

反复观看同一部剧时会重复请求相同的 m3u8 与分片。播放页现在把 hls.js 发出的每个请求改写成自定义协议：

```
moe-stream://<base32(origin)>.s/<原始 path><原始 query>
```

origin（协议 + 主机 + 端口）用 base32 编码后放在 hostname，路径与查询串保持原样。这样 hls.js 解析播放列表里的相对地址（例如 AES-128 的 `enc.key`、相对分片）时，hostname 中的 origin 不会丢失，主进程仍能还原真实 URL。

主进程的 `main/stream/cache.js` 统一处理这些请求：

- **命中缓存**：直接读磁盘返回，支持 `Range` / `206`（HLS byte-range 分片）；
- **未命中**：通过 `net.fetch` 回源（转发 UA / Accept 等请求头），成功后按需落盘；
- 缓存文件格式为 `4 字节元信息长度 + JSON 元信息 + 数据体`，先写 `.part` 再原子 rename；
- 缓存 key 为原始 URL 的 SHA-256，按前两位散列到子目录；
- 只缓存 GET / HTTP 200 的流媒体资源（m3u8、ts、m4s、mp4、key、vtt 等）；
- 直播媒体播放列表（无 `#EXT-X-ENDLIST`）不落盘，避免回看时使用过期切片；VOD 播放列表默认 7 天过期；
- 单条超过 64 MB 时只代理不落盘；
- 总大小超过设置页配置的上限时，从**最久未访问**（LRU，命中时刷新 mtime）的条目开始删除，直到能放下新条目；
- 总上限为「无限」时不执行淘汰；关闭缓存后仍可代理播放，但不再落盘；
- 缓存初始化失败时自动降级为直连源站，不影响播放；
- 只有 hls.js 播放路径经过缓存，原生 HLS 回退（macOS 等场景）仍直连源站；
- 设置页可实时调整开关 / 上限 / VOD 播放列表有效期，并可一键清空缓存；
- 删除 `<系统缓存目录>/MoeMediaRepository/stream/` 目录也可手动清空缓存。

首次启动的默认上限可用环境变量指定（单位 MB，作为设置页初始默认值）：

```bash
MOE_STREAM_CACHE_MAX_MB=2048 npm start
```

## 全局设置

设置页（`setting.html`）的所有可编辑设置都保存在渲染进程的 localforage 中，是唯一权威来源：

| 分组 | 设置项 |
| --- | --- |
| 播放 | 默认音量、默认倍速、自动连播、快进 / 快退步长 |
| 流媒体缓存 | 启用缓存、缓存上限（1/2/4/8/16/32/64 GB/无限）、VOD 播放列表有效期、缓存占用与清空 |
| 数据更新 | 自动更新、检查周期（6/12/24 小时）、失败重试次数、立即检查更新 |
| 历史与浏览 | 观看历史保留条数、目录每页数量 |
| 日志 | 日志保留天数 |

保存流程：

1. `Store.setAppSettings()` / `Store.setPlaybackSettings()` 写入 localforage（同步更新内存 + 异步落盘）；
2. 设置页通过 `moebox.applyAppSettings()` 把主进程需要的项推送过去；
3. 主进程把缓存开关 / 上限 / 有效期应用到 `stream/cache.js`（上限调小会立即 LRU 淘汰），
   日志保留天数立即生效，更新调度按「自动更新 / 周期 / 重试次数」重排；
4. 主进程同时写入一份只读启动快照 `settings.json`，仅用于窗口加载前初始化，不作为用户编辑入口。

## 渲染进程架构

### 焦点与页面生命周期

- `core/focus.js`：`FocusController` 统一维护「同一时刻只有一个 `.focus`」：
  - `set / clear / moveList / moveGrid / moveToItem / moveToGroup`；
  - `clampIndex` 收敛非法下标；
  - `recoverFocus` 在焦点元素被移除后自愈；
  - `validateFocus` 在每次 `set` 后收敛重复焦点；
  - `bindGamepad` 绑定 `gp:*` 事件（含长按），处理器执行前先自愈；
  - 焦点滚动统一走 `utils.scrollIntoViewWithMargin`：只滚动最近的滚动容器，并预留 `--focus-scroll-margin`（默认 2em）安全边距，避免 outline / 阴影贴边被裁切；设置页用 `data-focus-scroll` 让整行参与滚动。
- `core/page.js`：`Page.start({ focus, handlers, posterUpdates, init })` 统一页面启动顺序。
- `core/posters.js`：海报卡片创建、渲染、批量填充 URL；`fillPosterUrlsLater` 在下一帧再请求海报，保证卡片优先展示。
- `core/storage.js`：`window.Storage` 持久层，底层为 localforage（IndexedDB）：
  - 启动时一次性把数据加载进内存，`Store` 的读取仍然同步；写入先更新内存，再按 key 串行异步落盘；
  - 首次运行把旧版本 localStorage 中的持久数据导入 localforage 并删除旧 key；
  - localforage 不可用时自动退回 localStorage 适配器（前缀 `moe.db:`）。
- `core/session.js`：`window.Session` 会话层，底层为 sessionStorage：
  - 保存跨页面传递的临时状态：`playingUrl`、`currentVid`、`currentSite`、`currentPlayIndex`、`currentEpisodeName/Url`、`playFromStart`、`recommendRestorePending`、`catalogPosition`；
  - 读写同步，页面跳转前立即生效，不会出现 localforage 异步落盘的竞态（快速切换影视剧不会播到上一个）；
  - 同一窗口内跨 `file://` 页面导航保留，窗口关闭自动清空；临时状态不写磁盘。
- `core/store.js`：`window.Store` 集中管理状态与设置，并按 key 自动路由到 sessionStorage（临时）或 localforage（持久）：
  - 持久数据：收藏、观看历史、`historyProgress`、播放设置、`appSettings`、推荐页状态、目录筛选条件；
  - 临时数据：当前播放上下文、播放地址、一次性标记、目录浏览位置；
  - 进度按「vid + 站点 + 剧集名称/URL key」保存，不再限制每部影视的进度集数；历史保留条数由设置页控制（默认 2000）；
  - 旧版本嵌套在 `historyObjects` 里的进度会在首次读取时自动迁移到独立 key；
  - 页面初始化前由 `utils.onReady` 统一等待 `Storage.ready()`；`utils.gotoPage` 仍会 flush 持久数据，作为历史/设置写入的安全网。
- `utils.js`：只保留纯工具（网格列数、海报路径转换、页面导航、DOM ready）。

### 页面控制器

| 页面 | 控制器 | 说明 |
| --- | --- | --- |
| loading.html | — | 启动等待页，数据库失败时原地显示错误 |
| home.html | `page/home.js` | 收藏列表 + 标题栏导航 |
| catalog.html | `page/catalog.js` + `page/catalog-menu.js` | 海报网格与分页；筛选弹窗独立成类 |
| detail.html | `page/detail.js` | 影视详情、站点/剧集切换、收藏 |
| history.html | `page/history.js` | 历史分页、筛选、删除模式、剧集/时间/进度展示 |
| update.html | `page/update.js` | 一周更新，按天分组、分块渐进渲染（首页入口已隐藏） |
| recommend.html | `page/recommend.js` | 推荐批次持久化、推荐理由、换一批、不感兴趣、多样性 |
| play.html | `page/play.js` | HLS 播放（经流媒体缓存协议）、续播提示、播放设置、选集、自动连播、进度保存 |
| setting.html | `page/setting.js` | 全局设置（播放 / 缓存 / 更新 / 历史 / 日志），修改即保存并推送主进程 |

目录页状态：
- 筛选条件仅在点「确认筛选条件」时写入 `Store.catalogFilter`，关闭弹窗放弃未确认选择；
- 进入详情前记录 `Store.catalogPosition = { vid, page }`，返回目录页时一次性恢复焦点到该卡片（最多回补 20 页数据）。

### 按钮与弹窗样式约定

- `icon-btn` 与 `text-btn` 共用同一套基础表面：透明背景、1px 透明边框、`--border-radius` 圆角，默认不显示独立底色或渐变。
- 聚焦态统一由 `Theme.css` 的 `icon-btn.focus / text-btn.focus` 提供：2px 焦点外框、淡强调色背景与强调色光晕。
- `text-btn[selected]` 使用淡强调色背景 + 强调色边框表示选中，不再使用紫色渐变；选中且聚焦时文字提亮。
- 详情页的「未收藏 / 开始播放 / 从头播放」使用 `icon-btn` 默认左图标右文字布局，不再单独覆盖背景、边框、圆角或阴影。
- 确认弹窗统一使用 `position: fixed; inset: 0; margin: auto` 视口居中，限制 `max-height: 86vh`，内容过长时内部滚动。

## 渲染进程 API

`preload.js` 通过 `contextBridge` 暴露 `window.moebox`：

| 方法 | 说明 |
| --- | --- |
| `getInfoListByVidList(vids)` | 查询影视信息 |
| `getPosterFilePathListByVids(vids)` | 获取已缓存海报本地路径（不等待下载） |
| `getPlaylistsListByVidList(vids)` | 获取播放链接映射 |
| `getVidsByFilter(filter, pageIndex, pageSize)` | 条件筛选影视 ID |
| `getGroupNames()` | 获取影视类型列表 |
| `getSiteCfg()` | 获取站点配置 |
| `getRecentVids()` | 获取最近更新列表 |
| `getRecommendCandidates(limit)` | 获取最近更新候选（vid + tags + media_type），用于随机推荐 |
| `applyAppSettings(settings)` | 把渲染进程中的权威设置推送给主进程（缓存 / 更新 / 日志即时生效） |
| `getStreamCacheStats()` | 获取缓存占用、条目数与上限 |
| `clearStreamCache()` | 清空流媒体缓存 |
| `checkUpdateNow()` | 立即检查更新（取消排期并启动更新线程） |
| `streamCacheScheme` | 流媒体缓存协议名（如 `moe-stream`）；为 `null` 时播放页直连源站 |
| `onUpdatePoster(cb)` | 监听海报下载完成推送 |
| `onDbInitFailed(cb)` | 监听数据库初始化失败（loading 页使用） |
| `gotoPage(oldPage, newPage)` | 页面跳转 |
| `backPage()` | 返回上一页 |
| `quit()` | 退出应用 |

## 输入控制

- 手柄：`gamepad.js` 发出 `gp:up` / `gp:down` / `gp:left` / `gp:right` / `gp:confirm` / `gp:confirm-long` / `gp:back` 及方向键长按事件。
- 键盘：`keyboard_simulate.js` 将按键模拟为上述手柄事件（开发与打包环境均启用）；长按 J 对应 `gp:confirm-long`。
- 播放页：确认键播放 / 暂停，长按确认键打开播放设置，左右键按设置页的步长快退 / 快进（默认 5 秒），长按连续时移（固定 3 秒 / 次），上下键调节音量，返回键关闭菜单 / 回上一页。
- 设置页：上下选择设置行，左右调整滑块 / 开关 / 选项，确认切换或执行按钮，返回键回到上一页。
- 历史页：工具栏「删除」进入删除模式（按钮变为「取消删除」），确认键删除单条，返回键退出；「清空历史」需二次确认，确认按钮显示「清空」。
- 推荐页：上方向键进入工具条，「换一批 / 不感兴趣」通过确认键执行。

## 测试

```bash
npm test
```

使用 Electron 无头模式（`--headless --no-sandbox --disable-gpu`）加载各页面，注入桩 `window.moebox` 与旧版 localStorage 预置数据（首次加载会迁移到 localforage），覆盖：

- loading / home / history / update / recommend / catalog / detail / play / setting 页面加载与渲染；
- 焦点唯一性、方向键导航、单卡片边界、焦点丢失自愈、重复焦点收敛；
- 历史进度条 / 已看完标记、相对观看时间、筛选、删除单条、清空全部、删除模式按钮文案、清空确认按钮文案、进度按剧集名称稳定命中；
- 随机推荐数量、排除历史、推荐理由、批次/焦点恢复、换一批、不感兴趣补位；
- 详情页上次观看、继续播放 / 从头播放、选集进度标记；
- 播放页长按确认打开设置、倍速、自动连播、完成阈值、选集面板；
- 目录筛选弹窗开合与内部层级导航；
- 筛选条件持久化、浏览位置恢复；
- 设置页渲染、缓存开关 / 上限 / 日志保留天数调整、焦点行滚动安全间距；
- sessionStorage 临时播放上下文跨页面保留、且不写入 localforage；
- 一周更新页在「海报请求未完成时」卡片与焦点已就绪。

测试不依赖真实数据库与网络。构建产物通过 `build.files` 排除 `tests/`。

## 打包

```bash
npm run build:linux
```

使用 electron-builder 打包，产物输出到 `dist/`。

- `media.db.xz` 通过 `extraFiles` 放到**可执行文件同级目录**（首次运行解压到用户数据目录）；
- `sql_cfg.json`、`site_cfg.json`、`update_url_prefix` 通过 `extraResources` 放入 `resources/`；
- 开发依赖与测试目录不随包分发。

## 更新记录

### 1.1.1

- 存储分层：localforage 保存收藏 / 历史 / 进度 / 设置；sessionStorage 保存当前播放上下文等临时跨页数据，修复快速切换影视剧仍播放上一个的问题；
- 新增全局设置页：播放默认值、流媒体缓存开关 / 上限 / 有效期、自动更新、历史条数、目录分页、日志保留天数；
- 流媒体缓存支持运行时开关 / 上限 / 清空，修复播放列表相对地址（如 `enc.key`）解析丢失 origin 的问题；
- 焦点滚动统一为“最近滚动容器 + 安全边距”，避免焦点外框在容器顶部 / 底部被裁切；
- 移除临时频道直播功能（已归档到 `tmp/iptv-removed/`）。

## 许可证

[AGPL-3.0-or-later](https://www.gnu.org/licenses/agpl-3.0.html)
