Object.defineProperty(document, 'visibilityState', { get: () => 'visible' });
Object.defineProperty(document, 'hidden', { get: () => false });
const originalRAF = window.requestAnimationFrame;
window.requestAnimationFrame = function(cb) {
    return setTimeout(cb, 16); // Falls back to setTimeout which runs at 1fps in background instead of 0fps
};
