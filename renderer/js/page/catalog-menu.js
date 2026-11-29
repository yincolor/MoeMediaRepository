/**
 * catalog-menu.js - 目录页筛选弹窗控制器
 *
 * 从 catalog.js 中独立出来，负责：
 *   - 筛选弹窗的初始化（年份选项、各行的「不限」选项）
 *   - 弹窗内的层级/行导航（上下左右）
 *   - 筛选条件的收集、回显与确认
 *   - 弹窗开关与焦点移交（具体焦点恢复由页面回调提供）
 *
 * 页面通过构造参数注入共享的 FocusController 与业务回调，避免与本模块耦合。
 */
(function (global) {
    'use strict';

    const ALL_LABEL = '不限';
    const FILTER_TYPE_BY_LABEL = {
        '类型': 'group',
        '区域': 'area',
        '字母': 'letter',
        '年份': 'year',
        '标签': 'tags'
    };

    class CatalogMenu {
        /**
         * @param {{
         *   focus: FocusController,
         *   getActiveFilter: () => object,
         *   onApplyFilter: (filter: object) => void,
         *   onBackPage: () => void,
         *   onRestoreFocus: () => void
         * }} options
         */
        constructor(options) {
            this.focus = options.focus;
            this.getActiveFilter = options.getActiveFilter || (() => this.getDefaultFilter());
            this.onApplyFilter = options.onApplyFilter || (() => {});
            this.onBackPage = options.onBackPage || (() => {});
            this.onRestoreFocus = options.onRestoreFocus || (() => {});
            this.lastDialogFocus = null;
        }

        /* ======================== DOM 查询 ======================== */

        dialog() {
            return document.getElementById('catalog-menu');
        }

        isOpen() {
            const el = this.dialog();
            return !!(el && el.open);
        }

        isIn(element) {
            return !!(element && element.closest && element.closest('#catalog-menu'));
        }

        selectorRows() {
            const el = this.dialog();
            return el ? Array.from(el.querySelectorAll('.selector-row')) : [];
        }

        /** 动态枚举弹窗的「层」：每个 btn-row / selector-row 为一层 */
        getLayers() {
            const el = this.dialog();
            if (!el) return [];

            const layers = [];
            Array.from(el.children).forEach((section) => {
                if (!section.classList) return;
                if (!section.classList.contains('btn-row') && !section.classList.contains('selector-row')) return;

                const items = Array.from(section.querySelectorAll('icon-btn, text-btn'));
                if (items.length > 0) {
                    layers.push({ el: section, items });
                }
            });
            return layers;
        }

        /** 定位元素在弹窗第几层、层内第几个 */
        locate(element) {
            if (!element) return null;
            const layers = this.getLayers();
            for (let layerPos = 0; layerPos < layers.length; layerPos++) {
                const index = layers[layerPos].items.indexOf(element);
                if (index !== -1) {
                    return { layerPos, idx: index };
                }
            }
            return null;
        }

        /* ======================== 行/层导航 ======================== */

        /** 将层内元素按实际换行（offsetTop）分组为多行 */
        static computeRows(items) {
            const rows = [];
            let currentTop = null;
            let currentRow = [];

            items.forEach((item, index) => {
                if (item.offsetTop !== currentTop) {
                    if (currentRow.length > 0) rows.push(currentRow);
                    currentRow = [];
                    currentTop = item.offsetTop;
                }
                currentRow.push(index);
            });
            if (currentRow.length > 0) rows.push(currentRow);
            return rows;
        }

        static findRowCol(rows, index) {
            for (let row = 0; row < rows.length; row++) {
                const col = rows[row].indexOf(index);
                if (col !== -1) {
                    return { row, col };
                }
            }
            return { row: 0, col: 0 };
        }

        moveVertically(step) {
            const loc = this.locate(this.focus.current);
            if (!loc) return false;

            const layers = this.getLayers();
            const layer = layers[loc.layerPos];
            const rows = CatalogMenu.computeRows(layer.items);
            const info = CatalogMenu.findRowCol(rows, loc.idx);

            const targetRow = info.row + step;
            if (targetRow >= 0 && targetRow < rows.length) {
                const row = rows[targetRow];
                this.focus.moveToItem(layer.items, row[Math.min(info.col, row.length - 1)]);
                return true;
            }

            // 行首 / 行尾 → 跨到相邻 section 的第一行
            const targetLayer = layers[loc.layerPos + step];
            if (!targetLayer) return false;
            const targetRows = CatalogMenu.computeRows(targetLayer.items);
            const firstRow = targetRows[0] || [];
            if (firstRow.length === 0) return false;
            this.focus.moveToItem(targetLayer.items, firstRow[Math.min(info.col, firstRow.length - 1)]);
            return true;
        }

        moveHorizontally(step) {
            const loc = this.locate(this.focus.current);
            if (!loc) return false;
            const items = this.getLayers()[loc.layerPos].items;
            const rows = CatalogMenu.computeRows(items);
            const info = CatalogMenu.findRowCol(rows, loc.idx);
            const row = rows[info.row] || [];
            const targetCol = info.col + step;
            if (targetCol < 0 || targetCol >= row.length) return false;
            this.focus.set(items[row[targetCol]]);
            return true;
        }

        /* ======================== 开关与焦点 ======================== */

        getFirstItem() {
            const layers = this.getLayers();
            for (const layer of layers) {
                if (layer.items.length > 0) return layer.items[0];
            }
            return null;
        }

        open() {
            const el = this.dialog();
            if (!el) return;
            if (!el.open) el.showModal();

            const target = (this.lastDialogFocus && this.isIn(this.lastDialogFocus))
                ? this.lastDialogFocus
                : this.getFirstItem();
            this.focus.set(target);
        }

        /** 关闭弹窗（放弃未确认的选择）并恢复海报层焦点 */
        close() {
            const el = this.dialog();
            if (!el) return;
            this.applyFilterToRows(this.getActiveFilter());
            if (el.open) el.close();
            this.onRestoreFocus();
        }

        toggle() {
            if (this.isOpen()) {
                this.close();
            } else {
                this.open();
            }
        }

        /* ======================== 确认动作 ======================== */

        /**
         * 处理弹窗内的确认键
         * @param {Element} element - 当前焦点元素
         * @returns {boolean} 是否已处理
         */
        handleConfirm(element) {
            const action = element.getAttribute('data-action');
            if (action === 'back_page') {
                this.onBackPage();
                return true;
            }
            if (action === 'close_dialog') {
                this.close();
                return true;
            }
            if (action === 'confirm_filter') {
                // 先刷新海报层，再关闭弹窗，最后恢复焦点
                this.onApplyFilter(this.collectFilter());
                const el = this.dialog();
                if (el && el.open) el.close();
                this.onRestoreFocus();
                return true;
            }

            const row = element.closest('.selector-row');
            if (row) this.selectRowItem(row, element);
            return true;
        }

        selectRowItem(row, item) {
            Array.from(row.querySelectorAll('text-btn')).forEach((it) => {
                it.removeAttribute('selected');
            });
            item.setAttribute('selected', '');
        }

        /* ======================== 筛选条件 ======================== */

        getDefaultFilter() {
            return { group: 'all', year: 'all', tags: [], area: 'all', letter: 'all', season: 'all' };
        }

        getRowLabel(row) {
            const span = row.querySelector('span');
            return span ? span.textContent.replace(/[：:]/g, '').trim() : '';
        }

        getRowFilterType(row) {
            return FILTER_TYPE_BY_LABEL[this.getRowLabel(row)] || null;
        }

        static optionValueToFilterValue(label) {
            return label === ALL_LABEL ? 'all' : label;
        }

        getRowSelectedButton(row) {
            const selected = row.querySelector('text-btn[selected]');
            if (selected) return selected;
            const items = row.querySelectorAll('text-btn');
            return items.length ? items[0] : null;
        }

        getRowSelectedValue(row) {
            const selected = this.getRowSelectedButton(row);
            return selected ? selected.textContent.trim() : ALL_LABEL;
        }

        static parseDataKeywords(button) {
            if (!button || !button.hasAttribute('data-keyword')) return null;
            const keywords = button.getAttribute('data-keyword')
                .split(',')
                .map((keyword) => keyword.trim())
                .filter(Boolean);
            return keywords.length > 0 ? keywords : null;
        }

        static getButtonKeywords(button) {
            return CatalogMenu.parseDataKeywords(button) || [button.textContent.trim()];
        }

        /**
         * 收集某个筛选行内全部关键词（按钮文字 + data-keyword），
         * 剔除「不限」「其他」，用于「其他」的 NOT LIKE 排除匹配。
         */
        collectCategoryKeywords(row) {
            const keywords = [];
            Array.from(row.querySelectorAll('text-btn')).forEach((item) => {
                const text = item.textContent.trim();
                if (text === ALL_LABEL || text === '其他') return;
                keywords.push(text);
                const dataKeywords = CatalogMenu.parseDataKeywords(item);
                if (dataKeywords) {
                    keywords.push(...dataKeywords);
                }
            });
            return Array.from(new Set(keywords));
        }

        collectFilter() {
            const filter = this.getDefaultFilter();

            this.selectorRows().forEach((row) => {
                const type = this.getRowFilterType(row);
                if (!type) return;

                const button = this.getRowSelectedButton(row);
                const label = this.getRowSelectedValue(row);
                const value = CatalogMenu.optionValueToFilterValue(label);

                switch (type) {
                    case 'group':
                        filter.group = value;
                        break;
                    case 'letter':
                        filter.letter = value;
                        break;
                    case 'year':
                        filter.year = value;
                        break;
                    case 'area':
                        filter.area = value;
                        if (value !== 'all') {
                            if (label === '其他') {
                                filter.areaExcludeKeywords = this.collectCategoryKeywords(row);
                            } else {
                                filter.areaKeywords = CatalogMenu.getButtonKeywords(button);
                            }
                        }
                        break;
                    case 'tags':
                        if (value !== 'all') {
                            if (label === '其他') {
                                filter.tagsExcludeKeywords = this.collectCategoryKeywords(row);
                            } else {
                                filter.tags = CatalogMenu.getButtonKeywords(button);
                            }
                        }
                        break;
                }
            });

            return filter;
        }

        getFilterValueForType(filter, type) {
            switch (type) {
                case 'group': return filter.group || 'all';
                case 'area': return filter.area || 'all';
                case 'letter': return filter.letter || 'all';
                case 'year': return filter.year || 'all';
                case 'tags': return (filter.tags && filter.tags.length > 0) ? filter.tags[0] : 'all';
                default: return 'all';
            }
        }

        /** 把筛选条件回显到各筛选行（单选） */
        applyFilterToRows(filter) {
            this.selectorRows().forEach((row) => {
                const type = this.getRowFilterType(row);
                if (!type) return;

                const items = Array.from(row.querySelectorAll('text-btn'));
                if (items.length === 0) return;

                const desired = this.getFilterValueForType(filter, type);
                let target = items[0];
                for (const item of items) {
                    if (CatalogMenu.optionValueToFilterValue(item.textContent.trim()) === desired) {
                        target = item;
                        break;
                    }
                }

                items.forEach((item) => item.removeAttribute('selected'));
                target.setAttribute('selected', '');
            });
        }

        /* ======================== 初始化 ======================== */

        initYearSelector() {
            const yearRow = document.getElementById('year-selector');
            if (!yearRow) return;

            Array.from(yearRow.querySelectorAll('text-btn')).forEach((button) => button.remove());

            const allButton = document.createElement('text-btn');
            allButton.textContent = ALL_LABEL;
            yearRow.appendChild(allButton);

            const currentYear = new Date().getFullYear();
            for (let year = currentYear; year > 2000; year--) {
                const button = document.createElement('text-btn');
                button.textContent = String(year);
                yearRow.appendChild(button);
            }

            const earlier = document.createElement('text-btn');
            earlier.textContent = '2000及以前';
            yearRow.appendChild(earlier);
        }

        /** 保证每个筛选行都有「不限」作为第一项 */
        ensureAllOptionForRows() {
            this.selectorRows().forEach((row) => {
                const items = Array.from(row.querySelectorAll('text-btn'));
                if (items.length === 0) return;
                if (items[0].textContent.trim() !== ALL_LABEL) {
                    const allButton = document.createElement('text-btn');
                    allButton.textContent = ALL_LABEL;
                    row.insertBefore(allButton, items[0]);
                }
            });
        }

        init() {
            const el = this.dialog();
            if (el) {
                if (el.open) el.close();
                el.addEventListener('close', () => {
                    // close 事件可能延后到达；若弹窗已被重新打开则忽略，避免抢走焦点
                    if (el.open) return;
                    this.applyFilterToRows(this.getActiveFilter());
                    this.onRestoreFocus();
                });
            }

            this.initYearSelector();
            this.ensureAllOptionForRows();
            this.applyFilterToRows(this.getActiveFilter());
        }
    }

    global.CatalogMenu = CatalogMenu;
})(window);
