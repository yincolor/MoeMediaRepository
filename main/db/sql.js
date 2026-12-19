/**
 * sql.js - 数据库操作模块（better-sqlite3 单连接）
 *
 * 数据表结构参考项目根目录 sql_cfg.json：
 *  - t_info：影视基础信息（vid 主键，含 media_type 类型字段）
 *  - t_poster：海报 URL（vid 关联）
 *  - t_playlist：播放链接（vid + site_name，url_list 为 base64 编码的格式化文本）
 *
 * 中文等文本字段入库前经过 URL-safe Base64 编码，出库统一解码。
 * 数据库连接在 main.js 中初始化（openDatabase），退出时关闭（closeDatabase）。
 */
const Database = require('better-sqlite3');
const log = require('../core/log.js');

/**
 * @type {Database|null} - 模块级数据库连接对象，保持单例连接
 */
let db = null;

/**
 * 业务表结构 DDL（幂等）：
 *  - t_update_state：单行状态表，保存上次成功更新日期时间（yyyy-MM-dd HH:mm:ss）。
 * 已有数据库通过 openDatabase 自动补建该表，无需重新生成初始 media.db.xz。
 */
const TABLE_DDL = [
    {
        name: 't_update_state',
        sql: `CREATE TABLE IF NOT EXISTS t_update_state (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            last_update_time TEXT NOT NULL
        )`
    }
];

/**
 * 表结构索引 DDL（幂等）：
 *  - ux_poster_vid_url：t_poster(vid, url) 唯一索引，同时支持按 vid 前缀查询与 INSERT OR IGNORE 去重；
 *  - ux_playlist_vid_site：t_playlist(vid, site_name) 唯一索引，同时支持按 vid 前缀查询与 UPSERT。
 * 缺少这两个索引时，更新流程对每条记录都会全表扫描 t_poster / t_playlist（约 50 万行），
 * 单条记录耗时可达数十至上百毫秒。
 */
const INDEX_DDL = [
    {
        table: 't_poster',
        name: 'ux_poster_vid_url',
        columns: ['vid', 'url'],
        unique: true,
        sql: 'CREATE UNIQUE INDEX IF NOT EXISTS ux_poster_vid_url ON t_poster(vid, url)'
    },
    {
        table: 't_playlist',
        name: 'ux_playlist_vid_site',
        columns: ['vid', 'site_name'],
        unique: true,
        sql: 'CREATE UNIQUE INDEX IF NOT EXISTS ux_playlist_vid_site ON t_playlist(vid, site_name)'
    },
    {
        table: 't_info',
        name: 'idx_t_info_time',
        columns: ['time'],
        unique: false,
        sql: 'CREATE INDEX IF NOT EXISTS idx_t_info_time ON t_info(time)'
    }
];

/**
 * 判断是否为合法的更新时间字符串
 * @param {string} value - 待校验字符串
 * @returns {boolean}
 */
function isValidUpdateTime(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value);
}

/**
 * 从旧版 t_info.MAX(time) 迁移更新时间：仅当状态表为空且 t_info 有有效日期时写入，
 * 避免老用户升级后状态丢失导致重复拉取历史更新。
 * @param {Database} database - 数据库连接对象
 * @returns {void}
 */
function migrateLegacyUpdateState(database) {
    const stateRow = database.prepare(
        'SELECT last_update_time FROM t_update_state WHERE id = 1'
    ).get();
    if (stateRow && String(stateRow.last_update_time || '').trim()) return;

    const hasInfoTable = database.prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 't_info'"
    ).get();
    if (!hasInfoTable) return;

    const row = database.prepare(`
        SELECT MAX(time) || strftime(' %H:%M:%S', 'now', 'localtime') AS lastUpdateTime
        FROM t_info
    `).get();
    const value = row && row.lastUpdateTime ? String(row.lastUpdateTime).trim() : '';
    if (!value || value.length < 11 || !/^\d{4}-\d{2}-\d{2}/.test(value)) return;

    database.prepare(`
        INSERT OR IGNORE INTO t_update_state (id, last_update_time) VALUES (1, ?)
    `).run(value);
    log.info('db', `已从 t_info.MAX(time) 迁移上次更新时间: ${value}`);
}

/**
 * 创建/补齐业务表（幂等），并执行旧状态迁移
 * @param {Database} database - 数据库连接对象
 * @returns {void}
 */
