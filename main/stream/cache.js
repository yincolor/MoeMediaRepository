/**
 * cache.js - 流媒体（HLS）磁盘缓存
 *
 * 播放页不再直接请求源站，而是把 hls.js 发出的每个请求改写成自定义协议：
 *   moe-stream://s/<base64url(原始 URL)>
 * 主进程在这里统一处理：
 *   1. 命中缓存 → 直接读磁盘返回（支持 Range / 206）；
 *   2. 未命中   → 通过 net.fetch 回源，拿到完整响应后落盘，再返回给渲染进程。
 *
 * 缓存策略：
 *   - 只缓存 GET、HTTP 200、可识别的流媒体资源（m3u8 / ts / m4s / mp4 / key / vtt 等）；
 *   - 直播播放列表（缺少 #EXT-X-ENDLIST 的媒体列表）不落盘，避免回看时拿到过期切片；
 *   - VOD 播放列表超过 playlistTtlMs 后重新回源，避免源站更新后一直用旧列表；
 *   - 单个资源超过 maxEntryBytes 时只代理不落盘，避免整段大 MP4 撑爆缓存；
 *   - 总大小超过 maxBytes 时，从「最久未访问」的条目开始删除（LRU 淘汰）；
 *   - 文件、元信息与数据体写在同一文件里（4 字节元信息长度 + JSON 元信息 + 数据体），
 *     先写 <key>.bin.part 再原子 rename，进程被强杀也不会留下半个可用条目。
 */
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { net, protocol } = require('electron');
const log = require('../core/log.js');
const config = require('../config.js');
const { getRandomUA } = require('../core/req.js');

const SCHEME = config.STREAM_CACHE_SCHEME;

/** 缓存文件头部：4 字节大端整数，表示随后 JSON 元信息的字节数 */
const META_LENGTH_BYTES = 4;
/** 元信息长度上限，防止读到损坏文件时分配过大内存 */
const MAX_META_LENGTH = 64 * 1024;
/** 命中缓存后最多每 60 秒刷新一次文件 mtime，避免每个分片都写一次 inode */
const TOUCH_INTERVAL_MS = 60 * 1000;
/** 回源超时（分片通常只有几百 KB ~ 几 MB，60 秒足够） */
const UPSTREAM_TIMEOUT_MS = 60 * 1000;

/** 按扩展名识别可缓存的流媒体资源 */
const CACHEABLE_EXTENSIONS = new Set([
    'm3u8', 'm3u',
    'ts', 'm2ts', 'mts',
    'm4s', 'mp4', 'm4v', 'm4a', 'cmfv', 'cmfa',
    'aac', 'mp3', 'ac3', 'ec3',
    'key', 'vtt', 'webvtt'
]);

/** 按响应头兜底识别可缓存的流媒体资源（部分 CDN 的地址没有扩展名） */
const CACHEABLE_CONTENT_TYPE_PATTERNS = [
    /^video\//,
    /^audio\//,
    /^application\/(vnd\.apple\.mpegurl|x-mpegurl|mpegurl|octet-stream|mp2t|iso\.segment)/
];

/** 不转发给源站的请求头（逐跳头 / 由 Chromium 自己管理 / 会破坏跨域回源的头） */
const DROPPED_REQUEST_HEADERS = new Set([
    'host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding',
    'upgrade', 'te', 'trailer', 'content-length', 'accept-encoding',
    'origin', 'referer'
]);

const CONTENT_TYPES_BY_EXTENSION = {
    m3u8: 'application/vnd.apple.mpegurl',
    m3u: 'application/vnd.apple.mpegurl',
    ts: 'video/mp2t',
    m2ts: 'video/mp2t',
    mts: 'video/mp2t',
    m4s: 'video/iso.segment',
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    m4a: 'audio/mp4',
    cmfv: 'video/mp4',
    cmfa: 'audio/mp4',
    aac: 'audio/aac',
    mp3: 'audio/mpeg',
    ac3: 'audio/ac3',
    ec3: 'audio/eac3',
    key: 'application/octet-stream',
    vtt: 'text/vtt',
    webvtt: 'text/vtt'
};

