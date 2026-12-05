/**
 * recommend.js — recommend.html 页面控制器（随机推荐）
 *
 * 推荐规则：
 *   1. 从观看历史中取出 vid，查询 t_info.tags 并统计出现次数；
 *   2. 取 Top3 标签，按出现次数比例分配 10 个名额；
 *   3. 从最近更新的候选中按标签随机挑选，排除已看过的 vid；
 *   4. 名额不足时扩大候选池，再随机补齐；
 *   5. 控制同类型数量并保留至少 1 个探索位，避免推荐过于单一；
 *   6. 没有历史 / 标签为空 / 标签无匹配时回退为随机推荐。
 *
 * 页面状态：
 *   - 推荐批次与焦点保存在 Store 中，从详情页返回时恢复同一批卡片；
 *   - 「换一批」重新生成；「不感兴趣」移除当前卡片并补一个。
 */
(function () {
    'use strict';

    const focus = new window.FocusController({
        onChange(element) {
            if (element && element.tagName === 'POSTER-CARD') {
                lastFocusedVid = element.getAttribute('data-vid');
            }
        }
    });

    const RECOMMEND_COUNT = 10;
    const TOP_TAG_COUNT = 3;
    const CANDIDATE_LIMIT = 500;
    const EXPANDED_CANDIDATE_LIMIT = 2000;
    const HISTORY_STAT_LIMIT = 300;
    const MAX_PER_MEDIA_TYPE = 6;

    let currentState = null;
    let lastFocusedVid = null;
    let busy = false;

    /* ======================== DOM 查询 ======================== */

    function pageBody() {
        return document.querySelector('.page-body');
    }

    function toolbar() {
        return document.querySelector('.page-toolbar');
    }

    function toolbarItems() {
        const bar = toolbar();
        return bar ? Array.from(bar.querySelectorAll('text-btn')) : [];
    }

    function reasonEl() {
        return document.querySelector('.recommend-reason');
    }

    function recommendCards() {
        return window.Posters.cards(pageBody());
    }

    /* ======================== 推荐算法 ======================== */

    /** Fisher-Yates 洗牌，返回新数组 */
    function shuffle(list) {
        const result = list.slice();
        for (let i = result.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [result[i], result[j]] = [result[j], result[i]];
        }
        return result;
    }

    /** 统一候选结构：{ vid, tags, mediaType } */
    function normalizeCandidates(list) {
        return (list || [])
            .filter((item) => item && item.vid !== undefined && item.vid !== null)
            .map((item) => ({
                vid: item.vid,
                tags: Array.isArray(item.tags)
                    ? item.tags.map((tag) => String(tag).trim()).filter(Boolean)
                    : (typeof item.tags === 'string'
                        ? item.tags.split(',').map((tag) => tag.trim()).filter(Boolean)
                        : []),
                mediaType: item.media_type || item.mediaType || ''
            }));
    }

    async function fetchCandidates(limit) {
        return normalizeCandidates(await window.moebox.getRecommendCandidates(limit));
    }

    /** 统计历史影视的标签出现次数，返回 Top3（次数降序） */
    function countTopTags(historyInfos) {
        const counts = new Map();
        (historyInfos || []).forEach((info) => {
            (Array.isArray(info.tags) ? info.tags : []).forEach((tag) => {
                if (!tag) return;
                counts.set(tag, (counts.get(tag) || 0) + 1);
            });
        });

        return Array.from(counts.entries())
            .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'zh'))
            .slice(0, TOP_TAG_COUNT);
    }

    /**
     * 按标签次数比例分配名额（最大余数法，确保合计为 RECOMMEND_COUNT）
     * @param {Array<[string, number]>} topTags
     * @returns {Array<{tag: string, quota: number}>}
     */
    function allocateQuotas(topTags) {
        const sum = topTags.reduce((total, [, count]) => total + count, 0);
        if (sum <= 0) return [];

        const quotas = topTags.map(([tag, count]) => {
            const exact = (RECOMMEND_COUNT * count) / sum;
            return {
                tag,
                quota: Math.floor(exact),
                remainder: exact - Math.floor(exact)
            };
        });

        let assigned = quotas.reduce((total, item) => total + item.quota, 0);
        const byRemainder = quotas.slice().sort((a, b) => b.remainder - a.remainder);
        let cursor = 0;
        while (assigned < RECOMMEND_COUNT && byRemainder.length > 0) {
            byRemainder[cursor % byRemainder.length].quota++;
            assigned++;
            cursor++;
        }

        return quotas.filter((item) => item.quota > 0);
    }

    /**
     * 按标签名额轮流挑选候选（同一 vid 只出现一次，跳过已看过 / 已选中的）
     * @param {Array<{vid: any, tags: string[]}>} candidates
     * @param {Array<[string, number]>} topTags
     * @param {Set<string>} excludeVids
     * @returns {Array<{vid: any, tags: string[]}>}
     */
    function pickByTags(candidates, topTags, excludeVids) {
        const quotas = allocateQuotas(topTags);
        const queues = new Map();
        quotas.forEach(({ tag }) => {
            const matches = candidates.filter(
                (item) => !excludeVids.has(String(item.vid)) && item.tags.includes(tag)
            );
            queues.set(tag, shuffle(matches));
        });

        const picked = [];
        const pickedVids = new Set();
        const remainingQuota = new Map(quotas.map(({ tag, quota }) => [tag, quota]));

        let progressed = true;
        while (picked.length < RECOMMEND_COUNT && progressed) {
            progressed = false;

            for (const { tag } of quotas) {
                if ((remainingQuota.get(tag) || 0) <= 0) continue;

                const queue = queues.get(tag);
                let candidate = null;
                while (queue.length > 0) {
                    const next = queue.shift();
                    if (!pickedVids.has(String(next.vid))) {
                        candidate = next;
                        break;
                    }
                }
                if (!candidate) continue;

                picked.push(candidate);
                pickedVids.add(String(candidate.vid));
                remainingQuota.set(tag, remainingQuota.get(tag) - 1);
                progressed = true;
            }
        }

        return picked;
    }

    /** 从候选中随机补齐到目标数量 */
    function fillRandom(picked, candidates, excludeVids) {
        if (picked.length >= RECOMMEND_COUNT) return picked;

        const pickedVids = new Set(picked.map((item) => String(item.vid)));
        const rest = shuffle(candidates.filter(
            (item) => !excludeVids.has(String(item.vid)) && !pickedVids.has(String(item.vid))
        ));
        return picked.concat(rest.slice(0, RECOMMEND_COUNT - picked.length));
    }

    /**
     * 多样性处理：
     *  - 同一 media_type 最多 6 个（候选里存在多种类型时）；
     *  - 若全部推荐都命中了 Top 标签，替换 1 个为完全不带 Top 标签的随机候选。
     */
    function applyDiversity(picked, candidates, excludeVids, topTags) {
        if (picked.length === 0) return picked;

        const topTagNames = topTags.map(([tag]) => tag);
        const usedVids = new Set(picked.map((item) => String(item.vid)));
        const available = candidates.filter(
            (item) => !excludeVids.has(String(item.vid)) && !usedVids.has(String(item.vid))
        );

        const typeOf = (item) => item.mediaType || '未知';
        const typeCounts = new Map();
        picked.forEach((item) => {
            const type = typeOf(item);
            typeCounts.set(type, (typeCounts.get(type) || 0) + 1);
        });

        const candidateTypes = new Set(candidates.map(typeOf));
        const typeLimit = candidateTypes.size > 1 ? MAX_PER_MEDIA_TYPE : RECOMMEND_COUNT;

        const takeAvailable = (predicate) => {
            const index = available.findIndex(predicate);
            if (index < 0) return null;
            return available.splice(index, 1)[0];
        };

        // 1) 控制同类型数量
        for (let i = 0; i < picked.length; i++) {
            const oldType = typeOf(picked[i]);
            if ((typeCounts.get(oldType) || 0) <= typeLimit) continue;

            const replacement = takeAvailable((item) => (typeCounts.get(typeOf(item)) || 0) < typeLimit);
            if (!replacement) continue;

            typeCounts.set(oldType, (typeCounts.get(oldType) || 1) - 1);
            const newType = typeOf(replacement);
            typeCounts.set(newType, (typeCounts.get(newType) || 0) + 1);
            picked[i] = replacement;
        }

        // 2) 保留一个探索位：至少有一个推荐不带 Top3 标签
        const hasExploration = picked.some(
            (item) => !item.tags.some((tag) => topTagNames.includes(tag))
        );
        if (topTagNames.length > 0 && !hasExploration) {
            const replacement = takeAvailable(
                (item) => !item.tags.some((tag) => topTagNames.includes(tag))
            );
            if (replacement) {
                let targetIndex = -1;
                for (let i = picked.length - 1; i >= 0; i--) {
                    if (!picked[i].tags.some((tag) => topTagNames.includes(tag))) continue;
                    if (targetIndex < 0) targetIndex = i;
                    if ((typeCounts.get(typeOf(picked[i])) || 0) > 1) {
                        targetIndex = i;
                        break;
                    }
                }
                if (targetIndex >= 0) {
                    const oldType = typeOf(picked[targetIndex]);
                    typeCounts.set(oldType, (typeCounts.get(oldType) || 1) - 1);
                    const newType = typeOf(replacement);
                    typeCounts.set(newType, (typeCounts.get(newType) || 0) + 1);
                    picked[targetIndex] = replacement;
                }
            }
        }

        return picked;
    }

    /** 无个性化结果时从候选中随机取，且排除历史 */
    function randomPicks(candidates, excludeVids) {
        return shuffle(candidates.filter((item) => !excludeVids.has(String(item.vid))))
            .slice(0, RECOMMEND_COUNT);
    }

    /**
     * 生成一批推荐。
     * @returns {Promise<{vids: Array<string|number>, reasons: string[],
     *                    fallback: boolean, fallbackReason: string, focusVid: string}>}
     */
    async function buildRecommendations() {
        let candidates = await fetchCandidates(CANDIDATE_LIMIT);
        if (candidates.length === 0) {
            return { vids: [], reasons: [], fallback: true, fallbackReason: 'no_candidates', focusVid: '' };
        }

        const historyList = window.Store.getHistoryObjectsList();
        const historyVids = historyList.map((item) => item.vid);
        const excludeVids = new Set(historyVids.map(String));

        if (historyVids.length === 0) {
            return {
                vids: randomPicks(candidates, excludeVids).map((item) => item.vid),
                reasons: [],
                fallback: true,
                fallbackReason: 'no_history',
                focusVid: ''
            };
        }

        let historyInfos = [];
        try {
            historyInfos = await window.moebox.getInfoListByVidList(
                historyVids.slice(0, HISTORY_STAT_LIMIT)
            );
        } catch (error) {
            console.warn('[recommend.js] 查询历史影视标签失败，使用随机回退:', error);
        }

        const topTags = countTopTags(historyInfos);
        if (topTags.length === 0) {
            return {
                vids: randomPicks(candidates, excludeVids).map((item) => item.vid),
                reasons: [],
                fallback: true,
                fallbackReason: 'no_tags',
                focusVid: ''
            };
        }

        let picked = pickByTags(candidates, topTags, excludeVids);

        // 500 条候选中匹配不足时，扩大候选池重试，避免只能随机补齐
        if (picked.length < RECOMMEND_COUNT) {
            const expanded = await fetchCandidates(EXPANDED_CANDIDATE_LIMIT);
            if (expanded.length > candidates.length) {
                candidates = expanded;
                picked = pickByTags(candidates, topTags, excludeVids);
            }
        }

        picked = fillRandom(picked, candidates, excludeVids);
        picked = applyDiversity(picked, candidates, excludeVids, topTags);

        if (picked.length === 0) {
            return {
                vids: randomPicks(candidates, excludeVids).map((item) => item.vid),
                reasons: topTags.map(([tag]) => tag),
                fallback: true,
                fallbackReason: 'no_match',
                focusVid: ''
            };
        }

        return {
            vids: picked.map((item) => item.vid),
            reasons: topTags.map(([tag]) => tag),
            fallback: false,
            fallbackReason: '',
            focusVid: ''
        };
    }

    /* ======================== 渲染 ======================== */

    function updateReason(state) {
        const el = reasonEl();
        if (!el) return;

        el.textContent = '';
        if (!state) {
            el.textContent = '正在生成推荐…';
            return;
        }

        if (state.fallbackReason === 'no_history') {
            el.textContent = '暂无观看历史，为你随机推荐最近更新';
            return;
        }
        if (state.fallbackReason === 'no_tags') {
            el.textContent = '观看历史暂时没有标签，为你随机推荐最近更新';
            return;
        }
        if (state.fallbackReason === 'no_candidates') {
            el.textContent = '暂无可推荐内容';
            return;
        }
        if (state.reasons.length === 0) {
            el.textContent = '为你随机推荐最近更新';
            return;
        }

        const prefix = document.createElement('span');
        prefix.textContent = '基于你常看：';
        const tags = document.createElement('strong');
        tags.textContent = state.reasons.join(' / ');
        el.append(prefix, tags);
        if (state.fallbackReason === 'no_match') {
            const suffix = document.createElement('span');
            suffix.textContent = ' · 暂无完全匹配，已随机补充';
            el.appendChild(suffix);
        }
    }

    async function renderState(state, options = {}) {
        currentState = state;
        updateReason(state);

        const body = pageBody();
        if (!body) return 0;

        if (!state || !Array.isArray(state.vids) || state.vids.length === 0) {
            window.Posters.render(body, []);
            return 0;
        }

        let infoList = [];
        try {
            infoList = await window.moebox.getInfoListByVidList(state.vids);
        } catch (error) {
            console.error('[recommend.js] 加载推荐影视信息失败:', error);
            window.Posters.render(body, []);
            return 0;
        }

        const infoMap = new Map();
        (infoList || []).forEach((info) => {
            infoMap.set(String(info.vid), info);
        });

        // 保持推荐顺序；DB 中已不存在的 vid 从状态中移除
        const infos = state.vids
            .map((vid) => infoMap.get(String(vid)))
            .filter(Boolean);
        if (infos.length !== state.vids.length) {
            state.vids = infos.map((info) => info.vid);
            window.Store.setRecommendState(state);
        }
        if (infos.length === 0) {
            window.Posters.render(body, []);
            return 0;
        }

        window.Posters.render(body, infos);
        window.Posters.fillPosterUrlsLater(infos.map((info) => info.vid));

        const cards = recommendCards();
        if (options.focusVid) {
            const index = cards.findIndex(
                (card) => String(card.getAttribute('data-vid')) === String(options.focusVid)
            );
            if (index >= 0) {
                focus.moveToItem(cards, index);
                return infos.length;
            }
        }
        if (cards.length > 0) focus.focusFirst(cards);
        return infos.length;
    }

    async function generateAndRender() {
        if (busy) return;
        busy = true;
        updateReason(null);

        try {
            const state = await buildRecommendations();
            window.Store.setRecommendState(state);
            window.Store.setRecommendRestorePending(false);
            await renderState(state, {});
        } catch (error) {
            console.error('[recommend.js] 生成推荐失败:', error);
            const body = pageBody();
            if (body) window.Posters.render(body, []);
            const el = reasonEl();
            if (el) el.textContent = '推荐生成失败，请按「换一批」重试';
        } finally {
            busy = false;
        }
    }

    /* ======================== 不感兴趣 ======================== */

    function currentTargetVid() {
        if (focus.current && focus.current.tagName === 'POSTER-CARD') {
            return focus.current.getAttribute('data-vid');
        }
        return lastFocusedVid;
    }

    async function removeCurrentRecommendation() {
        if (busy || !currentState) return;

        const targetVid = currentTargetVid();
        if (!targetVid) return;

        const index = currentState.vids.findIndex(
            (vid) => String(vid) === String(targetVid)
        );
        if (index < 0) return;

        busy = true;
        let shouldRegenerate = false;
        let shouldRerender = false;

        try {
            const oldCard = window.Posters.findCard(targetVid);
            const historyVids = window.Store.getHistoryObjectsList().map((item) => item.vid);
            const excludeVids = new Set([
                ...historyVids.map(String),
                ...currentState.vids.map(String)
            ]);

            let replacement = null;
            try {
                const candidates = await fetchCandidates(CANDIDATE_LIMIT);
                replacement = shuffle(
                    candidates.filter((item) => !excludeVids.has(String(item.vid)))
                )[0] || null;
            } catch (error) {
                console.warn('[recommend.js] 补推荐失败，将直接移除当前卡片:', error);
            }

            if (replacement) {
                const infoList = await window.moebox.getInfoListByVidList([replacement.vid]);
                const info = infoList && infoList[0];
                if (info) {
                    currentState.vids[index] = replacement.vid;
                    currentState.focusVid = replacement.vid;
                    window.Store.setRecommendState(currentState);
                    lastFocusedVid = String(replacement.vid);

                    if (oldCard) {
                        const newCard = window.Posters.createCard(info);
                        oldCard.replaceWith(newCard);
                        window.Posters.fillPosterUrlsLater([replacement.vid]);
                        focus.set(newCard);
                    } else {
                        shouldRerender = true;
                    }
                } else {
                    replacement = null;
                }
            }

            if (!replacement) {
                currentState.vids.splice(index, 1);
                currentState.focusVid = '';
                window.Store.setRecommendState(currentState);

                if (oldCard) {
                    const cards = recommendCards().filter((card) => card !== oldCard);
                    const nextCard = cards[index] || cards[index - 1] || cards[cards.length - 1] || null;
                    oldCard.remove();
                    if (nextCard) {
                        focus.set(nextCard);
                        lastFocusedVid = nextCard.getAttribute('data-vid');
                    }
                }

                window.Posters.updateEmptyState(pageBody());
                shouldRegenerate = currentState.vids.length === 0;
                if (shouldRegenerate) {
                    lastFocusedVid = null;
                    shouldRerender = false;
                }
            }
        } finally {
            busy = false;
        }

        if (shouldRerender) {
            await renderState(currentState, { focusVid: currentState.focusVid });
        }
        if (shouldRegenerate) {
            await generateAndRender();
        }
    }

    /* ======================== 方向移动 ======================== */

    function handleUp() {
        if (focus.isIn(pageBody())) {
            if (!focus.moveGrid(pageBody(), recommendCards(), 0, -1)) {
                focus.moveToGroup(toolbarItems(), 0);
            }
        }
    }

    function handleDown() {
        if (focus.isIn(toolbar())) {
            const cards = recommendCards();
            if (cards.length > 0) focus.moveToItem(cards, 0);
            return;
        }
        focus.moveGrid(pageBody(), recommendCards(), 0, 1);
    }

    function handleLeft() {
        if (focus.isIn(toolbar())) {
            focus.moveList(toolbarItems(), -1);
            return;
        }
        focus.moveGrid(pageBody(), recommendCards(), -1, 0);
    }

    function handleRight() {
        if (focus.isIn(toolbar())) {
            focus.moveList(toolbarItems(), 1);
            return;
        }
        focus.moveGrid(pageBody(), recommendCards(), 1, 0);
    }

    /* ======================== 确认 / 返回 ======================== */

    function handleConfirm() {
        const element = focus.current;
        if (!element) return;

        if (focus.isIn(toolbar())) {
            const action = element.getAttribute('data-action');
            if (action === 'refresh') {
                generateAndRender();
            } else if (action === 'remove') {
                removeCurrentRecommendation();
            }
            return;
        }

        if (element.tagName !== 'POSTER-CARD') return;

        const vid = element.getAttribute('data-vid');
        if (!vid) return;

        if (currentState) {
            currentState.focusVid = vid;
            window.Store.setRecommendState(currentState);
        }
        window.Store.setRecommendRestorePending(true);
        window.Store.setCurrentVid(vid);
        window.utils.gotoPage('recommend.html', 'detail.html');
    }

    function handleBack() {
        window.Store.setRecommendRestorePending(false);
        window.utils.backPage();
    }

    /* ======================== 启动 ======================== */

    async function initCards() {
        const pending = window.Store.consumeRecommendRestorePending();
        const saved = pending ? window.Store.getRecommendState() : null;

        if (saved && saved.vids.length > 0) {
            const count = await renderState(saved, { focusVid: saved.focusVid || lastFocusedVid });
            if (count > 0) return;
        }

        await generateAndRender();
    }

    window.Page.start({
        focus,
        posterUpdates: true,
        handlers: {
            up: handleUp,
            down: handleDown,
            left: handleLeft,
            right: handleRight,
            confirm: handleConfirm,
            back: handleBack
        },
        init: initCards
    });
})();