function ensureSchemaTables(database) {
    if (!database) throw new Error('数据库连接未初始化');

    const tables = new Set(
        database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name)
    );

    for (const item of TABLE_DDL) {
        if (tables.has(item.name)) continue;
        const start = Date.now();
        database.exec(item.sql);
        tables.add(item.name);
        log.info('db', `已创建表 ${item.name}，耗时 ${Date.now() - start} ms`);
    }

    migrateLegacyUpdateState(database);
}

/**
 * 创建/补齐索引（幂等），仅对已存在的表执行，可在 openDatabase 内部或测试建表后调用
 * @param {Database} database - 数据库连接对象
 * @returns {void}
 */
function ensureSchemaIndexes(database) {
    if (!database) throw new Error('数据库连接未初始化');

    const tables = new Set(
        database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name)
    );
    const indexes = new Set(
        database.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map(row => row.name)
    );

    for (const item of INDEX_DDL) {
        if (!tables.has(item.table) || indexes.has(item.name)) continue;
        const start = Date.now();
        const createIndex = () => database.exec(item.sql);

        try {
            createIndex();
        } catch (e) {
            if (!item.unique) {
                log.error('db', `创建索引 ${item.name} 失败: ${e.message}`);
                continue;
            }
            // 历史库可能已存在重复行（旧版本无唯一约束）：保留 id 最大的一条后重建
            log.warn('db', `创建唯一索引 ${item.name} 失败（${e.message}），将清理 ${item.table} 重复行后重建`);
            const groupBy = item.columns.join(', ');
            database.transaction(() => {
                database.exec(`
                    DELETE FROM ${item.table}
                    WHERE id NOT IN (SELECT MAX(id) FROM ${item.table} GROUP BY ${groupBy})
                `);
                createIndex();
            })();
        }

        log.info('db', `已创建索引 ${item.name}（${item.table}），耗时 ${Date.now() - start} ms`);
    }
}

/**
 * URL 安全的 Base64 解码函数
 * @param {string} str - 需要解码的 Base64 字符串
 * @returns {string} - 解码后的原始字符串，空值返回空字符串
 */
function base64Decode(str) {
    if (!str) return '';
    str = str.replace(/-/g, '+').replace(/_/g, '/');
    while (str.length % 4) str += '=';
    return Buffer.from(str, 'base64').toString('utf-8');
}

/**
 * 打开数据库连接（单例）
 * @param {string} dbFilePath - 数据库文件路径
 * @returns {Database} - 数据库连接对象
 * @throws {Error} - 打开数据库失败时抛出异常
 */
function openDatabase(dbFilePath) {
    if (db) {
        log.warn('db', '数据库连接已存在，跳过重复打开');
        return db;
    }
    try {
        db = new Database(dbFilePath);
        db.pragma('journal_mode = WAL');
        db.pragma('busy_timeout = 5000');
        ensureSchemaTables(db);
        ensureSchemaIndexes(db);
        log.info('db', `数据库连接已打开: ${dbFilePath}`);
        return db;
    } catch (e) {
        log.error('db', `打开数据库失败: ${e.message}`);
        throw e;
    }
}

/**
 * 关闭数据库连接
 */
function closeDatabase() {
    if (db) {
        db.close();
        db = null;
        log.info('db', '数据库连接已关闭');
    }
}

/**
 * 根据 vid 列表获取影视基础信息列表
 * @param {number[]} vids - 影视 ID 数组
 * @returns {Array<{
 *   vid: number, media_type: string, name: string, subname: string[],
 *   name_en: string, letter: string, tags: string[], actor: string,
 *   director: string, writer: string, pubdate: string, area: string,
 *   year: string, time: string, intro: string
 * }>} - 影视信息列表，空数组表示无匹配数据
 * @throws {Error} - 数据库连接未初始化时抛出异常
 */