let cacheDir = '';
let maxBytes = 0;
let maxEntryBytes = 0;
let playlistTtlMs = 0;
let enabled = false;
let totalBytes = 0;

/** key(sha256) → { key, file, size, lastAccess, meta } */
const entries = new Map();
/** key → 最近一次刷新 mtime 的时间，用于节流 */
const lastTouchAt = new Map();
/** 串行化「写缓存 / 淘汰」操作，避免总大小统计错乱 */
let operationChain = Promise.resolve();

/**
 * 注册自定义协议（必须在 app ready 之前调用）
 */
function registerPrivilegedScheme() {
    protocol.registerSchemesAsPrivileged([{
        scheme: SCHEME,
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            corsEnabled: true,
            stream: true,
            bypassCSP: true
        }
    }]);
}

/**
 * 初始化缓存：扫描已有条目、启动协议处理器。
 * 任何失败都只降级为「不缓存但仍可代理播放」，不阻塞应用启动。
 * @param {{dir: string, enabled?: boolean, maxBytes: number, maxEntryBytes: number, playlistTtlMs: number}} options
 *        maxBytes = 0 表示不限总大小（仍可落盘）；是否落盘由 enabled 单独控制
 * @returns {Promise<boolean>} 是否真正启用了缓存
 */
async function init(options) {
    cacheDir = options.dir || '';
    maxBytes = Math.max(0, Number(options.maxBytes) || 0);
    maxEntryBytes = Math.max(0, Number(options.maxEntryBytes) || 0);
    playlistTtlMs = Math.max(0, Number(options.playlistTtlMs) || 0);
    enabled = options.enabled !== false;

    try {
        if (!cacheDir) throw new Error('缓存目录为空');
        await fsp.mkdir(cacheDir, { recursive: true });
        await loadExistingEntries();
    } catch (error) {
        enabled = false;
        log.error('cache', `流媒体缓存初始化失败，本次运行不做缓存：${error.message}`);
    }

    protocol.handle(SCHEME, handleProtocolRequest);

    if (enabled) {
        log.info('cache', `流媒体缓存已启用：目录 ${cacheDir}，` +
            `上限 ${maxBytes > 0 ? formatBytes(maxBytes) : '不限'}，` +
            `单条上限 ${formatBytes(maxEntryBytes)}，当前 ${formatBytes(totalBytes)} / ${entries.size} 个条目`);
    } else {
        log.info('cache', '流媒体缓存已关闭或初始化失败，仅代理播放请求');
    }
    return enabled;
}

/* ======================== URL 封装 / 解析 ======================== */


/** base32 小写编码：hostname 会被 Chromium 规范化为小写，base32 不受影响 */
const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function encodeBase32(text) {
    const bytes = Buffer.from(String(text), 'utf8');
    let bits = 0;
    let value = 0;
    let output = '';
    for (const byte of bytes) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) {
        output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
    }
    return output;
}

