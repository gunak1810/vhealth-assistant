/**
 * MIAS AI Bridge - Runs in the page's MAIN world where window.ai is accessible.
 * Communicates with the content script via custom DOM events.
 */
(function() {
    window.addEventListener('mias-ai-request', async function(e) {
        const { id, prompt, systemPrompt } = e.detail;
        try {
            if (!window.ai || !window.ai.languageModel) {
                throw new Error("Gemini Nano not available. Enable chrome://flags/#prompt-api-for-gemini-nano and check chrome://components");
            }
            const session = await window.ai.languageModel.create({
                systemPrompt: systemPrompt || "You are a concise assistant."
            });
            const result = await session.prompt(prompt);
            session.destroy();
            window.dispatchEvent(new CustomEvent('mias-ai-response', {
                detail: { id: id, success: true, response: result.trim() }
            }));
        } catch (err) {
            window.dispatchEvent(new CustomEvent('mias-ai-response', {
                detail: { id: id, success: false, error: err.message }
            }));
        }
    });
    console.log("🤖 MIAS AI Bridge loaded in page context.");
})();
