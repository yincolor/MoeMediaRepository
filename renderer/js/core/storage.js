/**
 * storage.js - 统一持久化层（localforage）
 *
 * 设计目标：
 *  - 全应用（收藏、历史、进度、播放上下文、页面状态、全局设置）统一存进 localforage；
 *  - 对上层保持同步 API：启动时一次性把数据加载进内存，之后读取全同步，
 *    写入先更新内存，再按 key 串行异步落盘（IndexedDB）；
 *  - 首次运行把旧版本 localStorage 里的数据导入 localforage 并删除旧 key；
 *  - localforage 不可用时自动退回 localStorage 适配器，页面逻辑无需感知。
 *
 * 页面必须在初始化前 await Storage.ready()（utils.onReady 已统一处理）。
 */
(function (global) {
    'use strict';

    const DB_NAME = 'MoeMediaRepository';
    const STORE_NAME = 'app';
    const FALLBACK_PREFIX = 'moe.db:';

    /** 旧版本 localStorage 中保存为原始字符串的 key（其余 key 都是 JSON） */
    const RAW_LEGACY_KEYS = new Set([
        'currentVid', 'currentSite', 'currentPlayIndex',
        'currentEpisodeName', 'currentEpisodeUrl'
    ]);
    /** 旧版本用 '1' 表示 true 的一次性标记 */
    const FLAG_LEGACY_KEYS = new Set(['playFromStart', 'recommendRestorePending']);
    /** 旧版本遗留、无需保留的 key（直接删除） */
    const DROP_LEGACY_KEYS = ['playingM3U8Url'];
    /** 需要迁移的旧 localStorage key */
    const LEGACY_KEYS = [
        'favoriteVids', 'historyObjects', 'historyProgress',
        'currentVid', 'currentSite', 'currentPlayIndex',
        'currentEpisodeName', 'currentEpisodeUrl',
        'playFromStart', 'playbackSettings', 'appSettings',
        'recommendState', 'recommendRestorePending',
        'catalogFilter', 'catalogPosition'
    ];

    const memory = new Map();
    const writeChains = new Map();
    const pendingBeforeReady = new Set();
    let adapter = null;
    let readyPromise = null;

    function clone(value) {
        if (value === null || typeof value !== 'object') return value;
        try {
            return structuredClone(value);
        } catch (error) {
            return JSON.parse(JSON.stringify(value));
        }
    }

    /**
     * localStorage 回退适配器：localforage 缺失或 IndexedDB 不可用时使用
     */
    function createFallbackAdapter() {
        function prefixed(key) {
            return FALLBACK_PREFIX + key;
        }
        function readItem(key) {
            const raw = localStorage.getItem(prefixed(key));
            if (raw === null) return null;
            try {
                return JSON.parse(raw);
            } catch (error) {
                return null;
            }
        }
        return {
            ready: async () => {},
            getItem: async (key) => readItem(key),
            setItem: async (key, value) => {
                localStorage.setItem(prefixed(key), JSON.stringify(value));
            },
            removeItem: async (key) => {
                localStorage.removeItem(prefixed(key));
            },
            keys: async () => {
                const keys = [];
                for (let i = 0; i < localStorage.length; i++) {
                    const key = localStorage.key(i);
                    if (key && key.startsWith(FALLBACK_PREFIX)) {
                        keys.push(key.slice(FALLBACK_PREFIX.length));
                    }
                }
                return keys;
            },
            iterate: async (callback) => {
                const keys = [];
                for (let i = 0; i < localStorage.length; i++) {
                    const key = localStorage.key(i);
                    if (key && key.startsWith(FALLBACK_PREFIX)) {
                        keys.push(key.slice(FALLBACK_PREFIX.length));
                    }
                }
                for (const key of keys) {
                    const value = readItem(key);
                    if (callback(value, key) === false) break;
                }
            }
        };
    }

    function createAdapter() {
        if (global.localforage && typeof global.localforage.createInstance === 'function') {
            return global.localforage.createInstance({ name: DB_NAME, storeName: STORE_NAME });
        }
        console.warn('[Storage] localforage 未加载，退回 localStorage 适配器');
        return createFallbackAdapter();
    }

    /**
     * 迁移旧版 localStorage 数据（读取后删除旧 key）
     */
    async function importLegacyLocalStorage() {
        for (const key of LEGACY_KEYS) {
            let raw;
            try {
                raw = localStorage.getItem(key);
            } catch (error) {
                continue;
            }
            if (raw === null) continue;

            let value = raw;
            if (FLAG_LEGACY_KEYS.has(key)) {
                value = raw === '1' || raw === 'true';
            } else if (!RAW_LEGACY_KEYS.has(key)) {
                try {
                    value = JSON.parse(raw);
                } catch (error) {
                    // 旧数据不是合法 JSON，按原始字符串迁移
                }
            }

            memory.set(key, value);
            try {
                await adapter.setItem(key, value);
                localStorage.removeItem(key);
            } catch (error) {
                console.warn(`[Storage] 迁移旧配置 ${key} 失败:`, error);
            }
        }

        for (const key of DROP_LEGACY_KEYS) {
            try {
                localStorage.removeItem(key);
            } catch (error) {
                // 忽略清理失败
            }
        }
    }

    async function initialize() {
        adapter = createAdapter();
        await adapter.ready();
        await adapter.iterate((value, key) => {
            memory.set(key, value);
        });
        await importLegacyLocalStorage();

        // ready 之前发生的写入优先于磁盘内容
        for (const key of pendingBeforeReady) {
            await persistNow(key);
        }
        pendingBeforeReady.clear();
    }

    async function persistNow(key) {
        if (!adapter) return;
        if (memory.has(key)) {
            await adapter.setItem(key, memory.get(key));
        } else {
            await adapter.removeItem(key);
        }
    }

    /**
     * 把某个 key 的最新内存值串行写入磁盘
     * @param {string} key
     */
    function persist(key) {
        if (!adapter) {
            pendingBeforeReady.add(key);
            return;
        }

        const write = () => persistNow(key);
        const previous = writeChains.get(key);
        const chain = previous
            ? previous.then(write, write)
            : write();
        const guarded = Promise.resolve(chain).catch((error) => {
            console.warn(`[Storage] 写入 ${key} 失败:`, error);
        });
        writeChains.set(key, guarded);
        guarded.then(() => {
            if (writeChains.get(key) === guarded) writeChains.delete(key);
        });
    }

    function ready() {
        if (!readyPromise) {
            readyPromise = initialize().catch((error) => {
                console.error('[Storage] localforage 初始化失败，退回 localStorage 适配器:', error);
                adapter = createFallbackAdapter();
                return importLegacyLocalStorage().catch(() => {});
            });
        }
        return readyPromise;
    }

    function get(key, fallback) {
        return memory.has(key) ? clone(memory.get(key)) : fallback;
    }

    function set(key, value) {
        memory.set(key, clone(value));
        persist(key);
    }

    function remove(key) {
        memory.delete(key);
        persist(key);
    }

    function has(key) {
        return memory.has(key);
    }

    function keys() {
        return [...memory.keys()];
    }

    async function flush() {
        await Promise.all([...writeChains.values()]);
    }

    global.Storage = {
        ready,
        get,
        set,
        remove,
        has,
        keys,
        flush
    };

    global.addEventListener('pagehide', () => {
        flush().catch(() => {});
    });
})(window);
