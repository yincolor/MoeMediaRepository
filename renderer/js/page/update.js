/**
 * update.js — update.html 页面控制器（一周更新）
 *
 * 数据分组逻辑：
 *   1. 有 pubdate 的影视：按 pubdate 的「星期几」放到对应容器
 *   2. 剩余没有 pubdate 的影视：按 time 的「星期几」放到对应容器
 *
 * 焦点规则：
 *   - 左右：在同一 card-container 的 grid 内移动
 *   - 上下：容器内按行移动，行首 / 行尾跨到相邻 card-container
 *   - gp:confirm：点击卡片 → 跳转详情页
 *   - gp:back：返回上一页
 */
(function () {
    'use strict';

    const focus = new window.FocusController();
    const DAY_NAMES = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

    /* ======================== DOM 查询 ======================== */

    function pageBody() {
        return document.querySelector('.page-body');
    }

    function containers() {
        return Array.from(document.querySelectorAll('.card-container'));
    }

    function cardsIn(container) {
        return window.Posters.cards(container);
    }

    function containerOf(card) {
        return card ? card.closest('.card-container') : null;
    }

    function columnsOf(element) {
        return window.utils.getCardContainerChildNumInRow(element);
    }

    /* ======================== 日期工具 ======================== */

    function parseDayOfWeek(dateStr) {
        if (!dateStr) return -1;
        const parts = dateStr.split('-');
        if (parts.length !== 3) return -1;
        const date = new Date(
            parseInt(parts[0], 10),
            parseInt(parts[1], 10) - 1,
            parseInt(parts[2], 10)
        );
        return isNaN(date.getTime()) ? -1 : date.getDay();
    }

    function dayOfWeekName(day) {
        return DAY_NAMES[day] || '';
    }

    /** 生成最近 7 天的分组标题与卡片容器（今天 / 昨天 / 前天 / 具体日期） */
    function buildDaySections() {
        const body = pageBody();
        body.innerHTML = '';

        const sections = [];
        const now = new Date();

        for (let i = 0; i < 7; i++) {
            const date = new Date(now);
            date.setDate(now.getDate() - i);

            let label;
            if (i === 0) {
                label = `今天(${dayOfWeekName(date.getDay())})`;
            } else if (i === 1) {
                label = `昨天(${dayOfWeekName(date.getDay())})`;
            } else if (i === 2) {
                label = `前天(${dayOfWeekName(date.getDay())})`;
            } else {
                label = `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日(${dayOfWeekName(date.getDay())})`;
            }

            const line = document.createElement('div');
            line.className = 'line';
            const leftRule = document.createElement('hr');
            const labelEl = document.createElement('span');
            labelEl.textContent = label;
            const rightRule = document.createElement('hr');
            line.append(leftRule, labelEl, rightRule);
            body.appendChild(line);

            const container = document.createElement('div');
            container.className = 'card-container card-grid';
            body.appendChild(container);

            sections.push({ container, dayOfWeek: date.getDay() });
        }
        return sections;
    }

    /* ======================== 方向移动 ======================== */

    /** 从 fromIndex 起按 step 方向找到最近一个有卡片的容器（跳过空日期分组） */
    function nearestContainerWithCards(list, fromIndex, step) {
        for (let i = fromIndex; i >= 0 && i < list.length; i += step) {
            if (cardsIn(list[i]).length > 0) {
                return list[i];
            }
        }
        return null;
    }

    function handleUp() {
        const container = containerOf(focus.current);
        if (!container) return;

        const cards = cardsIn(container);
        if (focus.moveGrid(container, cards, 0, -1)) return;

        // 已在容器第一行 → 跳到上方最近一个有卡片的容器
        const list = containers();
        const target = nearestContainerWithCards(list, list.indexOf(container) - 1, -1);
        if (!target) return;

        const targetCards = cardsIn(target);
        const colInRow = cards.indexOf(focus.current) % columnsOf(container);
        const targetColumns = columnsOf(target);
        const lastRowStart = Math.floor((targetCards.length - 1) / targetColumns) * targetColumns;
        const targetIndex = Math.min(
            lastRowStart + Math.min(colInRow, targetColumns - 1),
            targetCards.length - 1
        );
        focus.moveToItem(targetCards, targetIndex);
    }

    function handleDown() {
        const container = containerOf(focus.current);
        if (!container) return;

        const cards = cardsIn(container);
        if (focus.moveGrid(container, cards, 0, 1)) return;

        // 已在容器最后一行 → 跳到下方最近一个有卡片的容器
        const list = containers();
        const target = nearestContainerWithCards(list, list.indexOf(container) + 1, 1);
        if (!target) return;

        const targetCards = cardsIn(target);
        const colInRow = cards.indexOf(focus.current) % columnsOf(container);
        const targetIndex = Math.min(
            Math.min(colInRow, columnsOf(target) - 1),
            targetCards.length - 1
        );
        focus.moveToItem(targetCards, targetIndex);
    }

    function handleLeft() {
        const container = containerOf(focus.current);
        if (!container) return;
        focus.moveGrid(container, cardsIn(container), -1, 0);
    }

    function handleRight() {
        const container = containerOf(focus.current);
        if (!container) return;
        focus.moveGrid(container, cardsIn(container), 1, 0);
    }

    /* ======================== 确认 / 返回 ======================== */

    function handleConfirm() {
        const element = focus.current;
        if (!element || element.tagName !== 'POSTER-CARD') return;

        const vid = element.getAttribute('data-vid');
        if (!vid) return;
        window.Store.setCurrentVid(vid);
        window.utils.gotoPage('update.html', 'detail.html');
    }

    function handleBack() {
        window.utils.backPage();
    }

    /* ======================== 数据分组与渲染 ======================== */

    const INFO_CHUNK_SIZE = 200;

    /** 取影视信息所属日期（优先 pubdate，非法时退回 time） */
    function resolveDayOfWeek(item) {
        const pubdateDay = parseDayOfWeek(item.pubdate);
        return pubdateDay >= 0 ? pubdateDay : parseDayOfWeek(item.time);
    }

    function focusFirstCard() {
        for (const container of containers()) {
            const cards = cardsIn(container);
            if (cards.length > 0) {
                focus.moveToItem(cards, 0);
                return;
            }
        }
    }

    /**
     * 分块拉取影视信息并渐进渲染：
     * 每块数据到达后立即追加卡片并设置焦点；海报在下一帧异步填充，不阻塞列表展示。
     */
    async function loadData(sections) {
        const body = pageBody();
        const recentList = await window.moebox.getRecentVids();
        if (!recentList || recentList.length === 0) {
            body.innerHTML = '';
            window.Posters.updateEmptyState(body);
            return;
        }

        const sectionIndexByDayOfWeek = {};
        sections.forEach((section, index) => {
            sectionIndexByDayOfWeek[section.dayOfWeek] = index;
        });

        const vids = recentList.map((item) => item.vid);
        let renderedCount = 0;

        for (let start = 0; start < vids.length; start += INFO_CHUNK_SIZE) {
            const chunkItems = recentList.slice(start, start + INFO_CHUNK_SIZE);
            const chunkVids = chunkItems.map((item) => item.vid);
            const infoList = await window.moebox.getInfoListByVidList(chunkVids);
            if (!infoList || infoList.length === 0) continue;

            const infoMap = new Map();
            infoList.forEach((info) => infoMap.set(info.vid, info));

            // 按日期分组后一次性追加到对应容器，保持 recentList 的顺序
            const grouped = new Map();
            const addedVids = [];
            chunkItems.forEach((item) => {
                const info = infoMap.get(item.vid);
                if (!info) return;
                const containerIndex = sectionIndexByDayOfWeek[resolveDayOfWeek(item)];
                if (containerIndex === undefined) return;
                const container = sections[containerIndex].container;
                if (!grouped.has(container)) grouped.set(container, []);
                grouped.get(container).push(info);
                addedVids.push(item.vid);
            });

            grouped.forEach((infos, container) => {
                window.Posters.append(container, infos, { emptyState: false });
            });

            if (addedVids.length > 0) {
                renderedCount += addedVids.length;
                window.Posters.fillPosterUrlsLater(addedVids);
                // 首批卡片出现后立即设置焦点，后续数据继续在后台渲染
                if (focus.current === null) focusFirstCard();
            }
        }

        window.Posters.updateEmptyState(body);
        if (renderedCount > 0 && focus.current === null) focusFirstCard();
    }

    /* ======================== 启动 ======================== */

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
        init: async () => {
            const sections = buildDaySections();
            try {
                await loadData(sections);
            } catch (error) {
                console.error('[update.js] 加载数据失败:', error);
            }
        }
    });
})();
