/**
 * focus.js - 焦点导航核心模块
 *
 * 统一全应用「同一时刻只有一个元素持有 focus 类」的焦点模型，
 * 并提供列表 / 网格移动与手柄事件绑定，避免各页面重复实现同一套导航逻辑。
 */
(function (global) {
    'use strict';

    class FocusController {
        /**
         * @param {{ focusClass?: string, onChange?: (element: Element|null) => void }} [options]
         */
        constructor(options = {}) {
            this.className = options.focusClass || 'focus';
            this.onChange = options.onChange || null;
            this.current = null;
        }

        /**
         * 把焦点设置到指定元素（传 null 取消焦点）
         * 传入 undefined / 非元素（通常是下标越界）时保持当前焦点，避免焦点永久丢失。
         * @param {Element|null} element
         */
        set(element) {
            if (element === null) {
                this.clear();
                if (this.onChange) this.onChange(null);
                return;
            }
            if (!(element instanceof Element)) {
                console.warn('[FocusController] 忽略无效焦点目标:', element);
                return;
            }
            if (this.current === element) {
                return;
            }
            if (this.current) {
                this.current.classList.remove(this.className);
            }
            this.current = element;
            element.classList.add(this.className);
            FocusController.scrollIntoViewWithMargin(element);
            if (this.onChange) {
                this.onChange(this.current);
            }
            this.validateFocus();
        }

        /**
         * 焦点唯一性自检：若页面残留多个 .focus，只保留当前焦点。
         * @returns {boolean} 是否满足唯一性
         */
        validateFocus() {
            const focused = document.querySelectorAll('.' + this.className);
            if (focused.length <= 1) {
                return true;
            }
            console.warn(`[FocusController] 检测到 ${focused.length} 个焦点元素，已收敛为当前焦点`);
            focused.forEach((element) => {
                if (element !== this.current) {
                    element.classList.remove(this.className);
                }
            });
            return false;
        }

        /**
         * 焦点丢失自愈：当前焦点为空或已从 DOM 移除时，重新聚焦页面内第一个可见可交互元素。
         * @returns {boolean} 是否恢复成功
         */
        recoverFocus() {
            if (this.current && this.current.isConnected) {
                return true;
            }
            const candidates = Array.from(
                document.querySelectorAll('poster-card, icon-btn, text-btn, input[type="range"], button')
            ).filter((element) => {
                if (element.disabled || element.closest('[hidden]')) return false;
                return element.getClientRects().length > 0;
            });
            return this.moveToGroup(candidates, 0);
        }

        /**
         * 清除页面内所有焦点标记
         * @param {ParentNode} [root]
         */
        clear(root = document) {
            root.querySelectorAll('.' + this.className).forEach((element) => {
                element.classList.remove(this.className);
            });
            this.current = null;
        }

        /** 聚焦列表中的第一个元素 */
        focusFirst(items) {
            return this.moveToGroup(items, 0);
        }

        /** 焦点当前是否位于指定容器内 */
        isIn(container) {
            return !!(this.current && container && container.contains(this.current));
        }

        /**
         * 在任意元素列表中移动焦点
         * @param {Array<Element>} items
         * @param {number} step - 移动步长（负数向前）
         * @returns {boolean} 是否发生移动
         */
        moveList(items, step) {
            const index = items.indexOf(this.current);
            const nextIndex = index + step;
            if (index === -1 || nextIndex < 0 || nextIndex >= items.length) {
                return false;
            }
            this.set(items[nextIndex]);
            return true;
        }

        /**
         * 在网格中移动焦点
         * @param {Element} container - 用于读取列数的网格容器
         * @param {Array<Element>} items - 网格内的元素（按 DOM 顺序）
         * @param {number} dx - 水平步长
         * @param {number} dy - 垂直步长
         * @returns {boolean} 是否发生移动
         */
        moveGrid(container, items, dx, dy) {
            const columns = FocusController.getColumns(container);
            const index = items.indexOf(this.current);
            if (index === -1 || columns <= 0) {
                return false;
            }
            if (dy < 0 && index < columns) {
                return false;
            }
            const nextIndex = index + dx + dy * columns;
            if (nextIndex < 0 || nextIndex >= items.length) {
                return false;
            }
            this.set(items[nextIndex]);
            return true;
        }

        /**
         * 把焦点移交给另一组元素，尽量保持原列索引
         * @param {Array<Element>} items - 目标元素列表
         * @param {number} [preferredIndex] - 目标索引（越界自动收敛）
         * @returns {boolean} 是否完成移动
         */
        moveToGroup(items, preferredIndex = 0) {
            return this.moveToItem(items, preferredIndex);
        }

        /**
         * 把焦点移动到列表中的指定下标（越界自动收敛到首/尾）
         * @param {Array<Element>} items
         * @param {number} index
         * @returns {boolean} 是否完成移动
         */
        moveToItem(items, index) {
            const targetIndex = FocusController.clampIndex(items, index);
            if (targetIndex < 0) {
                return false;
            }
            this.set(items[targetIndex]);
            return true;
        }

        /**
         * 滚动焦点目标并预留焦点环安全边距（实现见 utils.js，play 页也可复用）。
         * @param {Element} element
         * @param {{margin?: number, behavior?: 'auto'|'smooth'}} [options]
         */
        static scrollIntoViewWithMargin(element, options = {}) {
            if (global.utils && typeof global.utils.scrollIntoViewWithMargin === 'function') {
                global.utils.scrollIntoViewWithMargin(element, options);
            }
        }

        /**
         * 将任意下标收敛到合法范围
         * @param {Array<Element>} items
         * @param {number} index
         * @returns {number} 合法下标；空列表返回 -1
         */
        static clampIndex(items, index) {
            if (!items || items.length === 0) {
                return -1;
            }
            const parsed = Number.parseInt(index, 10);
            const safeIndex = Number.isNaN(parsed) ? 0 : parsed;
            return Math.min(Math.max(safeIndex, 0), items.length - 1);
        }

        /**
         * 绑定手柄事件：方向键默认同时响应单击与长按事件
         * @param {{ up?: Function, down?: Function, left?: Function, right?: Function,
         *           confirm?: Function, back?: Function, longPress?: boolean }} handlers
         */
        bindGamepad(handlers = {}) {
            const events = global.GamepadBridge && global.GamepadBridge.EVENTS;
            if (!events) {
                return;
            }

            const directions = [
                ['up', events.UP],
                ['down', events.DOWN],
                ['left', events.LEFT],
                ['right', events.RIGHT]
            ];
            const bindLongPress = handlers.longPress !== false;

            // 包装处理器：焦点丢失时先自愈，再执行页面逻辑
            const wrap = (handler) => (event) => {
                this.recoverFocus();
                handler(event);
            };

            directions.forEach(([key, baseEvent]) => {
                const handler = handlers[key];
                if (!handler) return;
                const safeHandler = wrap(handler);
                global.addEventListener(baseEvent, safeHandler);
                if (bindLongPress) {
                    global.addEventListener(baseEvent + '-long', safeHandler);
                }
            });

            if (handlers.confirm) global.addEventListener(events.CONFIRM, wrap(handlers.confirm));
            if (handlers.back) global.addEventListener(events.BACK, wrap(handlers.back));
        }

        /** 读取网格容器的实时列数 */
        static getColumns(container) {
            return global.utils.getCardContainerChildNumInRow(container);
        }
    }

    global.FocusController = FocusController;
})(window);
