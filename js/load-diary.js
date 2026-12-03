/* Load diary: kept on this device so a later successful load can show what happened on failed ones */
(function () {
  var KEY = "myweek_load_diary",
    MAX = 120,
    sid = Math.random().toString(36).slice(2, 7),
    t0 = Date.now();
  function read() {
    try {
      return JSON.parse(localStorage.getItem(KEY) || "[]");
    } catch (e) {
      return [];
    }
  }
  function write(a) {
    try {
      localStorage.setItem(KEY, JSON.stringify(a.slice(-MAX)));
    } catch (e) {}
  }
  window.diary = function (ev) {
    var a = read();
    a.push({
      s: sid,
      at: new Date().toISOString(),
      ms: Date.now() - t0,
      ev: String(ev).slice(0, 200),
    });
    write(a);
  };
  window.diaryRead = read;
  window.diaryClear = function () {
    write([]);
  };
  window.diarySession = sid;
  var q = location.search
    ? location.search
        .slice(1)
        .split("&")
        .map(function (p) {
          return p.split("=")[0];
        })
        .join(",")
    : "none";
  diary(
    "OPEN · " +
      innerWidth +
      "x" +
      innerHeight +
      " · " +
      document.visibilityState +
      " · in frame: " +
      (window.top !== window) +
      " · url params: " +
      q +
      " · " +
      navigator.userAgent.replace(/^Mozilla\/5\.0 /, "").slice(0, 110),
  );
  document.addEventListener("DOMContentLoaded", function () {
    diary("page parsed");
  });
  window.addEventListener("load", function () {
    diary("page fully loaded · " + innerWidth + "x" + innerHeight);
  });
  document.addEventListener("visibilitychange", function () {
    diary("visibility: " + document.visibilityState);
  });
  window.addEventListener("pageshow", function (e) {
    if (e.persisted) diary("restored from back/forward cache");
  });
  var lastSize = innerWidth + "x" + innerHeight;
  window.addEventListener("resize", function () {
    var n = innerWidth + "x" + innerHeight;
    if (n !== lastSize) {
      lastSize = n;
      diary("resized to " + n);
    }
  });
  window.addEventListener("error", function (e) {
    diary("ERROR " + (e.message || e.type));
  });
  function sizeMode() {
    document.documentElement.classList.toggle(
      "compact",
      window.innerHeight > 0 && window.innerHeight < 600,
    );
  }
  sizeMode();
  window.addEventListener("resize", sizeMode);
})();
