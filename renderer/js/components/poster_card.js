/**
 * poster_card.js - 海报卡片组件（<poster-card>）
 *
 * 属性：
 *   - img-url：海报图片地址，缺省为 ../img/default.png
 *   - title：标题；超长时自动切换为跑马灯
 *   - meta-text：海报左上角补充信息（历史页显示剧集/时间）
 *   - progress / progress-text / progress-completed：底部进度层
 *
 * 性能说明：样式表在模块级只编译一次并共享给所有卡片；
 * 海报地址变化只更新 .poster 的 background-image，不再重建 CSSStyleSheet。
 */
const POSTER_CARD_STYLE = `
    *,
    *::before,
    *::after{
        box-sizing: border-box;
    }
    :host{
        position: relative;
        display: flex;
        width: var(--card-width);
        box-sizing: border-box;
    }
    .card{
        flex: 1 0 auto;
        display: inline-flex;
        flex-direction: column;
        width: 100%;
        gap: 0;
        overflow: hidden;
        border: 1px solid var(--color-border);
        border-radius: var(--border-radius-lg);
        background-color: var(--color-surface-strong);
        box-shadow: var(--shadow-sm);
        transform-origin: center;
        transition: transform 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease;
    }
    :host(:hover) .card{
        transform: translateY(-2px) scale(1.02);
        box-shadow: var(--shadow-md);
    }
    :host(.focus) .card{
        z-index: 2;
        transform: translateY(-3px) scale(1.04);
        border-color: var(--focus-ring-color);
        box-shadow:
            var(--shadow-lg),
            0 0 0 2px var(--focus-ring-color),
            0 0 30px var(--color-accent-glow);
    }
    .poster{
        position: relative;
        width: 100%;
        aspect-ratio: 466 / 621;
        background-size: cover;
        background-position: center;
        background-repeat: no-repeat;
        transition: filter 0.2s ease;
    }
    .poster::after{
        content: "";
        position: absolute;
        inset: 0;
        background: linear-gradient(to top, rgba(0, 0, 0, 0.5), transparent 42%);
        opacity: 0.75;
    }
    .meta{
        position: absolute;
        top: 0.5em;
        left: 0.5em;
        z-index: 2;
        display: none;
        max-width: calc(100% - 1em);
        overflow: hidden;
        padding: 0.28em 0.55em;
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: var(--border-radius-pill);
        background: rgba(8, 8, 14, 0.72);
        color: #fff;
        font-size: 0.68em;
        text-overflow: ellipsis;
        white-space: nowrap;
        backdrop-filter: blur(8px);
    }
    .progress{
        position: absolute;
        right: 0;
        bottom: 0;
        left: 0;
        z-index: 1;
        display: none;
        flex-direction: column;
        gap: 0.22em;
        padding: 0.45em 0.55em 0.5em;
    }
    .progress-track{
        width: 100%;
        height: 6px;
        overflow: hidden;
        border-radius: var(--border-radius-pill);
        background-color: var(--color-border-strong);
    }
    .progress-fill{
        width: 0;
        height: 100%;
        border-radius: inherit;
        background-color: var(--color-accent);
        transition: width 0.2s ease;
    }
    :host([progress-completed]) .progress-fill{
        background-color: var(--color-accent-strong);
    }
    .progress-text{
        overflow: hidden;
        color: var(--color-text);
        font-size: 0.68em;
        font-variant-numeric: tabular-nums;
        letter-spacing: 0.02em;
        text-align: right;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    :host(.focus) .poster{
        filter: brightness(1.08) saturate(1.05);
    }
    .title{
        width: 100%;
        height: var(--card-title-area-height);
        padding: 0 0.45em;
        border-top: 1px solid var(--color-border);
        background: linear-gradient(180deg, rgba(34, 34, 52, 0.96), rgba(18, 18, 28, 0.98));
        color: var(--card-title-area-color);
        font-size: var(--card-title-font-size);
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        white-space: nowrap;
        position: relative;
    }
    :host(.focus) .title{
        color: #fff;
    }
    .title-track{
        flex: 0 0 auto;
        display: inline-flex;
        align-items: center;
        width: max-content;
        height: 100%;
        white-space: nowrap;
        will-change: transform;
    }
    .title-text{
        display: inline-block;
        flex: 0 0 auto;
        white-space: nowrap;
    }
    .title.marquee{
        justify-content: flex-start;
    }
    .title.marquee .title-track{
        animation: title-marquee 8s linear infinite;
    }
    @keyframes title-marquee{
        0%{ transform: translateX(0); }
        100%{ transform: translateX(-50%); }
    }
    @media (prefers-reduced-motion: reduce){
        .card{ transition: none; }
        .title.marquee .title-track{ animation: none; }
    }
`;

