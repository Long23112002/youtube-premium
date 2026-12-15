// Replace standard YouTube TV header logo with YouTube Premium logo

const PREMIUM_WORDMARK_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 185 36" height="100%" style="display:block;height:100%;width:auto;">
  <g fill="none" fill-rule="evenodd">
    <path d="M46.5 6.4c-.5-2-2.1-3.5-4.1-4.1C38.8 1.3 24.4 1.3 24.4 1.3s-14.4 0-18 1c-2 .5-3.5 2.1-4.1 4.1-1 3.6-1 11.1-1 11.1s0 7.5 1 11.1c.5 2 2.1 3.5 4.1 4.1 3.6 1 18 1 18 1s14.4 0 18-1c2-.5 3.5-2.1 4.1-4.1 1-3.6 1-11.1 1-11.1s0-7.5-1-11.1z" fill="#FF0000"/>
    <path d="M19.8 24.4l12-6.9-12-6.9v13.8z" fill="#FFFFFF"/>
    <text x="55" y="27.5" fill="#FFFFFF" font-family="'YouTube Sans','Roboto Condensed','Arial Narrow',Roboto,Arial,sans-serif" font-size="27" font-weight="700" letter-spacing="-0.8">Premium</text>
  </g>
</svg>`.trim();

function patchLogoElements() {
    const logos = document.querySelectorAll('ytlr-logo-entity');
    for (let i = 0; i < logos.length; i++) {
        const el = logos[i];
        if (el.getAttribute('data-ytp-premium-logo') === '1') continue;
        // Skip if YouTube natively rendered a Premium logo already
        const aria = (el.getAttribute('aria-label') || el.textContent || '').toLowerCase();
        if (aria.indexOf('premium') !== -1) {
            el.setAttribute('data-ytp-premium-logo', '1');
            continue;
        }
        el.setAttribute('data-ytp-premium-logo', '1');
        el.innerHTML = PREMIUM_WORDMARK_SVG;
        el.style.display = 'inline-flex';
        el.style.alignItems = 'center';
    }
}

function initPremiumLogo() {
    patchLogoElements();
    const observer = new MutationObserver(() => {
        patchLogoElements();
    });
    const startObserve = () => {
        if (document.body) {
            observer.observe(document.body, { childList: true, subtree: true });
            patchLogoElements();
        } else {
            setTimeout(startObserve, 200);
        }
    };
    startObserve();
}

initPremiumLogo();
