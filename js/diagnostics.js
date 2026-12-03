window.__steps = [];
window.__t0 = Date.now();
function step(msg) {
  window.__steps.push(
    ((Date.now() - window.__t0) / 1000).toFixed(1) + "s  " + msg,
  );
  if (window.diary) diary(msg);
  var l = document.querySelector("#app .loading");
  if (l) l.textContent = msg;
}
function showDiag(title) {
  var el = document.getElementById("diag");
  el.style.display = "block";
  el.textContent =
    title +
    "\n\nSteps so far:\n" +
    window.__steps.join("\n") +
    "\n\nApp version: " +
    (window.APP_VERSION || "?") +
    "\nScreen: " +
    window.innerWidth +
    "×" +
    window.innerHeight +
    "\nBrowser: " +
    navigator.userAgent;
}
window.addEventListener("error", function (e) {
  if (
    e.message === "ResizeObserver loop completed with undelivered notifications." ||
    e.message === "ResizeObserver loop limit exceeded"
  ) return;

  showDiag(
    "Error: " +
      (e.message || e.type) +
      (e.lineno ? " (line " + e.lineno + ")" : ""),
  );
});
window.addEventListener("unhandledrejection", function (e) {
  showDiag("Error: " + ((e.reason && e.reason.message) || e.reason));
});
step("Page loaded, starting app…");
// Large multi-level programme boards may require several API pages.
// Reserve the diagnostic panel for unusually slow loads, not routine work.
setTimeout(function () {
  if (!window.__appReady) {
    if (window.diary) diary("STILL LOADING after 45s");
    showDiag("Loading is taking longer than expected (45 seconds).");
  }
}, 45000);