function decodeBase32(encoded) {
    let bits = 0;
    let value = 0;
    const bytes = [];
    for (const char of String(encoded).toLowerCase()) {
        const index = BASE32_ALPHABET.indexOf(char);
        if (index < 0) continue;
        value = (value << 5) | index;
        bits += 5;
        if (bits >= 8) {
            bytes.push((value >>> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }
    return Buffer.from(bytes).toString('utf8');
}

function encodeOriginHost(origin) {
    const encoded = encodeBase32(origin);
    const chunks = encoded.match(/.{1,48}/g) || [''];
    return `${chunks.join('.')}.s`;
}

/**
 * 把原始 URL 包装成缓存协议 URL。
 * 新格式：moe-stream://<originBase32>.s/<原始 path><原始 search>
 * origin（协议 + 主机 + 端口）放入 hostname，路径/查询串保持原样，
 * 这样 hls.js 解析播放列表里的相对地址时 origin 不会丢失。
 *
 * @param {string} url
 */
function wrapUrl(url) {
    let parsed;
    try {
        parsed = new URL(String(url));
    } catch (error) {
        return String(url);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return String(url);

    const auth = parsed.username
        ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@`
        : '';
    const origin = `${parsed.protocol}//${auth}${parsed.host}`;
    return `${SCHEME}://${encodeOriginHost(origin)}${parsed.pathname || '/'}${parsed.search}`;
}

/**
 * 从缓存协议 URL 还原原始 URL。
 * 兼容：
 *  - 新格式 moe-stream://<originBase32>.s/<path>
 *  - 旧格式 moe-stream://s/<base64url(完整 URL)>
 * @param {string} wrapped
 * @returns {string|null}
 */
function unwrapUrl(wrapped) {
    try {
        const parsed = new URL(wrapped);
        if (parsed.protocol !== `${SCHEME}:`) return null;

        const host = (parsed.hostname || '').toLowerCase();
        if (host.endsWith('.s')) {
            const origin = decodeBase32(host.slice(0, -2).split('.').join(''));
            if (!/^https?:\/\/[^/?#]+$/i.test(origin)) return null;
            const target = `${origin.replace(/\/$/, '')}${parsed.pathname || '/'}${parsed.search}`;
            try {
                const checked = new URL(target);
                return checked.protocol === 'http:' || checked.protocol === 'https:' ? target : null;
            } catch (error) {
                return null;
            }
        }

        // 兼容旧格式
        const token = parsed.pathname.replace(/^\/+/, '');
        if (!token) return null;
        const url = Buffer.from(token, 'base64url').toString('utf8');
        return /^https?:\/\//i.test(url) ? url : null;
    } catch (error) {
        return null;
    }
}

function hashUrl(url) {
    return crypto.createHash('sha256').update(url).digest('hex');
}

function entryFilePath(key) {
    return path.join(cacheDir, key.slice(0, 2), `${key}.bin`);
}

function extensionOf(url) {
    try {
        const pathname = new URL(url).pathname;
        const name = pathname.slice(pathname.lastIndexOf('/') + 1);
        const dot = name.lastIndexOf('.');
        return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
    } catch (error) {
        return '';
    }
}

function isPlaylistResource(url, contentType) {
    const ext = extensionOf(url);
    return ext === 'm3u8' || ext === 'm3u' || contentType.includes('mpegurl');
}

function isCacheableResource(url, contentType) {
    if (CACHEABLE_EXTENSIONS.has(extensionOf(url))) return true;
    return CACHEABLE_CONTENT_TYPE_PATTERNS.some((pattern) => pattern.test(contentType));
}

/**
 * 直播媒体播放列表（没有 #EXT-X-ENDLIST，也不是 master 列表）不缓存
 * @param {Buffer} body
 * @param {string} contentType
 */
function isLivePlaylist(body, contentType) {
    if (!contentType.includes('mpegurl') && !/EXTM3U/.test(body.subarray(0, 64).toString('utf8'))) {
        return false;
    }
    const text = body.toString('utf8');
    if (!text.includes('#EXTM3U')) return false;
    return !text.includes('#EXT-X-ENDLIST') &&
        !text.includes('#EXT-X-STREAM-INF') &&
        !text.includes('#EXT-X-MEDIA:');
}

function guessContentType(url) {
    return CONTENT_TYPES_BY_EXTENSION[extensionOf(url)] || 'application/octet-stream';
}

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index++;
    }
    return `${value.toFixed(value >= 100 || index === 0 ? 0 : 1)} ${units[index]}`;
}

/* ======================== 已有条目扫描 ======================== */

async function loadExistingEntries() {
    entries.clear();
    lastTouchAt.clear();
    totalBytes = 0;

    const shards = await fsp.readdir(cacheDir, { withFileTypes: true });
    for (const shard of shards) {
        const shardPath = path.join(cacheDir, shard.name);
        if (!shard.isDirectory()) {
            if (shard.name.endsWith('.part')) {
                await fsp.rm(shardPath, { force: true }).catch(() => {});
            }
            continue;
        }

        const names = await fsp.readdir(shardPath).catch(() => []);
        for (const name of names) {
            const file = path.join(shardPath, name);
            if (name.endsWith('.part')) {
                // 上次异常退出遗留的半成品
                await fsp.rm(file, { force: true }).catch(() => {});
                continue;
            }
            if (!/^[0-9a-f]{64}\.bin$/.test(name)) continue;

            const stat = await fsp.stat(file).catch(() => null);
            if (!stat || !stat.isFile()) continue;

            const key = name.slice(0, -4);
            entries.set(key, { key, file, size: stat.size, lastAccess: stat.mtimeMs, meta: null });
            totalBytes += stat.size;
        }
    }

    // 上限可能被用户调小，启动时就先淘汰到上限之内
    await enforceLimit(0);
}

/* ======================== 缓存条目读写 ======================== */

/**
 * 串行执行缓存写 / 淘汰操作
 * @template T
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
function exclusive(task) {
    const result = operationChain.then(task, task);
    operationChain = result.then(() => undefined, () => undefined);
    return result;
}

/**
 * 读取缓存文件头部的元信息
 * @returns {Promise<{meta: object, metaLength: number}|null>}
 */
async function readMeta(file) {
    let handle = null;
    try {
        handle = await fsp.open(file, 'r');
        const lengthBuffer = Buffer.alloc(META_LENGTH_BYTES);
        const lengthRead = await handle.read(lengthBuffer, 0, META_LENGTH_BYTES, 0);
        if (lengthRead.bytesRead !== META_LENGTH_BYTES) return null;

        const metaLength = lengthBuffer.readUInt32BE(0);
        if (metaLength <= 0 || metaLength > MAX_META_LENGTH) return null;

        const metaBuffer = Buffer.alloc(metaLength);
        const metaRead = await handle.read(metaBuffer, 0, metaLength, META_LENGTH_BYTES);
        if (metaRead.bytesRead !== metaLength) return null;

        return { meta: JSON.parse(metaBuffer.toString('utf8')), metaLength };
    } catch (error) {
        return null;
    } finally {
        if (handle) await handle.close().catch(() => {});
    }
}

/**
 * 查询缓存条目（顺带处理播放列表过期）
 * @param {string} key
 * @returns {Promise<{key: string, file: string, size: number, lastAccess: number, meta: object, metaLength: number, bodyOffset: number}|null>}
 */
async function lookupEntry(key) {
    const entry = entries.get(key);
    if (!entry) return null;

    const stat = await fsp.stat(entry.file).catch(() => null);
    if (!stat || !stat.isFile()) {
        // 文件被外部删除，修正内存统计（delete 成功才扣减，避免并发重复扣减）
        if (entries.delete(key)) {
            lastTouchAt.delete(key);
            totalBytes = Math.max(0, totalBytes - entry.size);
        }
        return null;
    }

    entry.size = stat.size;
    entry.lastAccess = stat.mtimeMs;

    if (!entry.meta) {
        const loaded = await readMeta(entry.file);
        if (!loaded) {
            await removeEntry(key);
            return null;
        }
        entry.meta = loaded.meta;
        entry.metaLength = loaded.metaLength;
    }

    // 播放列表可能被源站更新，超过有效期后重新回源
    const savedAt = Number(entry.meta.savedAt) || 0;
    if (entry.meta.playlist && playlistTtlMs > 0 && Date.now() - savedAt > playlistTtlMs) {
        await removeEntry(key);
        return null;
    }

    const bodyOffset = META_LENGTH_BYTES + entry.metaLength;
    if (entry.size < bodyOffset) {
        await removeEntry(key);
        return null;
    }

    return {
        key,
        file: entry.file,
        size: entry.size,
        lastAccess: entry.lastAccess,
        meta: entry.meta,
        metaLength: entry.metaLength,
        bodyOffset
    };
}

/**
 * 命中缓存时刷新「最近访问时间」（节流），供 LRU 淘汰排序使用
 * @param {{key: string, file: string}} entry
 */
async function touchEntry(entry) {
    const now = Date.now();
    const last = lastTouchAt.get(entry.key) || 0;
    if (now - last < TOUCH_INTERVAL_MS) return;

    lastTouchAt.set(entry.key, now);
    const info = entries.get(entry.key);
    if (info) info.lastAccess = now;
    await fsp.utimes(entry.file, new Date(now), new Date(now)).catch(() => {});
}

/**
 * 删除一个缓存条目（文件被占用时保留条目，下次继续尝试）
 * @returns {Promise<boolean>} 是否真正删除
 */
async function removeEntry(key) {
    const entry = entries.get(key);
    if (!entry) return false;

    try {
        await fsp.rm(entry.file, { force: true });
    } catch (error) {
        log.warn('cache', `删除缓存文件失败（稍后重试）：${entry.file}，${error.message}`);
        return false;
    }

    // 并发调用时只有真正从 map 中删掉的那次才扣减总大小
    if (!entries.delete(key)) return true;
    lastTouchAt.delete(key);
    totalBytes = Math.max(0, totalBytes - entry.size);
    return true;
}

/**
 * 按最久未访问顺序删除，直到能在上限内再放入 extraBytes
 * @param {number} extraBytes
 */
async function enforceLimit(extraBytes) {
    if (maxBytes <= 0) return;
    if (totalBytes + extraBytes <= maxBytes) return;

    const victims = [...entries.values()].sort((a, b) => a.lastAccess - b.lastAccess);
    let removed = 0;
    let freed = 0;

    for (const victim of victims) {
        if (totalBytes + extraBytes <= maxBytes) break;
        const size = victim.size;
        if (await removeEntry(victim.key)) {
            removed++;
            freed += size;
        }
    }

    if (removed > 0) {
        log.info('cache', `缓存达到上限，已淘汰最久未访问的 ${removed} 个条目，释放 ${formatBytes(freed)}；` +
            `当前 ${formatBytes(totalBytes)}`);
    }
}

/**
 * 把回源结果写入缓存
 * @returns {Promise<boolean>}
 */
function storeEntry(key, url, contentType, body) {
    const meta = {
        url,
        contentType,
        playlist: isPlaylistResource(url, contentType),
        savedAt: Date.now()
    };
    const metaBuffer = Buffer.from(JSON.stringify(meta), 'utf8');
    const lengthBuffer = Buffer.alloc(META_LENGTH_BYTES);
    lengthBuffer.writeUInt32BE(metaBuffer.length, 0);
    const payload = Buffer.concat([lengthBuffer, metaBuffer, body]);

    return exclusive(async () => {
        const existing = entries.get(key);
        if (existing) await removeEntry(key);
        if (!enabled) return false;

        try {
            await enforceLimit(payload.length);
            const file = entryFilePath(key);
            await fsp.mkdir(path.dirname(file), { recursive: true });
            const tmpFile = `${file}.part`;
            await fsp.writeFile(tmpFile, payload);
            await fsp.rename(tmpFile, file);

            const stat = await fsp.stat(file);
            entries.set(key, {
                key,
                file,
                size: stat.size,
                lastAccess: Date.now(),
                meta,
                metaLength: metaBuffer.length
            });
            lastTouchAt.set(key, Date.now());
            totalBytes += stat.size;
            return true;
        } catch (error) {
            log.warn('cache', `写入缓存失败：${url}，${error.message}`);
            return false;
        }
    });
}

/* ======================== 响应构造 ======================== */

function corsHeaders() {
    return {
        'access-control-allow-origin': '*',
        'access-control-expose-headers': '*'
    };
}

function textResponse(status, message) {
    return new Response(message, {
        status,
        headers: { ...corsHeaders(), 'content-type': 'text/plain; charset=utf-8' }
    });
}

/**
 * 从回源响应中只保留播放必需的头，其余（content-length / content-encoding）
 * 由我们重新生成，避免代理后长度或编码不一致。
 */
function upstreamHeaders(upstream) {
    const headers = corsHeaders();
    const contentType = upstream.headers.get('content-type');
    if (contentType) headers['content-type'] = contentType;
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) headers['content-range'] = contentRange;
    return headers;
}

function readStream(file, start, end) {
    return Readable.toWeb(fs.createReadStream(file, { start, end }));
}

/**
 * 解析单段 Range 请求；不支持的格式返回 null（回退完整响应）
 * @returns {{start: number, end: number}|'invalid'|null}
 */
function parseRange(header, size) {
    if (!header) return null;
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
    if (!match) return null;
    if (match[1] === '' && match[2] === '') return null;

    let start;
    let end;
    if (match[1] === '') {
        const suffixLength = Number(match[2]);
        if (!Number.isFinite(suffixLength) || suffixLength <= 0) return 'invalid';
        start = Math.max(0, size - suffixLength);
        end = size - 1;
    } else {
        start = Number(match[1]);
        end = match[2] === '' ? size - 1 : Number(match[2]);
    }

    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
        return 'invalid';
    }
    return { start, end: Math.min(end, size - 1) };
}

/**
 * 用缓存文件响应请求
 * @param {object} entry - lookupEntry 的结果
 * @param {Request} request
 */
function serveEntry(entry, request) {
    const bodySize = entry.size - entry.bodyOffset;
    const headers = {
        ...corsHeaders(),
        'content-type': entry.meta.contentType || guessContentType(entry.meta.url),
        'accept-ranges': 'bytes',
        'cache-control': 'no-store'
    };
    const range = parseRange(request.headers.get('range'), bodySize);

    if (range === 'invalid') {
        return new Response(null, {
            status: 416,
            headers: { ...corsHeaders(), 'content-range': `bytes */${bodySize}` }
        });
    }

    if (range) {
        const length = range.end - range.start + 1;
        const rangeHeaders = {
            ...headers,
            'content-length': String(length),
            'content-range': `bytes ${range.start}-${range.end}/${bodySize}`
        };
        if (request.method === 'HEAD') {
            return new Response(null, { status: 206, headers: rangeHeaders });
        }
        return new Response(
            readStream(entry.file, entry.bodyOffset + range.start, entry.bodyOffset + range.end),
            { status: 206, headers: rangeHeaders }
        );
    }

    const fullHeaders = { ...headers, 'content-length': String(bodySize) };
    if (request.method === 'HEAD' || bodySize === 0) {
        return new Response(null, { status: 200, headers: fullHeaders });
    }
    return new Response(
        readStream(entry.file, entry.bodyOffset, entry.size - 1),
        { status: 200, headers: fullHeaders }
    );
}

/* ======================== 回源 ======================== */

function buildUpstreamHeaders(request) {
    const headers = {};
    for (const [name, value] of request.headers) {
        const lower = name.toLowerCase();
        if (DROPPED_REQUEST_HEADERS.has(lower)) continue;
        if (lower.startsWith('sec-')) continue;
        headers[name] = value;
    }
    if (!headers['User-Agent'] && !headers['user-agent']) {
        headers['User-Agent'] = getRandomUA();
    }
    return headers;
}

/**
 * 缓存未命中：回源、按需落盘并返回
 */
async function fetchUpstream(targetUrl, request, key) {
    let upstream;
    try {
        upstream = await net.fetch(targetUrl, {
            method: 'GET',
            headers: buildUpstreamHeaders(request),
            redirect: 'follow',
            bypassCustomProtocolHandlers: true,
            signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
        });
    } catch (error) {
        log.warn('cache', `流媒体回源失败：${targetUrl}，${error.message}`);
        return textResponse(502, `upstream error: ${error.message}`);
    }

    const headers = upstreamHeaders(upstream);
    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
    const hasRange = request.headers.has('range') || upstream.status === 206;

    // 非 200 / Range 请求：不落盘，直接透传（206 的 Content-Range 已在 headers 中）
    if (upstream.status !== 200 || hasRange || !upstream.body) {
        return new Response(upstream.body, { status: upstream.status, headers });
    }

    if (!enabled || !isCacheableResource(targetUrl, contentType)) {
        return new Response(upstream.body, { status: upstream.status, headers });
    }

    let body;
    try {
        body = Buffer.from(await upstream.arrayBuffer());
    } catch (error) {
        log.warn('cache', `读取回源数据失败：${targetUrl}，${error.message}`);
        return textResponse(502, `upstream read error: ${error.message}`);
    }

    if (isLivePlaylist(body, contentType)) {
        return new Response(body, {
            status: 200,
            headers: { ...headers, 'content-length': String(body.length) }
        });
    }

    if (body.length > maxEntryBytes) {
        return new Response(body, {
            status: 200,
            headers: { ...headers, 'content-length': String(body.length) }
        });
    }

    await storeEntry(key, targetUrl, contentType, body);
    return new Response(body, {
        status: 200,
        headers: { ...headers, 'content-length': String(body.length) }
    });
}

/* ======================== 协议处理器 ======================== */

/**
 * @param {Request} request
 * @returns {Promise<Response>}
 */
async function handleProtocolRequest(request) {
    if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const targetUrl = unwrapUrl(request.url);
    if (!targetUrl) {
        return textResponse(400, 'invalid stream cache url');
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
        return textResponse(405, 'method not allowed');
    }

    const key = hashUrl(targetUrl);
    const cached = await lookupEntry(key);
    if (cached) {
        await touchEntry(cached);
        return serveEntry(cached, request);
    }

    return fetchUpstream(targetUrl, request, key);
}

/**
 * 查询一批 URL 中哪些已经存在于磁盘缓存中。
 * 仅用于播放页进度条展示「可立即回看」区间，不读取文件内容，开销很小。
 * @param {string[]} urls - 待查询的原始流媒体 URL
 * @returns {string[]} - 已缓存的 URL 列表
 */
function getCachedUrls(urls) {
    if (!enabled || !Array.isArray(urls) || urls.length === 0) return [];

    const result = [];
    const seen = new Set();
    for (const url of urls) {
        if (typeof url !== 'string' || !url || seen.has(url)) continue;
        seen.add(url);
        if (entries.has(hashUrl(url))) result.push(url);
    }
    return result;
}

/**
 * 当前缓存运行状态（供设置页显示）
 * @returns {{enabled: boolean, dir: string, maxBytes: number, usedBytes: number, entryCount: number,
 *            maxEntryBytes: number, playlistTtlMs: number}}
 */
function getStats() {
    return {
        enabled,
        dir: cacheDir,
        maxBytes,
        usedBytes: totalBytes,
        entryCount: entries.size,
        maxEntryBytes,
        playlistTtlMs
    };
}

/**
 * 运行时更新缓存设置：开关、总上限、播放列表有效期。
 * 上限调小后会立即按 LRU 淘汰到新上限之内。
 * @param {{enabled?: boolean, maxBytes?: number, playlistTtlMs?: number}} limits
 * @returns {Promise<object>} 最新状态
 */
function updateLimits(limits = {}) {
    if (typeof limits.enabled === 'boolean') {
        enabled = limits.enabled && !!cacheDir;
    }
    if (limits.maxBytes !== undefined) {
        maxBytes = Math.max(0, Number(limits.maxBytes) || 0);
    }
    if (limits.playlistTtlMs !== undefined) {
        playlistTtlMs = Math.max(0, Number(limits.playlistTtlMs) || 0);
    }
    return exclusive(() => enforceLimit(0)).then(() => getStats());
}

/**
 * 清空全部缓存文件（保留缓存目录）
 * @returns {Promise<object>} 最新状态
 */
function clearAll() {
    return exclusive(async () => {
        for (const key of [...entries.keys()]) {
            await removeEntry(key);
        }
        entries.clear();
        lastTouchAt.clear();
        totalBytes = 0;
        if (cacheDir) {
            await fsp.rm(cacheDir, { recursive: true, force: true }).catch(() => {});
            await fsp.mkdir(cacheDir, { recursive: true }).catch(() => {});
        }
        log.info('cache', '流媒体缓存已清空');
        return getStats();
    });
}

module.exports = {
    SCHEME,
    registerPrivilegedScheme,
    init,
    wrapUrl,
    unwrapUrl,
    formatBytes,
    getCachedUrls,
    getStats,
    updateLimits,
    clearAll
};
