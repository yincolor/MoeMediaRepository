/**
 * icon_btn.js - 图标按钮组件（<icon-btn>）
 *
 * 属性：
 *   - icon-name：../img/icon/{icon-name}.svg，缺省为 default
 *   - icon-size：图标尺寸，默认 1.5em
 *   - layout-type：IconLeftTextRight（默认）/ IconTopTextBottom / IconOnly / TextOnly
 */
class IconButton extends HTMLElement {

    static observedAttributes = ['icon-name', 'icon-size', 'layout-type'];

    constructor() {
        super();
        const shadow = this.attachShadow({ mode: 'open' });
        shadow.appendChild(this.#generateShadowDom());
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
        icon.style.backgroundImage = `url("../img/icon/${iconName}.svg")`;
    }

    #setStyle() {
        const layoutType = this.getAttribute('layout-type') || 'IconLeftTextRight';
        const iconSize = this.getAttribute('icon-size') || '1.5em';

        const baseStyle = `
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
                border-radius: var(--border-radius);
                font-size: var(--font-size);
                user-select: none;
            }
            .btn:hover{
                background-color: var(--btn-hover-bg-color);
            }
            .icon{
                flex: 0 0 auto;
                width: ${iconSize};
                aspect-ratio: 1 / 1;
                background-size: contain;
                background-repeat: no-repeat;
                background-position: center;
            }
            .title{
                display: flex;
                align-items: center;
                white-space: nowrap;
            }
        `;

        const layoutStyle = {
            IconTopTextBottom: `.btn{flex-direction: column;}`,
            IconOnly: `.title{display: none;}`,
            TextOnly: `.icon{display: none;}`,
            IconLeftTextRight: `.btn{flex-direction: row;}`
        }[layoutType] || `.btn{flex-direction: row;}`;

        const sheet = new CSSStyleSheet();
        sheet.replaceSync(baseStyle + layoutStyle);
        this.shadowRoot.adoptedStyleSheets = [sheet];
    }
}

customElements.define('icon-btn', IconButton);
