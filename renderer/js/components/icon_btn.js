/**
 * icon_btn.js - 图标按钮组件（<icon-btn>）
 *
 * 属性：
 *   - icon-name：../img/icon/{icon-name}.svg，缺省为 default
 *   - icon-size：图标尺寸，默认 1.5em
 *   - layout-type：IconLeftTextRight（默认）/ IconTopTextBottom / IconOnly / TextOnly
 *
 * 性能说明：样式表在模块级只编译一次，布局切换只改 class，不再为每个实例重建 CSSStyleSheet。
 */
const ICON_BUTTON_STYLE = `
    *,
    *::before,
    *::after{
        box-sizing: border-box;
    }
    :host{
        display: inline-flex;
        box-sizing: border-box;
        vertical-align: middle;
        justify-content: center;
        align-items: center;
    }
    .btn{
        display: inline-flex;
        justify-content: center;
        align-items: center;
        width: auto;
        height: auto;
        gap: var(--gap);
        padding: var(--btn-padding, 0.35em 0.6em);
        border: 1px solid transparent;
        border-radius: var(--border-radius);
        background-color: var(--btn-bg, transparent);
        color: inherit;
        font-size: var(--font-size);
        user-select: none;
        transition: background-color 0.18s ease, color 0.18s ease, transform 0.18s ease, box-shadow 0.18s ease, filter 0.18s ease;
    }
    .btn:hover{
        background-color: var(--btn-hover-bg-color);
        filter: brightness(1.08);
    }
    :host(.focus) .btn{
        color: #fff;
    }
    :host(:active) .btn{
        transform: scale(0.97);
    }
    .icon{
        flex: 0 0 auto;
        width: var(--icon-btn-size, var(--icon-btn-icon-size));
        aspect-ratio: 1 / 1;
        background-size: contain;
        background-repeat: no-repeat;
        background-position: center;
        transition: filter 0.18s ease;
    }
    :host(.focus) .icon{
        filter: drop-shadow(0 0 10px var(--color-accent-glow));
    }
    .title{
        display: flex;
        align-items: center;
        white-space: nowrap;
    }
    .layout-top .btn{ flex-direction: column; }
    .layout-only .title{ display: none; }
    .layout-text .icon{ display: none; }
    .layout-left .btn{ flex-direction: row; }
`;

const ICON_BUTTON_SHEET = new CSSStyleSheet();
ICON_BUTTON_SHEET.replaceSync(ICON_BUTTON_STYLE);

const LAYOUT_CLASS = {
    IconTopTextBottom: 'layout-top',
    IconOnly: 'layout-only',
    TextOnly: 'layout-text',
    IconLeftTextRight: 'layout-left'
};

class IconButton extends HTMLElement {

    static observedAttributes = ['icon-name', 'icon-size', 'layout-type'];

    #root = null;

    constructor() {
        super();
        const shadow = this.attachShadow({ mode: 'open' });
        shadow.adoptedStyleSheets = [ICON_BUTTON_SHEET];
        this.#root = this.#generateShadowDom();
        shadow.appendChild(this.#root);
    }

    attributeChangedCallback(name) {
        if (name === 'icon-name') {
            this.#setIcon();
        } else {
            this.#setStyle();
        }
    }

    connectedCallback() {
        this.#setIcon();
        this.#setStyle();
    }

    #generateShadowDom() {
        const root = document.createElement('div');
        root.classList.add('btn');

        const icon = document.createElement('div');
        icon.classList.add('icon');

        const title = document.createElement('div');
        title.classList.add('title');
        title.appendChild(document.createElement('slot'));

        root.append(icon, title);
        return root;
    }

    #setIcon() {
        const icon = this.shadowRoot.querySelector('.icon');
        if (!icon) return;
        const iconName = this.getAttribute('icon-name') || 'default';
        icon.style.backgroundImage = `url("../img/icon/${encodeURIComponent(iconName)}.svg")`;
    }

    #setStyle() {
        const root = this.#root;
        if (!root) return;

        const layoutType = this.getAttribute('layout-type') || 'IconLeftTextRight';
        const iconSize = this.getAttribute('icon-size') || '1.5em';

        root.classList.remove('layout-top', 'layout-only', 'layout-text', 'layout-left');
        root.classList.add(LAYOUT_CLASS[layoutType] || LAYOUT_CLASS.IconLeftTextRight);
        root.style.setProperty('--icon-btn-size', iconSize);
    }
}

customElements.define('icon-btn', IconButton);