function getInfosByVidList(vids) {
    if (!db) throw new Error('数据库连接未初始化');
    if (!vids || !Array.isArray(vids) || vids.length === 0) return [];

    const placeholders = vids.map(() => '?').join(',');
    const rows = db.prepare(`
        SELECT * FROM t_info WHERE vid IN (${placeholders})
    `).all(...vids);

    // SQLite 的 IN 查询不保证返回顺序，这里按调用方传入的 vid 顺序重排，
    // 保证目录分页、收藏、历史等界面顺序与查询顺序一致。
    const rowByVid = new Map(rows.map((row) => [String(row.vid), row]));
    const orderedRows = [];
    const seen = new Set();
    for (const vid of vids) {
        const key = String(vid);
        if (seen.has(key)) continue;
        seen.add(key);
        const row = rowByVid.get(key);
        if (row) orderedRows.push(row);
    }

    return orderedRows.map(row => ({
        vid: row.vid,
        media_type: row.media_type || '',
        name: base64Decode(row.name),
        subname: row.subname ? row.subname.split(',').map(s => base64Decode(s)).filter(s => s) : [],
        name_en: base64Decode(row.name_en),
        letter: row.letter || '',
        tags: row.tags ? row.tags.split(',').map(tag => tag.trim()).filter(Boolean) : [],
        actor: base64Decode(row.actor),
        director: base64Decode(row.director),
        writer: base64Decode(row.writer),
        pubdate: row.pubdate || '',
        area: row.area || '',
        year: row.year != null ? String(row.year) : '',
        time: row.time || '',
        intro: base64Decode(row.intro)
    }));
}

/**
 * 根据 vid 列表获取海报 URL 列表
 * @param {number[]} vids - 影视 ID 数组
 * @returns {Object<number, string[]>} - 以 vid 为键，海报 URL 数组为值的对象
 * @throws {Error} - 数据库连接未初始化时抛出异常
 */
function getPostersByVidList(vids) {
    if (!db) throw new Error('数据库连接未初始化');
    if (!vids || !Array.isArray(vids) || vids.length === 0) return {};

    const placeholders = vids.map(() => '?').join(',');
    const rows = db.prepare(`
        SELECT vid, url FROM t_poster WHERE vid IN (${placeholders})
    `).all(...vids);

    const result = {};
    for (const row of rows) {
        if (!result[row.vid]) result[row.vid] = [];
        result[row.vid].push(row.url);
    }
    return result;
}

/**
 * 删除指定 vid 下的一条失效海报 URL。
 * 仅删除 (vid, url) 精确匹配的记录，不影响该 vid 的其他候选海报。
 * @param {string|number} vid - 影视 ID
 * @param {string} url - 已确认失效的海报 URL
 * @returns {number} - 实际删除的行数（0 表示记录已不存在）
 * @throws {Error} - 数据库连接未初始化时抛出异常
 */
function deletePosterUrl(vid, url) {
    if (!db) throw new Error('数据库连接未初始化');
    if (vid === undefined || vid === null || !url) return 0;

    const result = db.prepare('DELETE FROM t_poster WHERE vid = ? AND url = ?').run(String(vid), String(url));
    return result.changes;
}

/**
 * 根据 vid 列表获取播放链接列表
 * @param {number[]} vids - 影视 ID 数组
 * @returns {Object<number, Object<string, string>>} -
 *   以 vid 为键，site_name 为二级键，解码后的播放链接文本为值
 * @throws {Error} - 数据库连接未初始化时抛出异常
 */
function getPlaylistsByVidList(vids) {
    if (!db) throw new Error('数据库连接未初始化');
    if (!vids || !Array.isArray(vids) || vids.length === 0) return {};

    const placeholders = vids.map(() => '?').join(',');
    const rows = db.prepare(`
        SELECT vid, site_name, url_list FROM t_playlist WHERE vid IN (${placeholders})
    `).all(...vids);

    const result = {};
    for (const row of rows) {
        if (!result[row.vid]) result[row.vid] = {};
        result[row.vid][row.site_name] = base64Decode(row.url_list);
    }
    return result;
}

/**
 * 查询数据库中所有影视类型（media_type 去重，按数量降序）
 * @returns {string[]} - 类型名称数组
 * @throws {Error} - 数据库连接未初始化时抛出异常
 */
function getGroupNames() {
    if (!db) throw new Error('数据库连接未初始化');

    const rows = db.prepare(`
        SELECT media_type, COUNT(*) AS cnt FROM t_info
        WHERE media_type IS NOT NULL AND media_type != ''
        GROUP BY media_type ORDER BY cnt DESC
    `).all();

    return rows.map(row => row.media_type);
}

