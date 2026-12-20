
// ==================================================================================
// FAST MOTION — vHealth's own animations (sliding panels, fading lists, dialogs) slow every
// report switch. The site already supports the "reduced motion" accessibility setting, so it
// is switched on here: page code asking matchMedia('(prefers-reduced-motion: reduce)') gets
// "yes", and the site's animation timings are set to almost zero.
// ==================================================================================
(function miasFastMotion() {
    if (location.hostname !== 'vhealth.saveetha.com' || window.__miasFastMotion) return;
    window.__miasFastMotion = true;
    try {
        const orig = window.matchMedia && window.matchMedia.bind(window);
        if (orig) {
            window.matchMedia = function (q) {
                const text = String(q || '');
                if (/prefers-reduced-motion/i.test(text)) {
                    const reduce = /reduce/i.test(text) && !/no-preference/i.test(text);
                    const real = orig(q);
                    return {
                        matches: reduce, media: real.media, onchange: null,
                        addListener() {}, removeListener() {},
                        addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; }
                    };
                }
                return orig(q);
            };
        }
    } catch (e) {}
    const css = ':root{--motion-duration-fast:1ms !important;--motion-duration-base:1ms !important;--motion-duration-slow:1ms !important;--motion-duration-slower:1ms !important}' +
        'html:not(#x) *,html:not(#x) *::before,html:not(#x) *::after{transition-duration:1ms !important;transition-delay:0s !important;animation-duration:1ms !important;animation-delay:0s !important;animation-iteration-count:1 !important;scroll-behavior:auto !important}';
    function add() {
        if (document.getElementById('mias-fast-motion')) return;
        const st = document.createElement('style');
        st.id = 'mias-fast-motion';
        st.textContent = css;
        (document.head || document.documentElement).appendChild(st);
    }
    add();
    document.addEventListener('DOMContentLoaded', add);
})();
