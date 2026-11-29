/**
 * text_btn.js - 文本按钮组件（<text-btn>）
 *
 * 属性：
 *   - selected：存在该属性时显示选中态
 */
class TextButton extends HTMLElement {

    static observedAttributes = ['selected'];

    constructor() {
        super();
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(`
            :host{
                display: inline-block;
                box-sizing: border-box;
                vertical-align: middle;
            }
            .btn{
                width: auto;
                height: auto;
                display: inline-flex;
                justify-content: center;
                align-items: center;
                border-radius: var(--border-radius);
                font-size: var(--font-size);
                padding: var(--padding);
            }
            .btn:hover{
                background-color: var(--btn-hover-bg-color);
            }
            :host([selected]) .btn{
                background-color: var(--btn-selected-bg-color);
            }
        `);

        const shadow = this.attachShadow({ mode: 'open' });
        shadow.adoptedStyleSheets = [sheet];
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