/**
 * 根据筛选条件筛选影视 ID 列表（分页）
 * @param {{
 *   group: string, year: string, tags: string[],
 *   area: string, letter: string, season: string
 * }} filter - 筛选条件对象，所有字段均可选；group 为影视类型（media_type），'all' 表示不筛选
 * @param {number} page - 页码（从 1 开始）
 * @param {number} pageSize - 每页数量，默认 30
 * @returns {number[]} - 符合筛选条件的 vid 数组，空数组表示无匹配数据
 * @throws {Error} - 数据库连接未初始化或筛选条件非法时抛出异常
 */
function getVidsByFilter(filter, page = 1, pageSize = 30) {
    if (!db) throw new Error('数据库连接未初始化');
    if (!filter || typeof filter !== 'object') throw new Error('筛选条件对象不能为空');

    const whereParts = [];
    const params = [];

    // 类型筛选：media_type
    if (filter.group && filter.group !== 'all') {
        whereParts.push('media_type = ?');
        params.push(filter.group);
    }

    // 年份筛选
    if (filter.year && filter.year !== 'all') {
        if (filter.year === '2000及以前') { 
            whereParts.push('CAST(year AS INTEGER) < ?');
            params.push(2001);
        } else {
            whereParts.push('year = ?');
            params.push(filter.year);
        }
    }

    // 标签筛选
    // 1) 排除关键词（「其他」）：tags NOT LIKE 每一个关键词（AND）
    if (filter.tagsExcludeKeywords && filter.tagsExcludeKeywords.length > 0) {
        const excludeConditions = filter.tagsExcludeKeywords.map(() => 'tags NOT LIKE ?');
        whereParts.push('(' + excludeConditions.join(' AND ') + ')');
        filter.tagsExcludeKeywords.forEach(tag => {
            params.push(`%${tag}%`);
        });
    } else if (filter.tags && filter.tags.length > 0 && !filter.tags.includes('all')) {
        // 2) 关键词列表中的每一项对 tags 字段模糊匹配（组内 OR）
        const tagConditions = filter.tags.map(() => 'tags LIKE ?');
        whereParts.push('(' + tagConditions.join(' OR ') + ')');
        filter.tags.forEach(tag => {
            params.push(`%${tag}%`);
        });
    }

    // 地区筛选
    if (filter.area && filter.area !== 'all') {
        const areaConditions = [];
        const areaParams = [];

        // 1) 排除关键词（「其他」）：area NOT LIKE 每一个关键词（AND）
        if (filter.areaExcludeKeywords && filter.areaExcludeKeywords.length > 0) {
            filter.areaExcludeKeywords.forEach(keyword => {
                areaConditions.push('area NOT LIKE ?');
                areaParams.push('%' + keyword + '%');
            });
            whereParts.push('(' + areaConditions.join(' AND ') + ')');
            params.push(...areaParams);
        } else if (filter.areaKeywords && filter.areaKeywords.length > 0) {
            // 2) 关键词列表（data-keyword 解析而来），逐项模糊匹配 area 字段（OR）
            filter.areaKeywords.forEach(keyword => {
                areaConditions.push('area LIKE ?');
                areaParams.push('%' + keyword + '%');
            });
            whereParts.push('(' + areaConditions.join(' OR ') + ')');
            params.push(...areaParams);
        } 
    }

    // 首字母筛选
    if (filter.letter && filter.letter !== 'all') {
        whereParts.push('letter = ?');
        params.push(filter.letter);
    }

    // 季度筛选：优先用 pubdate，为空时用 time
    // if (filter.season && filter.season !== 'all') {
    //     const seasonMonths = {
    //         '1月': ['01', '02', '03'],
    //         '4月': ['04', '05', '06'],
    //         '7月': ['07', '08', '09'],
    //         '10月': ['10', '11', '12']
    //     };
    //     const months = seasonMonths[filter.season];
    //     if (months) {
    //         const placeholders = months.map(() => '?').join(',');
    //         whereParts.push(`(CASE WHEN pubdate IS NOT NULL AND pubdate != '' THEN substr(pubdate, 6, 2) WHEN time IS NOT NULL AND time != '' THEN substr(time, 6, 2) ELSE '01' END) IN (${placeholders})`);
    //         params.push(...months);
    //     }
    // }

    const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

    const rows = db.prepare(`
        SELECT vid FROM t_info ${whereClause}
        ORDER BY time DESC
        LIMIT ? OFFSET ?
    `).all(...params, pageSize, (page - 1) * pageSize);

    return rows.map(row => row.vid);
}

