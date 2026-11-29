/**
 * text_btn.js - 文本按钮组件（<text-btn>）
 *
 * 属性：
 *   - selected：存在该属性时显示选中态
 *
 * 性能说明：样式表在模块级只编译一次，详情页大量剧集按钮共享同一份样式。
 */
const TEXT_BUTTON_STYLE = `
    *,
    *::before,
    *::after{
        box-sizing: border-box;
    }
    :host{
        display: inline-block;
        box-sizing: border-box;
        vertical-align: middle;
    }
    .btn{
        width: var(--text-btn-width, auto);
        height: auto;
        display: inline-flex;
        justify-content: center;
        align-items: center;
        padding: var(--btn-padding, 0.45em 0.75em);
        border: 1px solid var(--color-border);
        border-radius: var(--border-radius);
        background-color: var(--btn-bg, var(--color-surface));
        color: var(--color-text);
        font-size: var(--font-size);
        white-space: nowrap;
        transition: background-color 0.18s ease, border-color 0.18s ease, color 0.18s ease, box-shadow 0.18s ease, transform 0.18s ease;
    }
    .btn:hover{
        border-color: var(--color-border-strong);
        background-color: var(--btn-hover-bg-color);
    }
    :host(.focus) .btn{
        border-color: var(--focus-ring-color);
        color: #fff;
    }
    :host(:active) .btn{
        transform: scale(0.98);
    }
    :host([selected]) .btn{
        border-color: transparent;
        background: linear-gradient(135deg, var(--color-accent), #5b4bd6);
        color: #fff;
        box-shadow: var(--shadow-sm), 0 0 18px rgba(124, 108, 255, 0.28);
    }
`;

const TEXT_BUTTON_SHEET = new CSSStyleSheet();
TEXT_BUTTON_SHEET.replaceSync(TEXT_BUTTON_STYLE);

class TextButton extends HTMLElement {

    static observedAttributes = ['selected'];

    constructor() {
        super();
        const shadow = this.attachShadow({ mode: 'open' });
        shadow.adoptedStyleSheets = [TEXT_BUTTON_SHEET];
        shadow.appendChild(this.#generateShadowDom());
    }

    #generateShadowDom() {
        const root = document.createElement('div');
        root.classList.add('btn');

        const content = document.createElement('div');
        content.appendChild(document.createElement('slot'));
        root.appendChild(content);
        return root;
    }
}

customElements.define('text-btn', TextButton);
