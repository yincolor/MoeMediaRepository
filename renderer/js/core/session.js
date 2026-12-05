/**
 * session.js - 会话级临时数据层（sessionStorage）
 *
 * 只保存「跨页面传递、频繁更新、重启后可以重新生成」的临时状态，
 * 例如当前播放地址、当前影视/站点/剧集、浏览位置、一次性标记。
 *
 * 特点：
 *  - 同步读写：页面跳转前写入立即生效，不会出现 localforage 异步落盘竞态；
 *  - 同一窗口内跨页面导航保留；窗口关闭后自动清空；
 *  - 与持久层 core/storage.js（localforage）解耦，临时状态不写磁盘。
 *
 * 持久数据（收藏/历史/进度/设置）仍由 Storage 保存，不要放这里。
 */
(function (global) {
    'use strict';

    /** 使用会话层的 key（与 Store.KEYS 对应） */
    const KEYS = [
        'currentVid',
        'currentSite',
        'currentPlayIndex',
        'currentEpisodeName',
        'currentEpisodeUrl',
        'playingUrl',
        'playFromStart',
        'recommendRestorePending',
        'catalogPosition'
    ];

    /** 旧版本 localStorage 中对应的 key（playingUrl 旧名为 playingM3U8Url） */
    const LEGACY_ALIASES = {
        playingUrl: 'playingM3U8Url'
    };

    /** 旧数据按原始字符串保存的 key（其余按 JSON 解析） */
    const RAW_KEYS = new Set([
        'currentVid', 'currentSite', 'currentPlayIndex',
        'currentEpisodeName', 'currentEpisodeUrl', 'playingUrl'
    ]);

    /** 旧版本用 '1' 表示 true 的一次性标记 */
    const FLAG_KEYS = new Set(['playFromStart', 'recommendRestorePending']);

    const memory = new Map();
    let sessionAvailable = false;

    try {
        sessionStorage.setItem('__moe_session_probe__', '1');
        sessionStorage.removeItem('__moe_session_probe__');
        sessionAvailable = true;
    } catch (error) {
        sessionAvailable = false;
        console.warn('[Session] sessionStorage 不可用，临时状态退化为当前页面内存');
    }

    function setRaw(key, value) {
        if (sessionAvailable) {
            sessionStorage.setItem(key, JSON.stringify(value));
        } else {
            memory.set(key, value);
        }
    }

    function getRaw(key) {
        if (!sessionAvailable) {
            return memory.has(key) ? memory.get(key) : null;
        }
        const raw = sessionStorage.getItem(key);
        if (raw === null) return null;
        try {
            return JSON.parse(raw);
        } catch (error) {
            return null;
        }
    }

    /**
     * 把旧版 localStorage 里的临时字段迁移到 sessionStorage 并删除旧 key。
     * 每次页面加载执行一次：生产环境迁移后旧 key 不会再现；
     * 测试 preload 会重新写入旧 key，从而保持与旧测试相同的行为。
     */
    function importLegacyValues() {
        for (const key of KEYS) {
            const legacyKey = LEGACY_ALIASES[key] || key;
            let raw;
            try {
                raw = localStorage.getItem(legacyKey);
            } catch (error) {
                continue;
            }
            if (raw === null) continue;

            let value = raw;
            if (FLAG_KEYS.has(key)) {
                value = raw === '1' || raw === 'true';
            } else if (!RAW_KEYS.has(key)) {
                try {
                    value = JSON.parse(raw);
                } catch (error) {
                    // 非法 JSON 按原始字符串迁移
                }
            }

            setRaw(key, value);
            try {
                localStorage.removeItem(legacyKey);
            } catch (error) {
                // 忽略清理失败
            }
        }
    }

    function get(key, fallback) {
        const value = getRaw(key);
        return value === null ? fallback : value;
    }

    function set(key, value) {
        setRaw(key, value);
    }

    function remove(key) {
        if (sessionAvailable) {
            sessionStorage.removeItem(key);
        } else {
            memory.delete(key);
        }
    }

    function has(key) {
        if (!sessionAvailable) return memory.has(key);
        return sessionStorage.getItem(key) !== null;
    }

    function isTransient(key) {
        return KEYS.includes(key);
    }

    importLegacyValues();

    global.Session = {
        KEYS,
        get,
        set,
        remove,
        has,
        isTransient
    };
})(window);