/**
 * 获取最近更新的影视列表
 * 筛选条件：pubdate（发布日期）在最近四分之一年 OR time（更新时间）在最近 7 天
 * @returns {Array<{vid: number, pubdate: string, time: string}>} - 去重后的影视信息数组
 * @throws {Error} - 数据库连接未初始化时抛出异常
 */
function getRecentVids() {
    if (!db) throw new Error('数据库连接未初始化');

    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

    // 最近四分之一年
    const quarterStart = new Date(now);
    quarterStart.setMonth(now.getMonth() - 3);
    const quarterStartStr = fmt(quarterStart);
    const nowStr = fmt(now);

    // 最近 7 天
    const weekStart = new Date(now);
    weekStart.setDate(now.getDate() - 7);
    const weekStartStr = fmt(weekStart);

    const rows = db.prepare(`
        SELECT vid, pubdate, time FROM t_info
        WHERE (pubdate IS NOT NULL AND pubdate != '' AND pubdate >= ? AND pubdate <= ?)
           OR (time IS NOT NULL AND time != '' AND time >= ? AND time <= ?)
        ORDER BY vid
    `).all(quarterStartStr, nowStr, weekStartStr, nowStr);

    // 按 vid 去重
    const seen = new Set();
    const result = [];
    for (const row of rows) {
        if (!seen.has(row.vid)) {
            seen.add(row.vid);
            result.push({
                vid: row.vid,
                pubdate: row.pubdate || '',
                time: row.time || ''
            });
        }
    }

    return result;
}

/**
 * 获取最近更新的影视候选列表（按 t_info.time 降序）
 * 用于随机推荐：返回 vid 与标签，由调用方按标签比例筛选。
 * @param {number} [limit] - 最多返回条数，默认 500
 * @returns {Array<{vid: string|number, tags: string[]}>}
 * @throws {Error} - 数据库连接未初始化时抛出异常
 */
function getRecommendCandidates(limit = 500) {
    if (!db) throw new Error('数据库连接未初始化');

    const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 5000) : 500;
    const rows = db.prepare(`
        SELECT vid, tags, media_type FROM t_info
        ORDER BY time DESC
        LIMIT ?
    `).all(safeLimit);

    return rows.map(row => ({
        vid: row.vid,
        tags: row.tags ? row.tags.split(',').map(tag => tag.trim()).filter(Boolean) : [],
        media_type: row.media_type || ''
    }));
}

/**
 * 从状态表 t_update_state 获取上次成功更新时间。
 * 不再从 t_info.MAX(time) 推算；旧库数据已在 ensureSchemaTables 中一次性迁移。
 * @returns {string|null} - yyyy-MM-dd HH:mm:ss 或 null
 * @throws {Error} - 数据库连接未初始化时抛出异常
 */
function getLastUpdateTime() {
    if (!db) throw new Error('数据库连接未初始化');

    const row = db.prepare(
        'SELECT last_update_time FROM t_update_state WHERE id = 1'
    ).get();

    const value = row && row.last_update_time ? String(row.last_update_time).trim() : '';
    if (!value || !isValidUpdateTime(value)) return null;
    return value;
}

/**
 * 记录上次成功更新时间（单行 UPSERT）
 * @param {string} time - yyyy-MM-dd HH:mm:ss
 * @returns {string} - 写入后的时间字符串
 * @throws {Error} - 数据库连接未初始化或时间格式非法时抛出异常
 */
function setLastUpdateTime(time) {
    if (!db) throw new Error('数据库连接未初始化');

    const value = String(time || '').trim();
    if (!isValidUpdateTime(value)) {
        throw new Error(`更新时间格式非法: ${value}，期望 yyyy-MM-dd HH:mm:ss`);
    }

    db.prepare(`
        INSERT INTO t_update_state (id, last_update_time) VALUES (1, ?)
        ON CONFLICT(id) DO UPDATE SET last_update_time = excluded.last_update_time
    `).run(value);
    return value;
}

module.exports = {
    openDatabase,
    closeDatabase,
    ensureSchemaTables,
    ensureSchemaIndexes,
    base64Decode,
    getInfosByVidList,
    getPostersByVidList,
    deletePosterUrl,
    getPlaylistsByVidList,
    getVidsByFilter,
    getGroupNames,
    getRecentVids,
    getRecommendCandidates,
    getLastUpdateTime,
    setLastUpdateTime
};
