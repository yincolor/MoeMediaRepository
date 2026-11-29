/**
 * page.js - 页面生命周期 helper
 *
 * 统一页面启动顺序：DOM 就绪 → 绑定海报更新 → 绑定手柄/键盘事件 → 执行页面初始化。
 * 页面只需提供自己的 FocusController、事件处理器与初始化函数。
 */
(function (global) {
    'use strict';

    const Page = {
        /**
         * @param {{
         *   focus: FocusController,
         *   handlers?: Object<string, Function>,
         *   posterUpdates?: boolean,
         *   init?: () => (void|Promise<void>)
         * }} options
         */
        start({ focus, handlers = {}, posterUpdates = false, init = null }) {
            global.utils.onReady(async () => {
                if (posterUpdates && global.Posters) {
                    global.Posters.bindPosterUpdates();
                }
                if (focus) {
                    focus.clear();
                    focus.bindGamepad(handlers);
                }
                if (init) {
                    await init();
                }
            });
        }
    };

    global.Page = Page;
})(window);
