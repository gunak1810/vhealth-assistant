window.alert = function () { console.log("🤖 Alert popup was automatically suppressed."); };
window.confirm = function () { console.log("🤖 Confirm popup was automatically accepted."); return true; };
window.prompt = function () { console.log("🤖 Prompt popup was automatically dismissed."); return null; };
console.log("✅ Console popup overrides injected successfully from external source.");