const POSTER_CARD_SHEET = new CSSStyleSheet();
POSTER_CARD_SHEET.replaceSync(POSTER_CARD_STYLE);

class PosterCard extends HTMLElement {

    static observedAttributes = ['img-url', 'title', 'meta-text', 'progress', 'progress-text', 'progress-completed'];

    #titleResizeObserver = null;

    constructor() {
        super();
        const shadow = this.attachShadow({ mode: 'open' });
        shadow.adoptedStyleSheets = [POSTER_CARD_SHEET];
        shadow.appendChild(this.#generateShadowDom());
        this.#setPoster();
    }

    attributeChangedCallback(name) {
        if (name === 'img-url') {
            this.#setPoster();
        } else if (name === 'title') {
            this.#syncTitleText();
        } else if (name === 'meta-text' || name === 'progress' || name === 'progress-text' || name === 'progress-completed') {
            this.#syncOverlays();
        }
    }

    connectedCallback() {
        this.#setPoster();
        this.#syncOverlays();
        this.#updateTitleOverflow();
        this.#startTitleObserver();
    }

    disconnectedCallback() {
        this.#stopTitleObserver();
    }

    #generateShadowDom() {
        const root = document.createElement('div');
        root.classList.add('card');

        const poster = document.createElement('div');
        poster.classList.add('poster');

        const titleArea = document.createElement('div');
        titleArea.classList.add('title');

        const titleTrack = document.createElement('div');
        titleTrack.classList.add('title-track');

        const titleText = document.createElement('span');
        titleText.classList.add('title-text');
        titleText.textContent = this.#getTitleText();

        titleTrack.appendChild(titleText);
        titleArea.appendChild(titleTrack);
        root.append(poster, titleArea);
        return root;
    }

    #setPoster() {
        const poster = this.shadowRoot && this.shadowRoot.querySelector('.poster');
        if (!poster) return;
        const imgUrl = this.getAttribute('img-url') || '../img/default.png';
        poster.style.backgroundImage = `url("${imgUrl}")`;
    }

    #posterEl() {
        return this.shadowRoot && this.shadowRoot.querySelector('.poster');
    }

    /** 按需创建进度层，避免没有进度的卡片也产生额外 DOM */
    #ensureProgress() {
        const poster = this.#posterEl();
        if (!poster) return null;
        let progress = poster.querySelector('.progress');
        if (progress) return progress;

        progress = document.createElement('div');
        progress.classList.add('progress');

        const progressTrack = document.createElement('div');
        progressTrack.classList.add('progress-track');

        const progressFill = document.createElement('div');
        progressFill.classList.add('progress-fill');
        progressTrack.appendChild(progressFill);

        const progressText = document.createElement('span');
        progressText.classList.add('progress-text');

        progress.append(progressTrack, progressText);
        poster.appendChild(progress);
        return progress;
    }

    /** 按需创建左上角补充信息层 */
    #ensureMeta() {
        const poster = this.#posterEl();
        if (!poster) return null;
        let meta = poster.querySelector('.meta');
        if (meta) return meta;

        meta = document.createElement('div');
        meta.classList.add('meta');
        poster.appendChild(meta);
        return meta;
    }

    #syncOverlays() {
        this.#syncMeta();
        this.#syncProgress();
    }

    #syncMeta() {
        const text = this.getAttribute('meta-text') || '';
        const poster = this.#posterEl();
        if (!poster) return;

        let meta = poster.querySelector('.meta');
        if (!text) {
            if (meta) meta.style.display = 'none';
            return;
        }
        meta = meta || this.#ensureMeta();
        if (!meta) return;
        meta.textContent = text;
        meta.style.display = 'block';
    }

    /** 同步播放进度条与文字；缺少 progress 属性时隐藏进度层 */
    #syncProgress() {
        const raw = this.getAttribute('progress');
        const percent = raw === null || raw === '' ? NaN : Number(raw);
        const poster = this.#posterEl();
        if (!poster) return;

        let progress = poster.querySelector('.progress');
        if (!Number.isFinite(percent)) {
            if (progress) progress.style.display = 'none';
            return;
        }

        progress = progress || this.#ensureProgress();
        if (!progress) return;

        const clamped = Math.max(0, Math.min(100, percent));
        progress.style.display = 'flex';

        const fill = progress.querySelector('.progress-fill');
        const text = progress.querySelector('.progress-text');
        if (fill) fill.style.width = `${clamped}%`;
        if (text) text.textContent = this.getAttribute('progress-text') || `${Math.round(clamped)}%`;
    }

    #titleEl() {
        return this.shadowRoot && this.shadowRoot.querySelector('.title');
    }

    #titleTrack() {
        return this.shadowRoot && this.shadowRoot.querySelector('.title-track');
    }

    #getTitleText() {
        return this.getAttribute('title') || '未知标题';
    }

    /** 把 title 属性同步到标题轨道中（只保留一份文本，多余的副本删除） */
    #syncTitleText() {
        const track = this.#titleTrack();
        if (!track) return;

        const texts = Array.from(track.querySelectorAll('.title-text'));
        for (let i = texts.length - 1; i >= 1; i--) {
            texts[i].remove();
        }

        if (texts.length > 0) {
            texts[0].textContent = this.#getTitleText();
        } else {
            const span = document.createElement('span');
            span.classList.add('title-text');
            span.textContent = this.#getTitleText();
            track.appendChild(span);
        }

        this.#updateTitleOverflow();
    }

    /**
     * 标题溢出检测：
     *  - 溢出：复制一份相同文本（两份并排），通过 -50% 位移实现无缝跑马灯
     *  - 未溢出：只保留一份文本，恢复居中显示
     */
    #updateTitleOverflow() {
        const title = this.#titleEl();
        const track = this.#titleTrack();
        if (!title || !track) return;

        const overflow = track.scrollWidth > title.clientWidth;
        const texts = track.querySelectorAll('.title-text');

        if (overflow && texts.length < 2) {
            const first = texts[0];
            if (first) {
                track.appendChild(first.cloneNode(true));
            }
        } else if (!overflow && texts.length > 1) {
            for (let i = texts.length - 1; i >= 1; i--) {
                texts[i].remove();
            }
        }
        title.classList.toggle('marquee', overflow);
    }

    #startTitleObserver() {
        const title = this.#titleEl();
        const track = this.#titleTrack();
        if (!title || !track || this.#titleResizeObserver) return;

        this.#titleResizeObserver = new ResizeObserver(() => {
            this.#updateTitleOverflow();
        });
        this.#titleResizeObserver.observe(title);
        this.#titleResizeObserver.observe(track);
    }

    #stopTitleObserver() {
        if (this.#titleResizeObserver) {
            this.#titleResizeObserver.disconnect();
            this.#titleResizeObserver = null;
        }
    }
}

customElements.define('poster-card', PosterCard);
