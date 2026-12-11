/* =====================================================================
   SETTINGS
   Column lookup: the app first looks for the column ID. If that ID is
   not on this board (e.g. a board not made from the template), it falls
   back to the column name. Leave an ID empty ('') to match by name only.
   Open "Board setup check" at the bottom of the app to see what matched
   and copy the IDs into this list once your template is final.
   ===================================================================== */
var CONFIG = {
  columns: {
    actual: {
      id: "numeric_mm85vp3d",
      title: "Actual %",
      types: ["numbers"],
      required: true,
      label: "Actual %",
    },
    timeline: {
      id: "",
      title: "Timeline",
      types: ["timeline"],
      required: true,
      label: "Timeline",
    },
    // Latest Baseline: filled by the planner's import (MS Project baseline, or the task dates on first import).
    // monday's own "Baseline of Timeline (…)" snapshot columns are no longer used.
    baseline: {
      id: "5103953529__timerange_mm8b45mv",
      title: "Latest Baseline",
      types: ["timeline"],
      required: false,
      label: "Latest Baseline",
    },
    owner: {
      id: "",
      title: "Owner",
      types: ["people"],
      required: true,
      label: "Owner",
    },
    status: {
      id: "",
      title: "Status",
      types: ["status"],
      required: true,
      label: "Status",
    },
    // Long text column the app appends supervisors' comments to. The Sunday snapshot copies it to the
    // Programme Progress History board and then clears it. Optional: without it the comment box is hidden.
    comments: {
      id: "",
      title: "Comments this week",
      types: ["long_text"],
      required: false,
      label: "Comments this week",
    },
    // Date column stamped with the date and time whenever this person saves the task
    // (a new Actual % or a comment). n8n's Friday reminder reads it. Optional: boards
    // without it still work, they just aren't stamped.
    actualStamp: {
      id: "5103953529__date_mm9j2wh8",
      title: "Actual % Timestamp",
      types: ["date"],
      required: false,
      label: "Actual % Timestamp",
    },
  },
  commentMaxLength: 500, // longest single comment a supervisor can type
  commentColumnLimit: 2000, // most text the Comments this week column will hold (monday's long text limit)
  // tasks = the lowest rows (nothing under them) with an Install / Installation / Installations row anywhere above
  // (see isInstall); progress rolls up to every row from the task's parent up to the highest of those Install rows
  planSource: "timeline", // Use the live programme Timeline for operational planned progress; baseline remains a separate reference.
  statusLabels: {
    notStarted: "Not started",
    working: "Working on it",
    done: "Done",
  },
  apiVersion: "2026-07", // fixed to match the n8n workflows (handover doc Section 9.1)
  testToday: null, // e.g. '2026-10-15' to pretend it's another day while testing
  showSetupCheck: false, // true = show the "Board setup check" panel at the bottom (for testing new boards)
};

/* ===================================================================== */
window.APP_VERSION = "2026-11-29a";
if (!window.mondaySdk) {
  step("monday SDK missing");
  throw new Error("monday SDK did not load");
}
var monday = window.mondaySdk();
// Error monitoring lives in js/monitoring.js (loaded first in the page head).
// If that file ever fails to load, these do-nothing stand-ins keep the app working.
var AM = window.AppMonitoring || {
  attach: function () {},
  reportApiFailure: function (e) { return e; },
  reportLoadFailure: function () {},
  report: function () {},
};
AM.attach(monday);
step("Connecting to monday…");
if (CONFIG.apiVersion) monday.setApiVersion(CONFIG.apiVersion);

var S = {
  boardIds: [],
  boards: [],
  instanceType: null,
  me: null,
  items: {},
  tasks: [],
  parents: {},
  people: {},
  saved: {},
  edits: {},
  notes: {},
  noteOpen: {},
  expanded: {},
  focusId: null,
  tab: "week",
  search: "",
  focusTab: false,
  saving: false,
  saveError: null,
  toast: null,
  dialog: false,
  loaded: false,
  fatal: null,
};

/* ---------- small helpers ---------- */
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
    return {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[c];
  });
}
function norm(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
function $(sel, root) {
  return (root || document).querySelector(sel);
}
function live(msg) {
  $("#live").textContent = msg;
}
function clamp(v) {
  return Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
}

/* ---------- dates (all handled as UTC midnight to avoid timezone drift) ---------- */
var DAY = 86400000;
var MON = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
var DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function d(s) {
  if (!s) return null;
  var p = String(s).slice(0, 10).split("-").map(Number);
  if (p.length < 3 || !p[0]) return null;
  return new Date(Date.UTC(p[0], p[1] - 1, p[2]));
}
// ---- Programme working calendar (identical code in the Programme Planner, My week and the weekly snapshot) ----
// The project board's description carries one line, written by the planner's import (or typed by hand):
//   Working calendar (from MS Project): Mon–Sat · non-working 21 Dec 2026 – 3 Jan 2027; 6 Apr 2027 · working 28 Dec 2026
// With it, working days follow the programme's MS Project calendar; without it every tool counts Monday–Friday.
const CAL_DAY = 86400000;
const CAL_MON = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const CAL_WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function calDayNum(y, m, d) {
  return Math.round(Date.UTC(y, m, d) / CAL_DAY);
} // whole days since 1 Jan 1970
function calWeekday(dn) {
  return ((dn % 7) + 7 + 4) % 7;
} // 1 Jan 1970 was a Thursday
function calParseDate(s) {
  s = String(s || "").trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return calDayNum(+m[1], +m[2] - 1, +m[3]);
  m = s.match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+'?(\d{2,4})$/);
  if (!m) return null;
  const mo = CAL_MON.indexOf(m[2].toLowerCase());
  if (mo < 0) return null;
  let y = +m[3];
  if (y < 100) y += 2000;
  return calDayNum(y, mo, +m[1]);
}
function calParseRanges(s) {
  const out = [];
  String(s || "")
    .split(/[;,]/)
    .forEach((piece) => {
      const ends = piece.trim().split(/\s+(?:[–—-]|to)\s+/i);
      const a = calParseDate(ends[0]),
        b = ends.length > 1 ? calParseDate(ends[1]) : a;
      if (a != null && b != null)
        out.push([Math.min(a, b), Math.max(a, b)]);
    });
  return out;
}
function makeWorkingCalendar(days, off, on) {
  const START = calDayNum(2015, 0, 1),
    END = calDayNum(2045, 11, 31);
  const work = new Uint8Array(END - START + 1);
  for (let dn = START; dn <= END; dn++)
    work[dn - START] = days[calWeekday(dn)] ? 1 : 0;
  const mark = (ranges, v) =>
    ranges.forEach(([a, b]) => {
      for (let dn = Math.max(a, START); dn <= Math.min(b, END); dn++)
        work[dn - START] = v;
    });
  mark(off, 0);
  mark(on, 1); // extra working days win
  const cum = new Int32Array(work.length + 1);
  for (let i = 0; i < work.length; i++) cum[i + 1] = cum[i] + work[i];
  const isWork = (dn) =>
    dn < START || dn > END
      ? !!days[calWeekday(dn)]
      : work[dn - START] === 1;
  return {
    days,
    off,
    on,
    isWork,
    count(a, b) {
      // working days from a to b, both included
      if (b < a) return 0;
      if (a >= START && b <= END)
        return cum[b - START + 1] - cum[a - START];
      let n = 0;
      for (let dn = a; dn <= b; dn++) if (isWork(dn)) n++;
      return n;
    },
  };
}
function parseWorkingCalendar(text) {
  const lines = String(text || "").split(/\r?\n/);
  const at = lines.findIndex((l) =>
    /working calendar\s*\(from ms project\)\s*:/i.test(l),
  );
  if (at < 0) return null;
  // the line may have been broken by hand: follow it while it clearly continues
  let body = lines[at].replace(
    /^.*?working calendar\s*\(from ms project\)\s*:\s*/i,
    "",
  );
  for (let k = at + 1; k < lines.length; k++) {
    const next = lines[k].trim();
    if (!next) break;
    if (
      /[-–—·•|;,]\s*$/.test(body) ||
      /^(non|working|\d|[·•|;,])/i.test(next)
    )
      body += " " + next;
    else break;
  }
  const parts = body.split(/\s*[·•|]\s*/);
  const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  const days = [false, false, false, false, false, false, false];
  const dp = (parts.shift() || "").toLowerCase();
  const rng = dp.match(
    /^(sun|mon|tue|wed|thu|fri|sat)[a-z]*\s*[–—-]\s*(sun|mon|tue|wed|thu|fri|sat)/,
  );
  if (rng) {
    for (let i = DAYS[rng[1]], g = 0; g < 7; i = (i + 1) % 7, g++) {
      days[i] = true;
      if (i === DAYS[rng[2]]) break;
    }
  } else
    (dp.match(/sun|mon|tue|wed|thu|fri|sat/g) || []).forEach((k) => {
      days[DAYS[k]] = true;
    });
  if (!days.some(Boolean)) return null;
  const off = [],
    on = [];
  parts.forEach((p) => {
    const mm = p.match(/^(non[\s-]*working|working)\s+(.*)$/i);
    if (!mm) return;
    (/^non/i.test(mm[1]) ? off : on).push(...calParseRanges(mm[2]));
  });
  return makeWorkingCalendar(days, off, on);
}
function calFmtDate(dn) {
  const d = new Date(dn * CAL_DAY);
  return (
    d.getUTCDate() +
    " " +
    CAL_MON[d.getUTCMonth()][0].toUpperCase() +
    CAL_MON[d.getUTCMonth()].slice(1) +
    " " +
    d.getUTCFullYear()
  );
}
function formatWorkingCalendar(days, off, on) {
  const order = [1, 2, 3, 4, 5, 6, 0],
    idx = order.filter((i) => days[i]);
  const first = order.indexOf(idx[0]),
    last = order.indexOf(idx[idx.length - 1]);
  const contiguous = idx.length > 1 && last - first + 1 === idx.length;
  const dayText = contiguous
    ? `${CAL_WD[idx[0]]}–${CAL_WD[idx[idx.length - 1]]}`
    : idx.map((i) => CAL_WD[i]).join(", ");
  const merge = (rs) =>
    rs
      .slice()
      .sort((a, b) => a[0] - b[0])
      .reduce((acc, r) => {
        const l = acc[acc.length - 1];
        if (l && r[0] <= l[1] + 1) l[1] = Math.max(l[1], r[1]);
        else acc.push(r.slice());
        return acc;
      }, []);
  const fmt = (rs) =>
    merge(rs)
      .map(([a, b]) =>
        a === b ? calFmtDate(a) : `${calFmtDate(a)} – ${calFmtDate(b)}`,
      )
      .join("; ");
  let line = `Working calendar (from MS Project): ${dayText}`;
  if (off.length) line += ` · non-working ${fmt(off)}`;
  if (on.length) line += ` · working ${fmt(on)}`;
  return line;
}
// ---- end of shared calendar code ----

function todayUTC() {
  if (CONFIG.testToday) return d(CONFIG.testToday);
  var n = new Date();
  return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()));
}
function addDays(dt, n) {
  return new Date(dt.getTime() + n * DAY);
}
// working days from a to b (both included): the programme's MS Project calendar when the board has one, otherwise Mon–Fri
function workdays(a, b, cal) {
  if (cal)
    return cal.count(
      Math.round(a.getTime() / DAY),
      Math.round(b.getTime() / DAY),
    );
  var n = 0;
  for (var t = a.getTime(); t <= b.getTime(); t += DAY) {
    var w = new Date(t).getUTCDay();
    if (w >= 1 && w <= 5) n++;
  }
  return n;
}
function plannedPct(start, end, today, cal) {
  if (today < start) return 0;
  if (today > end) return 100;
  var total = workdays(start, end, cal);
  if (!total) return 100;
  return Math.round((workdays(start, today, cal) / total) * 100);
}
function fmtDay(dt) {
  return (
    DOW[dt.getUTCDay()] +
    " " +
    dt.getUTCDate() +
    " " +
    MON[dt.getUTCMonth()]
  );
}
function fmtRange(a, b) {
  if (a.getTime() === b.getTime())
    return a.getUTCDate() + " " + MON[a.getUTCMonth()];
  if (a.getUTCMonth() === b.getUTCMonth())
    return (
      a.getUTCDate() + " – " + b.getUTCDate() + " " + MON[b.getUTCMonth()]
    );
  return (
    a.getUTCDate() +
    " " +
    MON[a.getUTCMonth()] +
    " – " +
    b.getUTCDate() +
    " " +
    MON[b.getUTCMonth()]
  );
}
function isoWeek(dt) {
  var t = new Date(dt.getTime());
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7) + 3);
  var jan4 = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  return (
    1 +
    Math.round(((t - jan4) / DAY - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7)
  );
}

/* ---------- monday API ---------- */
function api(query, variables) {
  return monday
    .api(query, { variables: variables || {} })
    .then(function (res) {
      if (!res)
        throw new Error(
          "monday sent back an empty reply to a data request.",
        );
      if (res && res.errors && res.errors.length)
        throw new Error(
          res.errors
            .map(function (e) {
              return e.message;
            })
            .join("; "),
        );
      if (res && res.error_message) throw new Error(res.error_message);
      return res.data;
    })
    .catch(function (err) {
      throw AM.reportApiFailure(err); // reports once and flags the error so showFatal doesn't repeat it
    });
}
function validContext(c) {
  return (
    !!c &&
    !!(
      c.instanceType ||
      c.boardId ||
      (c.boardIds && c.boardIds.length) ||
      c.user
    )
  );
}
function getContext() {
  // Ask monday for context every 2s for up to 20s; mobile can be slow to answer on a cold start
  return new Promise(function (resolve, reject) {
    var done = false,
      tries = 0;
    function attempt() {
      if (done) return;
      tries++;
      if (tries > 1) step("Waiting for monday (attempt " + tries + ")…");
      monday.get("context").then(
        function (r) {
          var c = r && r.data;
          if (!done && validContext(c)) {
            done = true;
            clearInterval(timer);
            resolve(c);
          }
        },
        function () {},
      );
    }
    var timer = setInterval(function () {
      if (tries >= 10) {
        clearInterval(timer);
        if (!done) {
          done = true;
          reject(new Error("NO_MONDAY"));
        }
        return;
      }
      attempt();
    }, 2000);
    attempt();
  });
}

/* ---------- column lookup: ID first, then name (done separately for every board) ---------- */
function readLabels(col) {
  var raw = col.settings != null ? col.settings : col.settings_str;
  if (raw == null) return null;
  try {
    if (typeof raw === "string") raw = JSON.parse(raw);
  } catch (e) {
    return null;
  }
  if (!raw || !raw.labels) return null;
  var out = [],
    L = raw.labels;
  (Array.isArray(L)
    ? L
    : Object.keys(L).map(function (k) {
        return L[k];
      })
  ).forEach(function (l) {
    var name = typeof l === "string" ? l : l && (l.label || l.name);
    if (name) out.push(name);
  });
  return out;
}
function resolveColumns(bc, columns) {
  bc.cols = {};
  bc.problems = [];
  Object.keys(CONFIG.columns).forEach(function (key) {
    var spec = CONFIG.columns[key];
    var col = null,
      how = null;
    if (spec.id) {
      col = columns.filter(function (c) {
        return c.id === spec.id;
      })[0];
      if (col) how = "ID";
    }
    if (!col && spec.prefix) {
      // e.g. "Baseline of Timeline (13 Oct '26)": match the start of the name, then take the most recent
      var cands = columns.filter(function (c) {
        return norm(c.title).indexOf(norm(spec.title)) === 0;
      });
      if (cands.length) {
        var best = null,
          bestDate = null;
        cands.forEach(function (c, i) {
          var dt = baselineDate(c.title);
          if (
            !best ||
            (dt && (!bestDate || dt >= bestDate)) ||
            (!dt && !bestDate)
          ) {
            best = c;
            bestDate = dt || bestDate;
          }
        });
        col = best;
        how =
          "name" +
          (cands.length > 1 ? ", most recent of " + cands.length : "");
      }
    }
    if (!col) {
      var byName = columns.filter(function (c) {
        return norm(c.title) === norm(spec.title);
      });
      col =
        byName.filter(function (c) {
          return spec.types.indexOf(c.type) >= 0;
        })[0] || byName[0];
      if (col) how = "name";
    }
    if (!col) {
      if (spec.required)
        bc.problems.push(
          "Can\u2019t find the " +
            spec.label +
            " column. Looked for " +
            (spec.id ? "ID \u201c" + spec.id + "\u201d and " : "") +
            "a column named \u201c" +
            spec.title +
            "\u201d.",
        );
      return;
    }
    if (spec.types.indexOf(col.type) < 0 && !spec.anyType) {
      if (spec.required)
        bc.problems.push(
          "The column \u201c" +
            col.title +
            "\u201d is a " +
            col.type +
            " column, but " +
            spec.label +
            " needs to be a " +
            spec.types.join(" or ") +
            " column.",
        );
      return;
    }
    var fn =
      col.capabilities && col.capabilities.calculated
        ? col.capabilities.calculated.function
        : null;
    bc.cols[key] = {
      id: col.id,
      title: col.title,
      type: col.type,
      how: how,
      rollup: fn,
      labels: col.type === "status" ? readLabels(col) : null,
    };
  });
}
function baselineDate(title) {
  // reads the date monday adds to a baseline's name, e.g. "(13 Oct '26)"
  var m = String(title).match(
    /\((\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+'?(\d{2,4})\)/,
  );
  if (!m) return null;
  var mon = MON.map(function (x) {
    return x.toLowerCase();
  }).indexOf(m[2].toLowerCase());
  if (mon < 0) return null;
  var y = Number(m[3]);
  if (y < 100) y += 2000;
  return new Date(Date.UTC(y, mon, Number(m[1])));
}
function rollupOff(bc, key) {
  var c = bc.cols[key];
  return !!c && (!c.rollup || c.rollup === "NONE");
}
function labelOk(bc, name) {
  var c = bc.cols.status;
  return !!c && (!c.labels || c.labels.indexOf(name) >= 0);
}
function okBoards() {
  return S.boards.filter(function (b) {
    return !b.problems.length;
  });
}

/* ---------- loading ---------- */
var COLUMN_QUERIES = [
  "id title type settings capabilities { calculated { function } }",
  "id title type settings_str capabilities { calculated { function } }",
  "id title type",
];
function loadBoardMeta(ids) {
  var tries = COLUMN_QUERIES.slice();
  function next(lastErr) {
    if (!tries.length) return Promise.reject(lastErr);
    var fields = tries.shift();
    return api(
      "query ($b: [ID!]) { boards(ids: $b, hierarchy_types: [classic, multi_level]) { id name hierarchy_type description columns { " +
        fields +
        " } } }",
      { b: ids },
    )
      .catch(function () {
        return api(
          "query ($b: [ID!]) { boards(ids: $b) { id name description columns { " +
            fields +
            " } } }",
          { b: ids },
        );
      })
      .catch(next);
  }
  return next(null).then(function (data) {
    return (data && data.boards) || [];
  });
}

var ITEM_FIELDS =
  "id name parent_item { id } column_values(ids: $c, capabilities: [CALCULATED]) { id text value ... on NumbersValue { number } ... on TimelineValue { from to } ... on PeopleValue { persons_and_teams { id kind } } }";
var ITEM_FIELDS_PLAIN = ITEM_FIELDS.replace(
  ", capabilities: [CALCULATED]",
  "",
);
var isInstall = function (it) {
  var name = norm(it.name).replace(/[^a-z0-9]/g, "");

  // Recognised department names
  var validNames = [
    "install",
    "installs",
    "installation",
    "installations",
    "siteinstallation",
    "siteinstallations",
  ];

  // Exact or normalised match
  if (validNames.indexOf(name) >= 0) return true;

  // Avoid classifying unrelated programme activities
  if (name.length < 5 || name.length > 18) return false;
  if (!name.startsWith("inst")) return false;

  // Calculate spelling similarity
  function distance(a, b) {
    var prev = Array.from({ length: b.length + 1 }, function (_, i) {
      return i;
    });

    for (var i = 1; i <= a.length; i++) {
      var curr = [i];

      for (var j = 1; j <= b.length; j++) {
        curr[j] = Math.min(
          curr[j - 1] + 1,
          prev[j] + 1,
          prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
      }

      prev = curr;
    }

    return prev[b.length];
  }

  var closest = Math.min.apply(
    null,
    validNames.map(function (valid) {
      return distance(name, valid);
    }),
  );

  // Accept small spelling mistakes
  if (closest <= 1) {
    console.info(
      "[My Week] Installation name variation recognised:",
      it.name,
    );
    return true;
  }

  // Flag ambiguous names for review
  if (closest === 2) {
    console.warn(
      "[My Week] Possible installation department:",
      it.name,
      "— requires review",
    );
  }

  return false;
};
function loadItems(bc) {
  var start = performance.now();
  var colIds = [
    ...new Set(
      Object.keys(bc.cols).map(function (k) {
        return bc.cols[k].id;
      }),
    ),
  ];

  var all = [];
  var batchSize = 20;
  // Fallback path only (used when the fast save retrieval fails). Keep it
  // to the same 4-request limit as the rest of the app so it doesn't add
  // to throttling at the moment the API is most likely to be busy.
  var workerCount = 4;

  // Stage 1: Retrieve the lightweight hierarchy.
  function firstPage() {
    return api(
      `
      query ($b: [ID!]) {
        boards(ids: $b) {
          items_page(
            limit: 500
            hierarchy_scope_config: "allItems"
          ) {
            cursor
            items {
              id
              name
              parent_item { id }
            }
          }
        }
      }
    `,
      { b: [bc.id] },
    ).then(function (data) {
      return data.boards[0].items_page;
    });
  }

  function more(cursor) {
    if (!cursor) return Promise.resolve();

    return api(
      `
      query ($cursor: String!) {
        next_items_page(limit: 500, cursor: $cursor) {
          cursor
          items {
            id
            name
            parent_item { id }
          }
        }
      }
    `,
      { cursor: cursor },
    ).then(function (data) {
      var page = data.next_items_page;
      all.push.apply(all, page.items);
      return more(page.cursor);
    });
  }

  // Stage 2: Retrieve column values concurrently.
  function loadDetails() {
    // Build the programme hierarchy lookup
    var byId = new Map();
    var hasChildren = new Set();
    var requiredIds = new Set();

    all.forEach(function (it) {
      byId.set(String(it.id), it);

      if (it.parent_item) {
        hasChildren.add(String(it.parent_item.id));
      }
    });

    // Identify installation activities and their roll-up parents
    all.forEach(function (it) {
      var id = String(it.id);

      // Preserve the leaf-level reporting rule
      if (hasChildren.has(id)) return;

      var chain = [];
      var parent = it.parent_item
        ? byId.get(String(it.parent_item.id))
        : null;

      var depth = 0;

      while (parent && depth++ < 12) {
        chain.push(parent);

        parent = parent.parent_item
          ? byId.get(String(parent.parent_item.id))
          : null;
      }

      // Find the highest recognised installation ancestor
      var top = -1;

      chain.forEach(function (ancestor, index) {
        if (isInstall(ancestor)) {
          top = index;
        }
      });

      // Exclude activities outside installation departments
      if (top < 0) return;

      // Include the installation activity
      requiredIds.add(id);

      // Include every parent used in progress roll-ups
      chain.slice(0, top + 1).forEach(function (ancestor) {
        requiredIds.add(String(ancestor.id));
      });
    });

    var ids = [...requiredIds];

    step(
      "Identified " +
        ids.length +
        " installation and roll-up records from " +
        all.length +
        " programme items",
    );

    var batches = [];
    for (var i = 0; i < ids.length; i += batchSize) {
      batches.push(ids.slice(i, i + batchSize));
    }

    var next = 0;
    var details = new Map();

    async function worker() {
      while (next < batches.length) {
        var batch = batches[next++];

        var data = await api(
          `
          query ($ids: [ID!], $cols: [String!]) {
            items(ids: $ids) {
              id
              column_values(
                ids: $cols
                capabilities: [CALCULATED]
              ) {
                id
                text
                value
                ... on NumbersValue { number }
                ... on TimelineValue { from to }
                ... on PeopleValue {
                  persons_and_teams { id kind }
                }
              }
            }
          }
        `,
          {
            ids: batch,
            cols: colIds,
          },
        );

        var rows = data.items || [];
        var expected = new Set(batch);

        rows.forEach(function (it) {
          var id = String(it.id);

          if (!expected.has(id)) {
            throw new Error("Unexpected item returned: " + id);
          }

          if (details.has(id)) {
            throw new Error("Duplicate item returned: " + id);
          }

          details.set(id, it.column_values || []);
        });
      }
    }

    return Promise.all(
      Array.from(
        { length: Math.min(workerCount, batches.length) },
        function () {
          return worker();
        },
      ),
    ).then(function () {
      var missing = ids.filter(function (id) {
        return !details.has(id);
      });

      if (missing.length) {
        throw new Error(
          "Incomplete programme retrieval: " +
            missing.length +
            " items missing",
        );
      }

      all.forEach(function (it) {
        var id = String(it.id);

        // Installation activities and relevant parents receive
        // complete column values.
        // Other programme items retain their hierarchy information.
        it.column_values = details.get(id) || [];
      });
      step(
        "Loaded " +
          all.length +
          " hierarchy items and " +
          ids.length +
          " detailed installation records in " +
          ((performance.now() - start) / 1000).toFixed(2) +
          "s",
      );
    });
  }

  return firstPage()
    .then(function (page) {
      all.push.apply(all, page.items);
      return more(page.cursor);
    })
    .then(function () {
      var ids = new Set(
        all.map(function (it) {
          return String(it.id);
        }),
      );

      if (ids.size !== all.length) {
        throw new Error("Duplicate programme IDs detected");
      }

      step(
        "Hierarchy loaded: " +
          all.length +
          " items. Retrieving column values…",
      );

      return loadDetails();
    })
    .then(function () {
      all.forEach(function (it) {
        it.__b = bc;
      });

      return all;
    });
}
// Limit simultaneous monday API reads to avoid flooding larger boards.
// The result for each batch is validated by its caller before display.
async function runLimitedBatches(batches, concurrency, visit) {
  var next = 0;
  await Promise.all(
    Array.from(
      { length: Math.min(concurrency, batches.length) },
      async function () {
        while (next < batches.length) {
          var index = next++;
          await visit(batches[index], index);
        }
      },
    ),
  );
}

// Fast initial load: retrieve only the current user's assignments
// and the ancestors needed to identify installation activities.
async function loadMyItems() {
  var started = performance.now();
  var results = [];

  for (var bc of okBoards()) {
    var ownerColumn = bc.cols.owner && bc.cols.owner.id;

    if (!ownerColumn) {
      throw new Error("Owner column is missing from " + bc.name);
    }

    var colIds = [
      ...new Set(
        Object.keys(bc.cols).map(function (key) {
          return bc.cols[key].id;
        }),
      ),
    ];

    var assigned = [];
    var cursor = null;
    // Fetch progress, dates, owners and comments with assignment pages.
    // Retain the original detail retrieval as a compatibility fallback.
    var inlineDetails = true;
    var inlineFields = `
            column_values(ids: $cols, capabilities: [CALCULATED]) {
              id text value
              ... on NumbersValue { number }
              ... on TimelineValue { from to }
              ... on PeopleValue { persons_and_teams { id kind } }
            }
          `;
    step("Finding your assigned tasks and progress on " + bc.name + "…");

    while (true) {
      var data;
      var first = !cursor;
      var query = first
        ? `query ($board: ID!, $column: String!, $user: String!, $cols: [String!]) {
                   items_page_by_column_values(
                     board_id: $board
                     limit: 500
                     hierarchy_scope_config: "allItems"
                     columns: [{ column_id: $column, column_values: [$user] }]
                   ) {
                     cursor
                     items { id name parent_item { id } subitems { id }
                       ${inlineDetails ? inlineFields : ""}
                     }
                   }
                 }`
        : `query ($cursor: String!${inlineDetails ? ", $cols: [String!]" : ""}) {
                   next_items_page(limit: 500, cursor: $cursor) {
                     cursor
                     items { id name parent_item { id } subitems { id }
                       ${inlineDetails ? inlineFields : ""}
                     }
                   }
                 }`;
      // In fallback mode the first-page query must not declare an unused variable.
      if (first && !inlineDetails)
        query = query.replace(", $cols: [String!]", "");
      var variables = first
        ? { board: bc.id, column: ownerColumn, user: String(S.me.id) }
        : { cursor: cursor };
      if (inlineDetails) variables.cols = colIds;
      try {
        data = await api(query, variables);
      } catch (e) {
        if (!inlineDetails) throw e;
        // If a board/API configuration cannot retrieve values inline,
        // restart pagination using the original, proven two-step path.
        console.warn(
          "[My Week] Inline columns unavailable; using standard loading",
          e,
        );
        inlineDetails = false;
        assigned = [];
        cursor = null;
        step("Using compatible assignment loading for " + bc.name + "…");
        continue;
      }
      var page = first
        ? data.items_page_by_column_values
        : data.next_items_page;
      if (!page) throw new Error("Assigned-task query returned no page");
      assigned.push.apply(assigned, page.items || []);
      cursor = page.cursor;
      step(
        "Found " +
          assigned.length +
          " assigned tasks on " +
          bc.name +
          (cursor ? "; reading next page…" : "; resolving hierarchy…"),
      );
      if (!cursor) break;
    }

    if (
      inlineDetails &&
      assigned.some(function (it) {
        return (
          !Array.isArray(it.column_values) ||
          colIds.some(function (id) {
            return !it.column_values.some(function (cv) {
              return cv.id === id;
            });
          })
        );
      })
    ) {
      // Defensively complete any incomplete API projection via the old path.
      inlineDetails = false;
      step("Completing missing task details…");
    }

    var byId = new Map();

    assigned.forEach(function (it) {
      it.__b = bc;
      it.__hasChildren = !!(it.subitems && it.subitems.length);
      byId.set(String(it.id), it);
    });

    // Retrieve ancestors until every hierarchy path is complete.
    var pending = new Set();

    assigned.forEach(function (it) {
      if (it.parent_item) {
        pending.add(String(it.parent_item.id));
      }
    });

    var depth = 0;

    while (pending.size && depth++ < 12) {
      var ids = [...pending].filter(function (id) {
        return !byId.has(id);
      });

      pending.clear();

      if (!ids.length) break;
      step(
        "Resolving hierarchy level " +
          depth +
          " (" +
          ids.length +
          " records)…",
      );

      var ancestorBatches = [];
      for (var i = 0; i < ids.length; i += 20) {
        ancestorBatches.push(ids.slice(i, i + 20));
      }
      await runLimitedBatches(ancestorBatches, 4, async function (batch) {
        var ancestry = await api(
          `
                query ($ids: [ID!]) {
                  items(ids: $ids) {
                    id
                    name
                    parent_item { id }
                  }
                }
                `,
          { ids: batch },
        );

        var rows = ancestry.items || [];

        if (rows.length !== batch.length) {
          throw new Error(
            "Incomplete ancestor retrieval: expected " +
              batch.length +
              ", received " +
              rows.length,
          );
        }

        rows.forEach(function (it) {
          it.__b = bc;
          it.__hasChildren = true;
          it.column_values = [];

          byId.set(String(it.id), it);

          if (it.parent_item && !byId.has(String(it.parent_item.id))) {
            pending.add(String(it.parent_item.id));
          }
        });
      });
    }

    if (pending.size) {
      throw new Error("Installation hierarchy is incomplete");
    }

    // Retrieve complete values for assigned activities only.
    // Small batches preserve the current API contract; four workers
    // avoid a long queue of requests when a user owns hundreds of tasks.
    if (!inlineDetails) {
      var detailBatches = [];
      for (var j = 0; j < assigned.length; j += 20) {
        detailBatches.push(assigned.slice(j, j + 20));
      }
      var detailedCount = 0;
      step(
        "Reading progress and dates for " + assigned.length + " tasks…",
      );
      await runLimitedBatches(
        detailBatches,
        4,
        async function (batchItems) {
          var batchIds = batchItems.map(function (it) {
            return String(it.id);
          });

          var details = await api(
            `
              query ($ids: [ID!], $cols: [String!]) {
                items(ids: $ids) {
                  id
                  column_values(
                    ids: $cols
                    capabilities: [CALCULATED]
                  ) {
                    id
                    text
                    value
                    ... on NumbersValue { number }
                    ... on TimelineValue { from to }
                    ... on PeopleValue {
                      persons_and_teams { id kind }
                    }
                  }
                }
              }
              `,
            {
              ids: batchIds,
              cols: colIds,
            },
          );

          var detailMap = new Map();

          (details.items || []).forEach(function (it) {
            detailMap.set(String(it.id), it.column_values || []);
          });

          batchItems.forEach(function (it) {
            var id = String(it.id);

            if (!detailMap.has(id)) {
              throw new Error("Missing column details for item " + id);
            }

            it.column_values = detailMap.get(id);
          });
          detailedCount += batchItems.length;
          if (
            detailedCount === assigned.length ||
            detailedCount % 80 < batchItems.length
          ) {
            step(
              "Loaded task details: " +
                detailedCount +
                "/" +
                assigned.length,
            );
          }
        },
      );
    } else {
      step(
        "All " +
          assigned.length +
          " task details included with assignments",
      );
    }

    byId.forEach(function (it) {
      if (!it.column_values) {
        it.column_values = [];
      }

      results.push(it);
    });
  }

  step(
    "Fast load: " +
      results.length +
      " assignment and hierarchy records in " +
      ((performance.now() - started) / 1000).toFixed(2) +
      "s",
  );

  return results;
}

// Cache hierarchy only; progress and other values are always read fresh.
var saveHierarchyCache = new Map();
var saveHierarchyPending = new Map();
// Parent/child links rarely change during a session, so a read is reused
// for 10 minutes. If an edited task (or its Install root) isn't in the
// cached copy, loadSaveItems re-reads it before saving.
var SAVE_HIERARCHY_MAX_AGE = 600000;

window.myWeekHierarchyStatus = function () {
  return [...saveHierarchyCache.entries()].map(function (entry) {
    return {
      boardId: entry[0],
      records: entry[1].items.length,
      ageSeconds: +((Date.now() - entry[1].completedAt) / 1000).toFixed(
        1,
      ),
      refreshing: saveHierarchyPending.has(entry[0]),
    };
  });
};

async function warmSaveHierarchy(bc, forceRefresh) {
  var key = String(bc.id);
  var cached = saveHierarchyCache.get(key);

  // Reuse an existing request instead of starting another.
  if (saveHierarchyPending.has(key)) {
    if (
      !forceRefresh &&
      cached &&
      Date.now() - cached.completedAt < SAVE_HIERARCHY_MAX_AGE
    ) {
      return cached.items;
    }

    return saveHierarchyPending.get(key);
  }

  // Normal saves use the cache when it is sufficiently recent.
  if (
    !forceRefresh &&
    cached &&
    Date.now() - cached.completedAt < SAVE_HIERARCHY_MAX_AGE
  ) {
    return cached.items;
  }

  var promise = (async function () {
    var started = performance.now();
    var items = [];
    var cursor = null;

    do {
      var page;

      if (!cursor) {
        var first = await api(
          `
                query ($board: [ID!]) {
                  boards(ids: $board) {
                    items_page(
                      limit: 500
                      hierarchy_scope_config: "allItems"
                    ) {
                      cursor
                      items {
                        id
                        name
                        parent_item { id }
                      }
                    }
                  }
                }
                `,
          { board: [key] },
        );

        page =
          first.boards && first.boards[0] && first.boards[0].items_page;
      } else {
        var next = await api(
          `
                query ($cursor: String!) {
                  next_items_page(limit: 500, cursor: $cursor) {
                    cursor
                    items {
                      id
                      name
                      parent_item { id }
                    }
                  }
                }
                `,
          { cursor: cursor },
        );

        page = next.next_items_page;
      }

      if (!page || !Array.isArray(page.items)) {
        throw new Error("Incomplete background hierarchy page");
      }

      items.push.apply(items, page.items);
      cursor = page.cursor;
    } while (cursor);

    var unique = new Set(
      items.map(function (it) {
        return String(it.id);
      }),
    );

    if (unique.size !== items.length) {
      throw new Error("Duplicate background hierarchy records");
    }

    var completedAt = Date.now();

    saveHierarchyCache.set(key, {
      completedAt: completedAt,
      items: items,
    });

    step(
      "Background hierarchy ready: " +
        items.length +
        " records in " +
        ((performance.now() - started) / 1000).toFixed(2) +
        "s",
    );

    return items;
  })();

  saveHierarchyPending.set(key, promise);

  try {
    return await promise;
  } finally {
    saveHierarchyPending.delete(key);
  }
}

// Retrieve complete affected branches using cached parent relationships.
async function loadSaveItems(changedIds, notedIds) {
  var started = performance.now();
  var roots = new Map();

  changedIds.forEach(function (id) {
    var task = S.allTasks[id];

    if (!task || !task.rollupIds.length) {
      throw new Error("Cannot identify installation branch for " + id);
    }

    var rootId = String(task.rollupIds[task.rollupIds.length - 1]);

    roots.set(rootId, task.board);
  });

  var all = new Map();

  // Group affected installation roots by board.
  var boardsToRead = new Map();

  roots.forEach(function (bc, rootId) {
    var boardId = String(bc.id);

    if (!boardsToRead.has(boardId)) {
      boardsToRead.set(boardId, {
        board: bc,
        rootIds: new Set(),
      });
    }

    boardsToRead.get(boardId).rootIds.add(String(rootId));
  });

  // Use parent_item relationships rather than subitems.
  var groups = [...boardsToRead.values()];

  var hierarchies = await Promise.all(
    groups.map(function (group) {
      return warmSaveHierarchy(group.board);
    }),
  );
  // A cached hierarchy that is missing an edited task or its root is out
  // of date (e.g. rows added since it was read): read it again once.
  for (var gi = 0; gi < groups.length; gi++) {
    var known = new Set(
      hierarchies[gi].map(function (it) {
        return String(it.id);
      }),
    );
    var needed = [...groups[gi].rootIds].concat(
      changedIds
        .filter(function (id) {
          return (
            S.allTasks[id] && S.allTasks[id].board === groups[gi].board
          );
        })
        .map(String),
    );
    if (
      needed.some(function (id) {
        return !known.has(id);
      })
    ) {
      step("Board structure has changed, re-reading it\u2026");
      hierarchies[gi] = await warmSaveHierarchy(groups[gi].board, true);
    }
  }
  var hierarchyDone = performance.now();

  groups.forEach(function (group, groupIndex) {
    var hierarchy = hierarchies[groupIndex];

    var byId = new Map(
      hierarchy.map(function (it) {
        return [String(it.id), it];
      }),
    );

    // Every affected installation root must exist.
    group.rootIds.forEach(function (rootId) {
      if (!byId.has(rootId)) {
        throw new Error(
          "Installation root missing from hierarchy: " + rootId,
        );
      }
    });

    hierarchy.forEach(function (it) {
      var current = it;
      var depth = 0;
      var belongs = false;
      var visited = new Set();

      while (current && depth++ < 12) {
        var currentId = String(current.id);

        if (visited.has(currentId)) break;
        visited.add(currentId);

        if (group.rootIds.has(currentId)) {
          belongs = true;
          break;
        }

        current = current.parent_item
          ? byId.get(String(current.parent_item.id))
          : null;
      }

      if (belongs) {
        var id = String(it.id);

        if (all.has(id)) {
          throw new Error("Duplicate installation branch record: " + id);
        }

        all.set(id, {
          id: it.id,
          name: it.name,
          parent_item: it.parent_item,
          __b: group.board,
        });
      }
    });
  });
  // Verify each requested activity was retrieved.
  changedIds.forEach(function (id) {
    if (!all.has(String(id))) {
      throw new Error(
        "Edited activity missing from installation branch: " + id,
      );
    }
  });

  // Associate every record with its configured board.
  var records = [...all.values()];

  records.forEach(function (it) {
    var bc = null;
    var current = it;
    var visited = new Set();

    while (current && !visited.has(String(current.id))) {
      var id = String(current.id);
      visited.add(id);

      if (roots.has(id)) {
        bc = roots.get(id);
        break;
      }

      current = current.parent_item
        ? all.get(String(current.parent_item.id))
        : null;
    }

    if (!bc) {
      throw new Error(
        "Cannot identify board for installation record " + it.id,
      );
    }

    it.__b = bc;
  });

  // Read only what the roll-up needs: Actual % and dates for every record
  // in the branch, plus the comments column for tasks with a new comment
  // (so other people's comments are kept). Owner, Status and Baseline are
  // not needed to save. 100 items per request, at most 6 requests at once.
  var noteSet = new Set((notedIds || []).map(String));
  var groups = new Map();

  records.forEach(function (it) {
    it.column_values = [];
    var id = it.__b.id;

    if (!groups.has(id)) {
      groups.set(id, {
        board: it.__b,
        items: [],
      });
    }

    groups.get(id).items.push(it);
  });

  var jobs = [];

  groups.forEach(function (group) {
    var bc = group.board;
    var cols = [bc.cols.actual.id, bc.cols.timeline.id];
    if (CONFIG.planSource === "baseline" && bc.cols.baseline)
      cols.push(bc.cols.baseline.id);

    for (var i = 0; i < group.items.length; i += 100) {
      jobs.push({ items: group.items.slice(i, i + 100), cols: cols });
    }

    if (bc.cols.comments) {
      var noted = group.items.filter(function (it) {
        return noteSet.has(String(it.id));
      });
      for (var j = 0; j < noted.length; j += 100) {
        jobs.push({
          items: noted.slice(j, j + 100),
          cols: [bc.cols.comments.id],
        });
      }
    }
  });

  await runLimitedBatches(jobs, 6, async function (job) {
    var data = await api(
      `
            query ($ids: [ID!], $cols: [String!]) {
              items(ids: $ids, limit: 100) {
                id
                column_values(
                  ids: $cols
                  capabilities: [CALCULATED]
                ) {
                  id
                  text
                  value
                  ... on NumbersValue { number }
                  ... on TimelineValue { from to }
                }
              }
            }
            `,
      {
        ids: job.items.map(function (it) {
          return String(it.id);
        }),
        cols: job.cols,
      },
    );

    var details = new Map(
      (data.items || []).map(function (it) {
        return [String(it.id), it.column_values || []];
      }),
    );

    job.items.forEach(function (it) {
      var id = String(it.id);

      if (!details.has(id)) {
        throw new Error("Missing save details for " + id);
      }

      var values = details.get(id);
      var returnedIds = new Set(
        values.map(function (v) {
          return v.id;
        }),
      );

      if (
        job.cols.some(function (columnId) {
          return !returnedIds.has(columnId);
        })
      ) {
        throw new Error("Incomplete save columns for " + id);
      }

      it.column_values = it.column_values.concat(values);
    });
  });

  step(
    "Save read: board structure " +
      ((hierarchyDone - started) / 1000).toFixed(2) +
      "s \u00b7 " +
      records.length +
      " branch records in " +
      jobs.length +
      " request" +
      (jobs.length === 1 ? "" : "s") +
      ", " +
      ((performance.now() - hierarchyDone) / 1000).toFixed(2) +
      "s",
  );

  return records;
}

// Fallback only: boards are read one after another, not all at once.
async function loadAllItems() {
  var out = [];
  for (var bc of okBoards()) {
    var list = await loadItems(bc);
    out.push.apply(out, list);
  }
  return out;
}

function cv(item, key) {
  var c = item.__b.cols[key];
  if (!c) return null;
  return (
    (item.column_values || []).filter(function (v) {
      return v.id === c.id;
    })[0] || null
  );
}
function parseJSON(s) {
  try {
    return s ? JSON.parse(s) : null;
  } catch (e) {
    return null;
  }
}
function readNumber(item, key) {
  var v = cv(item, key);
  if (!v) return null;
  if (typeof v.number === "number") return v.number;
  var n = parseFloat(v.text);
  if (!isNaN(n)) return n;
  var j = parseJSON(v.value);
  n = parseFloat(j);
  return isNaN(n) ? null : n;
}
function readTimeline(item, key) {
  var v = cv(item, key);
  if (!v) return null;
  var from = v.from,
    to = v.to;
  if (!from || !to) {
    var j = parseJSON(v.value);
    if (j) {
      from = j.from;
      to = j.to;
    }
  }
  var a = d(from),
    b = d(to);
  return a && b ? [a, b] : null;
}
function readText(item, key) {
  var v = cv(item, key);
  if (!v) return "";
  if (v.text) return v.text;
  var j = parseJSON(v.value);
  return (j && j.text) || "";
}
function readPeople(item) {
  var v = cv(item, "owner");
  if (!v) return [];
  var list = v.persons_and_teams;
  if (!list) {
    var j = parseJSON(v.value);
    list = j && j.personsAndTeams;
  }
  return (list || [])
    .filter(function (p) {
      return p.kind === "person" || !p.kind;
    })
    .map(function (p) {
      return String(p.id);
    });
}

// Builds tasks + roll-up parents from a set of items without touching the
// on-screen model. Used for display (buildModel) and, separately, for the
// complete installation branches read at save time.
function buildIndex(items, countDiag) {
  var byItem = {};
  items.forEach(function (it) {
    byItem[it.id] = it;
  });
  var multi = okBoards().length > 1;
  var tasks = [],
    parents = {},
    hasKids = {};
  items.forEach(function (it) {
    if (it.parent_item) hasKids[it.parent_item.id] = 1;
  });

  // names from the top row down, without repeating a name twice in a row ("Installations › Installations")
  var pathOf = function (chain) {
    var out = [];
    chain
      .slice()
      .reverse()
      .forEach(function (a) {
        if (out[out.length - 1] !== a.name) out.push(a.name);
      });
    return out.join(" \u203a ");
  };
  if (countDiag)
    S.boards.forEach(function (bc) {
      bc.diag = {
        installationsRows: 0,
        gridlineTasks: 0,
        mine: 0,
        mineNoDates: 0,
      };
    });
  items.forEach(function (it) {
    if (hasKids[it.id] || it.__hasChildren) return; // only the lowest rows are tasks
    var chain = [],
      cur = it.parent_item && byItem[it.parent_item.id],
      g = 0;
    while (cur && g++ < 12) {
      chain.push(cur);
      cur = cur.parent_item && byItem[cur.parent_item.id];
    }
    var top = -1;
    chain.forEach(function (a, k) {
      if (isInstall(a)) top = k;
    });
    if (top < 0) return; // not under an Install row
    var bc = it.__b,
      parent = chain[0],
      root = chain[chain.length - 1];
    var t = {
      id: it.id,
      name: it.name,
      board: bc,
      parentId: parent.id,
      parentName: parent.name,
      rollupIds: chain.slice(0, top + 1).map(function (a) {
        return a.id;
      }),
      dh: root.name,
      path: (multi ? bc.name + " \u203a " : "") + pathOf(chain),
      owners: readPeople(it),
      timeline: readTimeline(it, "timeline"),
      baseline: bc.cols.baseline ? readTimeline(it, "baseline") : null,
      actual: clamp(readNumber(it, "actual") || 0),
      canComment: !!bc.cols.comments,
      comments: readText(it, "comments"),
    };
    tasks.push(t);
    if (countDiag) bc.diag.gridlineTasks++;
    chain.slice(0, top + 1).forEach(function (a, k) {
      if (!parents[a.id]) {
        parents[a.id] = {
          id: a.id,
          board: bc,
          path:
            (multi ? bc.name + " \u203a " : "") + pathOf(chain.slice(k)),
          children: [],
        };
        if (countDiag) bc.diag.installationsRows++;
      }
      parents[a.id].children.push(t.id);
    });
  });
  var allTasks = {};
  tasks.forEach(function (t) {
    allTasks[t.id] = t;
  });
  return {
    items: byItem,
    tasks: tasks,
    allTasks: allTasks,
    parents: parents,
  };
}

function buildModel(items) {
  var idx = buildIndex(items, true);
  var tasks = idx.tasks;
  S.items = idx.items;
  S.allTasks = idx.allTasks;
  S.parents = idx.parents;
  S.tasks = tasks.filter(function (t) {
    return t.owners.indexOf(String(S.me.id)) >= 0;
  });
  S.saved = {};
  tasks.forEach(function (t) {
    S.saved[t.id] = t.actual;
  });
  S.tasks.forEach(function (t) {
    t.board.diag.mine++;
    if (!datesOf(t)) t.board.diag.mineNoDates++;
    if (usesFallback(t))
      t.board.diag.mineFallback = (t.board.diag.mineFallback || 0) + 1;
  });
}
function datesOf(t) {
  return CONFIG.planSource === "baseline"
    ? t.baseline || t.timeline
    : t.timeline;
}
function usesFallback(t) {
  return CONFIG.planSource === "baseline" && !t.baseline && !!t.timeline;
}

function loadPeopleNames() {
  var ids = {};
  S.tasks.forEach(function (t) {
    t.owners.forEach(function (o) {
      if (o !== String(S.me.id) && !S.people[o]) ids[o] = 1;
    });
  });
  var list = Object.keys(ids);
  if (!list.length) return Promise.resolve();
  return api("query ($u: [ID!]) { users(ids: $u) { id name } }", {
    u: list,
  })
    .then(function (data) {
      (data.users || []).forEach(function (u) {
        S.people[String(u.id)] = u.name;
      });
    })
    .catch(function () {});
}

function load() {
  if (!S.boardIds.length) return Promise.reject({ noBoards: true });
  step("Reading connected board configuration…");
  return loadBoardMeta(S.boardIds)
    .then(function (boards) {
      step("Board configuration loaded. Checking installation columns…");
      S.boards = boards.map(function (b) {
        var bc = {
          id: String(b.id),
          name: b.name,
          hierarchy: b.hierarchy_type || null,
          cal: parseWorkingCalendar(b.description),
        };
        resolveColumns(bc, b.columns || []);
        return bc;
      });
      if (!S.boards.length)
        throw new Error(
          "Could not read the connected board" +
            (S.boardIds.length > 1 ? "s" : "") +
            ".",
        );
      if (!okBoards().length) throw { setup: true };
      return loadMyItems();
    })
    .then(function (items) {
      buildModel(items);
      return loadPeopleNames();
    });
}

/* ---------- view model ---------- */
function actualOf(id) {
  return S.edits[id] !== undefined ? S.edits[id] : S.saved[id];
}
function progressIds() {
  return Object.keys(S.edits).filter(function (id) {
    return S.edits[id] !== S.saved[id];
  });
}
function hasNote(id) {
  return !!(S.notes[id] && S.notes[id].trim());
}
function noteIds() {
  return Object.keys(S.notes).filter(hasNote);
}
// a task is unsaved when its % changed or it has a comment waiting to be saved
function dirtyIds() {
  var out = progressIds();
  noteIds().forEach(function (id) {
    if (out.indexOf(id) < 0) out.push(id);
  });
  return out;
}
function clearDrafts() {
  S.edits = {};
  S.notes = {};
  S.noteOpen = {};
}
// one comment line as stored in the column: "Tue 14 Oct 15:42 · Name: text"
function noteLine(text) {
  var n = new Date(),
    hm =
      ("0" + n.getHours()).slice(-2) +
      ":" +
      ("0" + n.getMinutes()).slice(-2);
  return (
    fmtDay(todayUTC()) +
    " " +
    hm +
    " \u00b7 " +
    ((S.me && S.me.name) || "Unknown") +
    ": " +
    String(text)
      .replace(/\s*[\r\n]+\s*/g, " ")
      .trim()
  );
}
function parseNotes(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map(function (l) {
      return l.trim();
    })
    .filter(Boolean)
    .map(function (l) {
      var m = l.match(/^(.+? \u00b7 [^:]+):\s*(.*)$/);
      return m ? { meta: m[1], body: m[2] } : { meta: "", body: l };
    });
}
function statusFor(p) {
  return p === 0
    ? CONFIG.statusLabels.notStarted
    : p === 100
      ? CONFIG.statusLabels.done
      : CONFIG.statusLabels.working;
}
function weekBounds() {
  var t = todayUTC();
  var ws = addDays(t, -((t.getUTCDay() + 6) % 7));
  return { today: t, start: ws, end: addDays(ws, 6) };
}

function taskView(t, wk) {
  var dates = datesOf(t);
  if (!dates) return null;
  var start = dates[0],
    end = dates[1];
  var planned = plannedPct(start, end, wk.today, t.board.cal);
  var actual = actualOf(t.id);
  var saved = S.saved[t.id];
  var cur = t.timeline;
  var overlaps = function (a, b) {
    return a <= wk.end && b >= wk.start;
  };
  var carried =
    end < wk.start && saved < 100 && !(cur && overlaps(cur[0], cur[1]));
  var thisWeek =
    !carried &&
    (overlaps(start, end) || (!!cur && overlaps(cur[0], cur[1])));
  // starts after this week (and isn't overdue): shown on the Upcoming tab
  var upcoming = !carried && !thisWeek && start > wk.end;
  var moved =
    CONFIG.planSource === "baseline" &&
    t.baseline &&
    cur &&
    (cur[0].getTime() !== start.getTime() ||
      cur[1].getTime() !== end.getTime())
      ? fmtRange(cur[0], cur[1])
      : "";
  var kind =
    actual === 100
      ? "done"
      : planned === 0 && actual === 0
        ? "notstarted"
        : actual < planned
          ? "behind"
          : "ontrack";
  var diff = actual - planned,
    helper,
    hk = "";
  if (carried) {
    var overdueDays = workdays(addDays(end, 1), wk.today, t.board.cal);

    helper =
      actual >= 100
        ? "Complete"
        : overdueDays +
          (overdueDays === 1 ? " day overdue" : " days overdue") +
          " \u00b7 " +
          (planned - actual) +
          "% behind plan";

    if (actual < 100) hk = "warn";
  } else if (actual === 100) helper = "Complete";
  else if (wk.today < start)
    helper =
      "Starts " +
      fmtDay(start) +
      (actual > 0 ? " \u00b7 started early" : "");
  else if (diff < 0) {
    helper = -diff + "% behind plan";
    hk = "warn";
  } else if (diff > 0) {
    helper = diff + "% ahead of plan";
    hk = "good";
  } else helper = "Right on plan";
  var others = t.owners
    .filter(function (o) {
      return o !== String(S.me.id);
    })
    .map(function (o) {
      return S.people[o] || "another owner";
    });
  return {
    t: t,
    start: start,
    end: end,
    moved: moved,
    planned: planned,
    actual: actual,
    dirty: actual !== saved || hasNote(t.id),
    carried: carried,
    thisWeek: thisWeek,
    upcoming: upcoming,
    kind: kind,
    chip: {
      done: "Done",
      ontrack: "On track",
      behind:
        (end < wk.today
          ? workdays(addDays(end, 1), wk.today, t.board.cal)
          : Math.max(
              1,
              Math.ceil(
                ((planned - actual) / 100) *
                  Math.max(1, workdays(start, end, t.board.cal)),
              ),
            )) + "d behind",
      notstarted: "Not started",
    }[kind],
    helper: helper,
    hk: hk,
    status: statusFor(actual),
    others: others.join(", "),
    sortKey: start.toISOString() + t.dh + t.name,
  };
}
function planSourceLabel(vv) {
  // say which dates "planned" is really using for the tasks on screen
  if (CONFIG.planSource !== "baseline") return "Timeline";
  var shown = vv.carried.concat(vv.week);
  var withBase = shown.filter(function (v) {
    return !!v.t.baseline;
  }).length;
  if (!withBase) return "Timeline";
  return withBase === shown.length
    ? "Baseline"
    : "Baseline, or Timeline where none";
}
function visibleViews() {
  var wk = weekBounds();
  var views = S.tasks
    .map(function (t) {
      return taskView(t, wk);
    })
    .filter(Boolean);
  var by = function (a, b) {
    function daysOverdue(v) {
      if (v.actual >= 100 || v.end >= wk.today) return 0;

      return Math.max(
        0,
        workdays(addDays(v.end, 1), wk.today, v.t.board.cal),
      );
    }

    var difference = daysOverdue(b) - daysOverdue(a);

    if (difference !== 0) return difference;

    return a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0;
  };
  return {
    wk: wk,
    carried: views
      .filter(function (v) {
        return v.carried;
      })
      .sort(by),
    week: views
      .filter(function (v) {
        return v.thisWeek;
      })
      .sort(by),
    // every later task, soonest start first
    upcoming: views
      .filter(function (v) {
        return v.upcoming;
      })
      .sort(function (a, b) {
        return (
          a.start - b.start ||
          (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0)
        );
      }),
  };
}

// Search the full visible hierarchy (area / scope / location / task).
// A multi-word query can match across different levels of the same path.
function matchesTaskSearch(v, query) {
  var terms = norm(query).split(" ").filter(Boolean);
  if (!terms.length) return true;
  var haystack = norm(
    [v.t.path, v.t.name, v.t.dh, v.t.parentName].join(" "),
  );
  return terms.every(function (term) {
    return haystack.indexOf(term) >= 0;
  });
}

/* ---------- rendering ---------- */
var ICON = {
  refresh:
    '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 0 0-14.6-4.5L4 8"/><path d="M4 3v5h5"/><path d="M4 13a8 8 0 0 0 14.6 4.5L20 16"/><path d="M20 21v-5h-5"/></svg>',
  cal: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17"/><path d="M8 3v4"/><path d="M16 3v4"/></svg>',
  done: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6.5"/></svg>',
  ontrack:
    '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg>',
  behind:
    '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3L2 21h20L12 3z"/><path d="M12 10v5"/><path d="M12 18v.5"/></svg>',
  notstarted:
    '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><circle cx="12" cy="12" r="8"/></svg>',
  check:
    '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6.5"/></svg>',
  x: '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12"/><path d="M18 6L6 18"/></svg>',
  alert:
    '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;margin-top:1px"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5"/><path d="M12 16.5v.5"/></svg>',
};

function initials(name) {
  return String(name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(function (w) {
      return w[0];
    })
    .join("")
    .toUpperCase();
}

function headerHTML(vv) {
  var wk = vv ? vv.wk : weekBounds();
  var sameMonth = wk.start.getUTCMonth() === wk.end.getUTCMonth();
  var range =
    DOW[1] +
    " " +
    wk.start.getUTCDate() +
    (sameMonth ? "" : " " + MON[wk.start.getUTCMonth()]) +
    " \u2013 " +
    fmtDay(wk.end);
  var me = S.me || { name: "" };
  return (
    '<header><div class="wrap">' +
    '<div class="top"><div style="min-width:0"><h1 data-act="diarytap" style="cursor:default">My week</h1><p class="boardname">' +
    esc(
      okBoards().length === 1
        ? okBoards()[0].name
        : okBoards().length
          ? okBoards().length + " projects"
          : "",
    ) +
    "</p></div>" +
    '<div class="who"><button type="button" class="iconbtn" data-act="refresh" aria-label="Refresh tasks from monday">' +
    ICON.refresh +
    "</button>" +
    '<span class="avatar" aria-hidden="true">' +
    (me.photo_thumb_small
      ? '<img alt="" src="' + esc(me.photo_thumb_small) + '">'
      : esc(initials(me.name))) +
    "</span>" +
    '<span class="uname">' +
    esc(me.name) +
    "</span></div></div>" +
    '<div class="week"><b>' +
    range +
    "</b><span>Today " +
    fmtDay(wk.today) +
    "</span></div>" +
    '<div class="tiles"><div class="tile"><div class="n" id="c-mine">0</div><div class="l">My tasks</div></div>' +
    '<div class="tile" id="t-behind"><div class="n" id="c-behind">0</div><div class="l">Behind plan</div></div>' +
    '<div class="tile"><div class="n" id="c-done">0</div><div class="l">Done</div></div></div>' +
    "</div></header>"
  );
}

function notesHTML(v) {
  if (!v.t.canComment) return "";
  var id = esc(v.t.id),
    list = parseNotes(v.t.comments),
    draft = S.notes[v.t.id] || "";
  return (
    '<div class="t-notes">' +
    (list.length
      ? '<div><p class="n-cap" id="nc-' +
        id +
        '">Comments this week</p><ul class="n-list" aria-labelledby="nc-' +
        id +
        '">' +
        list
          .map(function (n) {
            return (
              "<li>" +
              (n.meta
                ? '<span class="n-meta">' + esc(n.meta) + "</span>"
                : "") +
              '<span class="n-body">' +
              esc(n.body) +
              "</span></li>"
            );
          })
          .join("") +
        "</ul></div>"
      : "") +
    '<button type="button" class="linkbtn addnote" data-act="addnote">+ Add comment</button>' +
    '<div class="n-box"><label class="n-cap" for="n-' +
    id +
    '">Your comment</label>' +
    '<textarea class="note" id="n-' +
    id +
    '" rows="3" maxlength="' +
    CONFIG.commentMaxLength +
    '" placeholder="What\u2019s happening on this task? Delays, issues, access, crew\u2026">' +
    esc(draft) +
    "</textarea>" +
    '<div class="n-row"><span data-f="ncount">' +
    draft.length +
    " / " +
    CONFIG.commentMaxLength +
    "</span>" +
    '<button type="button" class="linkbtn" data-act="removenote">Remove comment</button></div></div>' +
    "</div>"
  );
}

function cardHTML(v) {
  var id = esc(v.t.id),
    nm = esc(v.t.name),
    dh = esc(v.t.dh);
  var open = S.noteOpen[v.t.id] || hasNote(v.t.id);
  var expanded = !!S.expanded[v.t.id] || open;
  var commentCount = v.t.canComment ? parseNotes(v.t.comments).length : 0;
  return (
    '<article class="task' +
    (open ? " noteopen" : "") +
    (expanded ? " expanded" : "") +
    '" data-id="' +
    id +
    '" tabindex="0" aria-expanded="' +
    (expanded ? "true" : "false") +
    '" aria-labelledby="h-' +
    id +
    '">' +
    '<div class="t-head"><div style="min-width:0" title="' +
    esc(v.t.path + " — " + v.t.name) +
    '"><h3 id="h-' +
    id +
    '">' +
    esc(v.t.path) +
    '</h3><p class="t-path">' +
    nm +
    "</p></div></div>" +
    '<div class="t-meta"><span class="t-dates">' +
    ICON.cal +
    (CONFIG.planSource === "baseline" && v.t.baseline
      ? "Baseline "
      : "") +
    esc(fmtRange(v.start, v.end)) +
    (v.moved
      ? '<span class="t-moved"> \u00b7 now ' + esc(v.moved) + "</span>"
      : "") +
    '</span><span class="t-helper" data-f="helper"></span><div class="behind-details" data-f="behind-details"></div></div>' +
    '<div class="t-nums"><div class="nums"><div><label for="r-' +
    id +
    '">Actual</label><span class="big" data-f="actual"></span></div>' +
    '<div><span class="lbl">Planned</span><span class="mid" data-f="planned"></span></div></div>' +
    '<div class="steps"><button type="button" class="step" data-act="dec" aria-label="Decrease actual for ' +
    nm +
    ", " +
    dh +
    ' by 1%">\u22121</button>' +
    '<button type="button" class="step" data-act="inc" aria-label="Increase actual for ' +
    nm +
    ", " +
    dh +
    ' by 1%">+1</button></div></div>' +
    '<div class="bar"><div class="track" aria-hidden="true"><div class="f-plan" data-f="fplan"></div><div class="f-act" data-f="fact"></div>' +
    '<div class="m-arrow" data-f="marrow"></div><div class="m-line" data-f="mline"></div><div class="thumb" data-f="thumb"></div></div>' +
    '<input class="range" type="range" id="r-' +
    id +
    '" min="0" max="100" step="1" aria-label="Actual progress for ' +
    nm +
    ", " +
    dh +
    '"></div>' +
    notesHTML(v) +
    '<div class="t-foot"><span class="stwrap"><span data-f="stprefix">Status</span> <span class="stlabel" data-f="status"></span></span><span class="right">' +
    (v.others ? "<span>With " + esc(v.others) + "</span>" : "") +
    '<span class="unsaved">Unsaved</span></span></div>' +
    '<div class="chip-stack"><span class="chip" data-f="chip"></span></div>' +
    "</article>"
  );
}

function paintCard(el, v) {
  el.classList.toggle("dirty", v.dirty);
  ["k-done", "k-ontrack", "k-behind", "k-notstarted"].forEach(
    function (k) {
      el.classList.toggle(k, k === "k-" + v.kind);
    },
  );
  var chip = el.querySelector('[data-f="chip"]');
  chip.className = "chip " + v.kind;
  chip.innerHTML = ICON[v.kind] + esc(v.chip);
  var h = el.querySelector('[data-f="helper"]');
  var details = el.querySelector('[data-f="behind-details"]');

  h.className = "t-helper " + v.hk;

  if (v.carried && v.kind === "behind") {
    var parts = v.helper.split(" \u00b7 ");

    details.textContent = parts.join("\n");
    details.style.display = "block";
    h.textContent = "";
  } else {
    details.textContent = "";
    details.style.display = "none";
    h.textContent = v.helper;
  }
  el.querySelector('[data-f="actual"]').textContent = v.actual + "%";
  el.querySelector('[data-f="planned"]').textContent = v.planned + "%";
  el.querySelector('[data-f="fplan"]').style.width = v.planned + "%";
  el.querySelector('[data-f="fact"]').style.width = v.actual + "%";
  el.querySelector('[data-f="marrow"]').style.left = v.planned + "%";
  el.querySelector('[data-f="mline"]').style.left = v.planned + "%";
  el.querySelector('[data-f="thumb"]').style.left = v.actual + "%";
  var stEl = el.querySelector('[data-f="status"]');
  stEl.textContent = v.status;
  stEl.className =
    "stlabel " +
    (v.actual === 0
      ? "st-none"
      : v.actual === 100
        ? "st-done"
        : "st-working");
  el.querySelector('[data-f="stprefix"]').textContent =
    v.dirty && statusFor(S.saved[v.t.id]) !== v.status
      ? "Status changes to"
      : "Status";
  var r = el.querySelector("input.range");
  if (Number(r.value) !== v.actual) r.value = v.actual;
  r.setAttribute(
    "aria-valuetext",
    v.actual + "% complete, planned " + v.planned + "%",
  );
  el.querySelector('[data-act="dec"]').disabled = v.actual <= 0;
  el.querySelector('[data-act="inc"]').disabled = v.actual >= 100;
}

function paintCounts() {
  var vv = visibleViews(),
    all = vv.carried.concat(vv.week);
  var behind = all.filter(function (v) {
    return v.kind === "behind";
  }).length;
  $("#c-mine").textContent = all.length;
  $("#c-behind").textContent = behind;
  $("#c-done").textContent = all.filter(function (v) {
    return v.actual === 100;
  }).length;
  $("#t-behind").classList.toggle("alert", behind > 0);
  [
    ["carried", vv.carried],
    ["week", vv.week],
    ["upcoming", vv.upcoming],
  ].forEach(function (p) {
    var tb = document.getElementById("tab-" + p[0]);
    if (tb)
      tb.classList.toggle(
        "has-dirty",
        p[1].some(function (v) {
          return v.dirty;
        }),
      );
  });
}

function boardSetupHTML(bc) {
  var rows = Object.keys(CONFIG.columns)
    .map(function (k) {
      var spec = CONFIG.columns[k],
        c = bc.cols[k];
      var found = c
        ? "<code>" +
          esc(c.id) +
          "</code> \u201c" +
          esc(c.title) +
          "\u201d"
        : '<span class="bad">Not found</span>';
      var how = c
        ? c.how === "ID"
          ? "By ID"
          : "By name" +
            (spec.id
              ? " (ID <code>" +
                esc(spec.id) +
                "</code> not on this board)"
              : "")
        : "";
      var roll =
        c && c.rollup
          ? c.rollup === "NONE"
            ? "Off"
            : c.rollup
          : "\u2014";
      return (
        "<tr><td>" +
        esc(spec.label) +
        "</td><td>" +
        found +
        "</td><td>" +
        how +
        "</td><td>" +
        esc(roll) +
        "</td></tr>"
      );
    })
    .join("");
  var notes = bc.problems.map(function (p) {
    return (
      '<p class="note bad">' + esc(p) + " This board is skipped.</p>"
    );
  });
  if (bc.cols.actual && !rollupOff(bc, "actual"))
    notes.push(
      '<p class="note bad">Rollup is on for ' +
        esc(bc.cols.actual.title) +
        ", so the Installations row can\u2019t be updated. Turn rollup off on that column.</p>",
    );
  if (bc.cols.status && !rollupOff(bc, "status"))
    notes.push(
      '<p class="note">Status rolls up automatically on parent rows, so the app sets Status on gridline tasks only.</p>',
    );
  ["notStarted", "working", "done"].forEach(function (k) {
    var l = CONFIG.statusLabels[k];
    if (bc.cols.status && bc.cols.status.labels && !labelOk(bc, l))
      notes.push(
        '<p class="note bad">The Status column has no \u201c' +
          esc(l) +
          "\u201d label. Add it on the board, or Status won\u2019t be set at that stage.</p>",
      );
  });
  var dg = bc.diag || {};
  if (dg.mineFallback)
    notes.push(
      '<p class="note">' +
        dg.mineFallback +
        " of your tasks have no baseline dates yet, so they use their Timeline.</p>",
    );
  if (dg.mineNoDates)
    notes.push(
      '<p class="note bad">' +
        dg.mineNoDates +
        " of your tasks have no " +
        (CONFIG.planSource === "baseline" ? "Baseline" : "Timeline") +
        " dates, so they\u2019re hidden.</p>",
    );
  return (
    '<p class="note"><strong>' +
    esc(bc.name) +
    "</strong> (" +
    esc(bc.id) +
    ")" +
    (bc.hierarchy ? " \u00b7 " + esc(bc.hierarchy) : "") +
    (bc.problems.length
      ? ""
      : " \u00b7 " +
        (dg.gridlineTasks || 0) +
        " installation tasks \u00b7 " +
        (dg.installationsRows || 0) +
        " rows they roll up to \u00b7 " +
        (dg.mine || 0) +
        " assigned to you") +
    "</p>" +
    '<div class="tablebox"><table><thead><tr><th>Needed</th><th>Using column</th><th>Matched</th><th>Rollup</th></tr></thead><tbody>' +
    rows +
    "</tbody></table></div>" +
    notes.join("")
  );
}
function setupHTML() {
  return (
    '<details class="setup"><summary>Board setup check</summary>' +
    '<p class="note">Running as ' +
    (S.instanceType === "dashboard_widget"
      ? "a dashboard widget"
      : "a board view") +
    (CONFIG.testToday
      ? " \u00b7 test date " + esc(CONFIG.testToday)
      : "") +
    "</p>" +
    S.boards.map(boardSetupHTML).join("") +
    "</details>"
  );
}

function render() {
  var app = $("#app");
  if (S.fatal) {
    app.innerHTML = S.fatal;
    return;
  }
  if (!S.loaded) {
    app.innerHTML =
      '<div class="loading">Loading your tasks from monday\u2026</div>';
    return;
  }
  var vv = visibleViews();
  var html = headerHTML(vv) + '<main><div class="wrap">';
  var total = vv.carried.length + vv.week.length + vv.upcoming.length;
  var filtered = {
    upcoming: vv.upcoming.filter(function (v) {
      return matchesTaskSearch(v, S.search);
    }),
    week: vv.week.filter(function (v) {
      return matchesTaskSearch(v, S.search);
    }),
    carried: vv.carried.filter(function (v) {
      return matchesTaskSearch(v, S.search);
    }),
  };
  var matchingTotal =
    filtered.week.length +
    filtered.carried.length +
    filtered.upcoming.length;
  if (total)
    html +=
      '<div class="legend"><span><span class="lg-plan" aria-hidden="true"></span>Planned progress</span><span><span class="lg-act" aria-hidden="true"></span>Actual — behind plan</span><span><span class="lg-act ok" aria-hidden="true"></span>Actual — on track</span></div>';
  if (total) {
    html +=
      '<div class="task-search-wrap" role="search"><div class="task-search-field">' +
      '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m16 16 5 5"/></svg>' +
      '<input id="task-search" class="task-search" type="text" autocomplete="off" spellcheck="false" aria-label="Search installation tasks by area, scope or task name" placeholder="Search area, scope or task name…" value="' +
      esc(S.search) +
      '" />' +
      (S.search
        ? '<button type="button" class="task-search-clear" data-act="clearsearch" aria-label="Clear task search">×</button>'
        : "") +
      '</div><span class="task-search-count" role="status">' +
      (S.search.trim()
        ? matchingTotal + " of " + total + " tasks"
        : total + " tasks") +
      "</span></div>";
  }
  var TABS = [
    {
      id: "carried",
      title: "Outstanding",
      list: filtered.carried,
      sub: "",
    },
    {
      id: "week",
      title: "This week",
      list: filtered.week,
      sub: "",
    },
    {
      id: "upcoming",
      title: "Upcoming",
      list: filtered.upcoming,
      sub: filtered.upcoming.length
        ? "After this week, soonest start first."
        : "",
    },
  ];
  if (total) {
    html +=
      '<div class="tabs" role="tablist" aria-label="Task lists">' +
      TABS.map(function (t) {
        var on = S.tab === t.id;
        return (
          '<button type="button" role="tab" class="tab" id="tab-' +
          t.id +
          '" data-act="tab" data-tab="' +
          t.id +
          '" aria-selected="' +
          on +
          '" aria-controls="panel" tabindex="' +
          (on ? 0 : -1) +
          '">' +
          esc(t.title) +
          ' <span class="count">' +
          t.list.length +
          '</span><span class="tabdot" aria-hidden="true"></span></button>'
        );
      }).join("") +
      "</div>";
    var cur = TABS.filter(function (t) {
      return t.id === S.tab;
    })[0];
    html +=
      '<section class="sec" role="tabpanel" id="panel" aria-labelledby="tab-' +
      cur.id +
      '"><p class="secsub">' +
      cur.sub +
      "</p>";
    if (cur.list.length)
      html +=
        '<div class="grid">' + cur.list.map(cardHTML).join("") + "</div>";
    else if (S.search.trim())
      html +=
        '<div class="empty"><p class="h">No matching tasks in ' +
        esc(cur.title.toLowerCase()) +
        '</p><p class="s">Try an area code, scope or task name, or clear the search.</p></div>';
    else if (cur.id === "week")
      html +=
        '<div class="empty"><p class="h">Nothing planned for you this week</p>' +
        (vv.carried.length
          ? '<p class="s">You have ' +
            vv.carried.length +
            " outstanding task" +
            (vv.carried.length === 1 ? "" : "s") +
            ' still to finish.</p><button type="button" class="btn primary" data-act="tab" data-tab="carried" style="margin-top:8px">View outstanding</button>'
          : "") +
        "</div>";
    else if (cur.id === "carried")
      html +=
        '<div class="empty"><p class="h">Nothing outstanding</p><p class="s">All your earlier tasks are at 100%.</p></div>';
    else
      html +=
        '<div class="empty"><p class="h">Nothing coming up</p><p class="s">No later installation tasks are assigned to you yet.</p></div>';
    html += "</section>";
  }
  if (!total)
    html +=
      '<div class="empty"><p class="h">No installation tasks assigned to you</p><p class="s">When you\u2019re added as an Owner on a task under an Install or Installations row, it will show up here.</p></div>';
  html +=
    (CONFIG.showSetupCheck ? setupHTML() : "") +
    '</div></main><div id="bottom" class="sticky"></div><div id="dialog"></div>';
  app.innerHTML = html;
  vv.carried.concat(vv.week, vv.upcoming).forEach(function (v) {
    var el = app.querySelector('article.task[data-id="' + v.t.id + '"]');
    if (el) paintCard(el, v);
  });
  if (S.focusTab) {
    var tb = app.querySelector("#tab-" + S.tab);
    if (tb) tb.focus();
    S.focusTab = false;
  }
  paintCounts();
  paintBottom();
  paintDialog();
}

function paintBottom() {
  var box = $("#bottom");
  if (!box) return;
  var n = dirtyIds().length;
  document.body.classList.toggle(
    "has-bar",
    n > 0 || !!S.saving || !!S.saveError,
  );
  var label = n + " unsaved update" + (n === 1 ? "" : "s");
  if (n > 0 || S.saving || S.saveError) {
    box.innerHTML =
      '<div class="savebar" role="region" aria-label="Unsaved changes"><div class="wrap">' +
      (S.saveError
        ? '<div class="err">' +
          ICON.alert +
          "<span>Couldn\u2019t save to monday. Your " +
          label +
          ' are kept \u2014 check your signal and try again.<br><small style="font-weight:600">' +
          esc(S.saveError) +
          "</small></span></div>"
        : '<span class="msg">' + label + "</span>") +
      '<div class="btns"><button type="button" class="btn" data-act="discard"' +
      (S.saving ? " disabled" : "") +
      ">Discard</button>" +
      '<button type="button" class="btn primary" data-act="save"' +
      (S.saving ? " disabled" : "") +
      ">" +
      (S.saving
        ? "Saving\u2026"
        : S.saveError
          ? "Try again"
          : "Save " + n + " update" + (n === 1 ? "" : "s")) +
      "</button></div></div></div>";
    return;
  }
  if (S.toast) {
    var t = S.toast;
    box.innerHTML =
      '<div class="toastwrap"><div class="toast"><div class="row">' +
      ICON.check +
      '<span class="t">' +
      esc(t.title) +
      (t.detail ? " <small>" + esc(t.detail) + "</small>" : "") +
      "</span>" +
      '<button type="button" class="x" data-act="closetoast" aria-label="Dismiss">' +
      ICON.x +
      "</button></div>" +
      (t.lines && t.lines.length
        ? '<div class="lines"><span class="cap">Parent rows updated</span>' +
          t.lines
            .map(function (l) {
              return (
                '<div class="line"><span>' +
                esc(l.path) +
                '</span><span class="v">' +
                esc(l.value) +
                '</span><span class="c">' +
                esc(l.change) +
                "</span></div>"
              );
            })
            .join("") +
          "</div>"
        : "") +
      "</div></div>";
    return;
  }
  box.innerHTML = "";
}

function paintDialog() {
  var box = $("#dialog");
  if (!box) return;
  if (!S.dialog) {
    box.innerHTML = "";
    return;
  }
  var n = dirtyIds().length;
  box.innerHTML =
    '<div class="overlay"><div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dlg-t">' +
    '<h2 id="dlg-t">You have ' +
    n +
    " unsaved update" +
    (n === 1 ? "" : "s") +
    "</h2>" +
    '<p>Refreshing reloads your tasks from monday. Save first, or your changes will be lost.</p><div class="col">' +
    '<button type="button" class="btn primary" data-act="saverefresh">Save, then refresh</button>' +
    '<button type="button" class="btn" data-act="discardrefresh">Discard and refresh</button>' +
    '<button type="button" class="linkbtn" data-act="closedialog">Keep editing</button></div></div></div>';
  box.querySelector("button").focus();
}

var toastTimer;

// Works out which part of the page is actually on screen. When monday shows
// the view at full height and scrolls the page itself, the app's own
// window is the whole page, so "bottom of the screen" can't be used.
// Instead a column of invisible 100px markers runs down the page and the
// browser reports which of them are visible (to the pixel), wherever the
// scrolling happens. The save bar is then placed at the bottom of that area.
function trackVisibleArea() {
  if (!("IntersectionObserver" in window) || !document.body) return;
  var ruler = document.createElement("div");
  ruler.id = "vis-ruler";
  ruler.setAttribute("aria-hidden", "true");
  document.body.appendChild(ruler);
  var steps = [];
  for (var i = 0; i <= 100; i++) steps.push(i / 100);
  var seen = new Map(),
    frame = 0;
  function apply() {
    frame = 0;
    var top = Infinity,
      bottom = -Infinity;
    seen.forEach(function (r) {
      if (!r) return;
      if (r.top < top) top = r.top;
      if (r.bottom > bottom) bottom = r.bottom;
    });
    var root = document.documentElement;
    // At the end of the content (or nothing visible) the ordinary
    // bottom-of-window position is already right.
    if (bottom <= top || bottom >= contentHeight() - 2) {
      root.classList.remove("vis-tracked");
      return;
    }
    // stored as page positions; the bar is placed relative to the window
    var y = window.scrollY;
    root.style.setProperty("--vis-top", Math.round(top - y) + "px");
    root.style.setProperty("--vis-bottom", Math.round(bottom - y) + "px");
    root.classList.add("vis-tracked");
  }
  var io = new IntersectionObserver(
    function (entries) {
      entries.forEach(function (e) {
        seen.set(
          e.target,
          e.isIntersecting && e.intersectionRect.height > 0
            ? {
                top: e.intersectionRect.top + window.scrollY,
                bottom: e.intersectionRect.bottom + window.scrollY,
              }
            : null,
        );
      });
      if (!frame) frame = requestAnimationFrame(apply);
    },
    { threshold: steps },
  );
  // The markers cover the app's content only, so switching to a shorter
  // tab lets the page (and monday's frame) shrink back.
  var app = document.getElementById("app");
  function contentHeight() {
    return Math.ceil(app.getBoundingClientRect().bottom + window.scrollY);
  }
  function fit() {
    var h = contentHeight();
    ruler.style.height = h + "px";
    var need = Math.ceil(h / 100);
    while (ruler.children.length < need) {
      var m = document.createElement("div");
      ruler.appendChild(m);
      io.observe(m);
    }
    while (ruler.children.length > need) {
      var last = ruler.lastChild;
      io.unobserve(last);
      seen.delete(last);
      ruler.removeChild(last);
    }
  }
  fit();
  window.addEventListener(
    "scroll",
    function () {
      if (!frame) frame = requestAnimationFrame(apply);
    },
    { passive: true },
  );
  if ("ResizeObserver" in window) {
  var resizeFrame = 0;
  new ResizeObserver(function () {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(function () {
resizeFrame = 0;
fit();
    });
  }).observe(app);
} else {
  setInterval(fit, 2000);
}
}
trackVisibleArea();
function showToast(t, ms) {
  clearTimeout(toastTimer);
  S.toast = t;
  paintBottom();
  if (ms)
    toastTimer = setTimeout(function () {
      S.toast = null;
      paintBottom();
    }, ms);
}

/* ---------- editing ---------- */
// Read the board hierarchy (needed to save roll-ups) only once someone
// starts editing, instead of on a timer for every open widget.
// warmSaveHierarchy reuses a recent or in-flight read, so repeated
// edits don't add calls.
function warmForEdit(id) {
  var t = S.allTasks && S.allTasks[id];
  if (!t || S.saving) return;
  warmSaveHierarchy(t.board).catch(function (error) {
    console.warn("[My Week] Hierarchy pre-load failed:", error);
  });
}

function setActual(id, v) {
  S.edits[id] = clamp(v);
  S.saveError = null;
  warmForEdit(id);
  var t = S.allTasks[id],
    el = document.querySelector('article.task[data-id="' + id + '"]');
  var view = t && taskView(t, weekBounds());
  if (el && view) paintCard(el, view);
  paintCounts();
  if (S.toast) {
    clearTimeout(toastTimer);
    S.toast = null;
  }
  paintBottom();
}

function noteChanged(id, card) {
  S.saveError = null;
  if (hasNote(id)) warmForEdit(id);
  var c = card && card.querySelector('[data-f="ncount"]');
  if (c)
    c.textContent =
      (S.notes[id] || "").length + " / " + CONFIG.commentMaxLength;
  var t = S.allTasks[id],
    view = t && taskView(t, weekBounds());
  if (card && view) paintCard(card, view);
  paintCounts();
  if (S.toast) {
    clearTimeout(toastTimer);
    S.toast = null;
  }
  paintBottom();
}

/* ---------- saving ---------- */
function weightedRollup(parent, values, allTasks) {
  var num = 0,
    den = 0,
    sum = 0,
    cnt = 0;
  parent.children.forEach(function (id) {
    var t = allTasks[id];
    var v = values[id] || 0;
    var dates = datesOf(t);
    var w = dates ? workdays(dates[0], dates[1], t.board.cal) : 0;
    num += v * w;
    den += w;
    sum += v;
    cnt++;
  });
  if (den) return Math.round(num / den);
  return cnt ? Math.round(sum / cnt) : 0;
}

function save() {
  if (S.saving) return Promise.resolve();
  var mine = {},
    notes = {};
  progressIds().forEach(function (id) {
    mine[id] = S.edits[id];
  });
  noteIds().forEach(function (id) {
    if (S.allTasks[id] && S.allTasks[id].board.cols.comments)
      notes[id] = S.notes[id];
  });
  var progIds = Object.keys(mine),
    ids = dirtyIds();
  if (!ids.length) return Promise.resolve();
  S.saving = true;
  S.saveError = null;
  S.toast = null;
  paintBottom();
  live("Saving to monday\u2026");
  var saveStarted = performance.now(),
    readDone = 0;

  // Reload every affected installation branch, including all siblings.
  return loadSaveItems(ids, Object.keys(notes))
    .catch(function (error) {
      console.warn(
        "[My Week] Fast save retrieval failed. Using full programme:",
        error,
      );

      step(
        "Fast save retrieval incomplete. Loading full programme for safe saving…",
      );

      return loadAllItems();
    })
    .then(function (items) {
      readDone = performance.now();
      // Index the complete affected branches (every sibling, not just
      // this user's tasks) for the roll-up. The on-screen model is left
      // alone, so the list doesn't change while saving.
      var idx = buildIndex(items, false);
      var fresh = idx.items;
      ids.forEach(function (id) {
        if (!idx.allTasks[id])
          throw new Error(
            "\u201c" +
              ((S.allTasks[id] && S.allTasks[id].name) || id) +
              "\u201d is no longer under an Install row on the board. Refresh and try again.",
          );
      });
      var values = {},
        affected = {};
      Object.keys(idx.allTasks).forEach(function (id) {
        var it = fresh[id];
        values[id] = it
          ? clamp(readNumber(it, "actual") || 0)
          : S.saved[id];
      });
      // Values as they are on the board now, before this save
      var boardValues = Object.assign({}, values);
      progIds.forEach(function (id) {
        values[id] = mine[id];
        idx.allTasks[id].rollupIds.forEach(function (pid) {
          affected[pid] = 1;
        });
      });

      var writes = [],
        lines = [],
        newComments = {};
      ids.forEach(function (id) {
        var bc = idx.allTasks[id].board,
          vals = {};
        if (mine[id] !== undefined) {
          vals[bc.cols.actual.id] = String(mine[id]);
          var st = statusFor(mine[id]);
          if (bc.cols.status && labelOk(bc, st))
            vals[bc.cols.status.id] = { label: st };
        }
        if (notes[id] !== undefined) {
          // add to what's in the column right now (just reloaded), so other people's comments are kept
          var before = fresh[id]
            ? readText(fresh[id], "comments").replace(/\s+$/, "")
            : "";
          var after = (before ? before + "\n" : "") + noteLine(notes[id]);
          if (after.length > CONFIG.commentColumnLimit)
            throw new Error(
              "\u201c" +
                idx.allTasks[id].name +
                "\u201d already has a full week of comments (" +
                before.length +
                " of " +
                CONFIG.commentColumnLimit +
                " characters). Shorten your comment, or add it to the task\u2019s Updates in monday.",
            );
          vals[bc.cols.comments.id] = { text: after };
          newComments[id] = after;
        }
        if (
          bc.cols.actualStamp &&
          (mine[id] !== undefined || notes[id] !== undefined)
        ) {
          var nowIso = new Date().toISOString();
          vals[bc.cols.actualStamp.id] = {
            date: nowIso.slice(0, 10),
            time: nowIso.slice(11, 19),
          };
        }
        if (Object.keys(vals).length)
          writes.push({ board: bc.id, item: id, vals: vals });
      });
      Object.keys(affected).forEach(function (pid) {
        var p = idx.parents[pid];
        if (!p) return;
        var bc = p.board,
          v = weightedRollup(p, values, idx.allTasks);
        var before = fresh[pid] ? readNumber(fresh[pid], "actual") : null;
        if (rollupOff(bc, "actual")) {
          var vals = {};
          vals[bc.cols.actual.id] = String(v);
          var st = statusFor(v),
            stWritten = !!(
              bc.cols.status &&
              rollupOff(bc, "status") &&
              labelOk(bc, st)
            );
          if (stWritten) vals[bc.cols.status.id] = { label: st };
          writes.push({ board: bc.id, item: pid, vals: vals });
          var change =
            before == null
              ? "was blank"
              : Math.round(before) === v
                ? "unchanged"
                : (v > before ? "up from " : "down from ") +
                  Math.round(before) +
                  "%";
          lines.push({
            path: p.path,
            value: "now " + v + "%",
            change:
              change + (stWritten ? " \u00b7 Status \u2192 " + st : ""),
          });
        } else {
          lines.push({
            path: p.path,
            value: "not updated",
            change: "turn off rollup on " + bc.cols.actual.title,
          });
        }
      });

      // Send in batches; each batch is one request with several mutations
      var batches = [];
      for (var i = 0; i < writes.length; i += 20)
        batches.push(writes.slice(i, i + 20));
      return batches
        .reduce(function (p, batch) {
          return p.then(function () {
            var defs = [],
              body = [],
              vars = {};
            batch.forEach(function (w, k) {
              defs.push(
                "$b" + k + ": ID!",
                "$i" + k + ": ID!",
                "$v" + k + ": JSON!",
              );
              body.push(
                "m" +
                  k +
                  ": change_multiple_column_values(board_id: $b" +
                  k +
                  ", item_id: $i" +
                  k +
                  ", column_values: $v" +
                  k +
                  ") { id }",
              );
              vars["b" + k] = String(w.board);
              vars["i" + k] = String(w.item);
              vars["v" + k] = JSON.stringify(w.vals);
            });
            return api(
              "mutation (" +
                defs.join(", ") +
                ") { " +
                body.join(" ") +
                " }",
              vars,
            );
          });
        }, Promise.resolve())
        .then(function () {
          return {
            lines: lines,
            boardValues: boardValues,
            newComments: newComments,
            writeCount: writes.length,
            requestCount: batches.length,
          };
        });
    })
    .then(function (result) {
      var lines = result.lines;
      var now = performance.now();
      step(
        "Saved in " +
          ((now - saveStarted) / 1000).toFixed(2) +
          "s (read " +
          ((readDone - saveStarted) / 1000).toFixed(2) +
          "s, wrote " +
          result.writeCount +
          " rows in " +
          result.requestCount +
          " request" +
          (result.requestCount === 1 ? "" : "s") +
          ", " +
          ((now - readDone) / 1000).toFixed(2) +
          "s)",
      );
      // Everything written is known, so update the screen locally rather
      // than reloading every assigned task from monday.
      // Pick up current board values for this user's other tasks in the
      // saved branches (someone else may have changed them).
      Object.keys(result.boardValues).forEach(function (id) {
        if (S.allTasks[id] && mine[id] === undefined) {
          S.saved[id] = result.boardValues[id];
          S.allTasks[id].actual = result.boardValues[id];
        }
      });
      progIds.forEach(function (id) {
        S.saved[id] = mine[id];
        if (S.allTasks[id]) S.allTasks[id].actual = mine[id];
        if (S.edits[id] === mine[id]) delete S.edits[id];
      });
      Object.keys(result.newComments).forEach(function (id) {
        if (S.allTasks[id])
          S.allTasks[id].comments = result.newComments[id];
      });
      Object.keys(notes).forEach(function (id) {
        if (S.notes[id] === notes[id]) {
          delete S.notes[id];
          delete S.noteOpen[id];
        }
      });
      S.saving = false;
      var n = ids.length,
        c = Object.keys(notes).length;
      var title =
        "Saved " +
        n +
        " task" +
        (n === 1 ? "" : "s") +
        (c ? " (" + c + " comment" + (c === 1 ? "" : "s") + ")" : "") +
        " to monday";
      render();
      showToast({ title: title, lines: lines }, 9000);
      live(
        title +
          ". " +
          lines
            .map(function (l) {
              return l.path + " " + l.value;
            })
            .join(". "),
      );
    })
    .catch(function (err) {
      S.saving = false;
      S.saveError = (err && err.message) || "Unknown error";
      paintBottom();
      live("Couldn\u2019t save to monday. Your changes are kept.");
    });
}

function refresh(keepEdits) {
  S.toast = null;
  return load()
    .then(function () {
      if (!keepEdits) clearDrafts();
      render();
      showToast({ title: "Up to date with monday" }, 2500);
    })
    .catch(function (err) {
      showToast(
        {
          title: "Couldn\u2019t refresh",
          detail: (err && err.message) || "",
        },
        6000,
      );
    });
}

function showDiary() {
  var old = $("#diaryview");
  if (old) old.remove();
  var rows = diaryRead(),
    out = [],
    last = null;
  rows.forEach(function (r) {
    if (r.s !== last) {
      out.push("");
      out.push(
        "=== " +
          new Date(r.at).toLocaleString() +
          (r.s === diarySession ? "  (this load)" : ""),
      );
      last = r.s;
    }
    out.push(
      ("+" + (r.ms / 1000).toFixed(1) + "s").padStart(7) + "  " + r.ev,
    );
  });
  var text = "App version " + window.APP_VERSION + "\n" + out.join("\n");
  var box = document.createElement("div");
  box.id = "diaryview";
  box.className = "overlay";
  box.innerHTML =
    '<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dg-t" style="max-width:720px">' +
    '<h2 id="dg-t">Load diary (this device)</h2><p>Each block is one time the app was opened. A block that never reaches READY is a failed load.</p>' +
    '<textarea id="diarytext" readonly style="width:100%;height:50vh;font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;border:1px solid var(--border);border-radius:4px;padding:8px;background:var(--page);color:var(--text)"></textarea>' +
    '<div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn primary" data-act="diarycopy">Copy</button><button type="button" class="btn" data-act="diaryclear">Clear diary</button><button type="button" class="btn" data-act="diaryclose">Close</button></div></div>';
  document.body.appendChild(box);
  $("#diarytext").value = text;
}

function toggleTaskCard(card) {
  var id = card.getAttribute("data-id");
  var expanded = !card.classList.contains("expanded");
  card.classList.toggle("expanded", expanded);
  S.expanded[id] = expanded;
  card.setAttribute("aria-expanded", String(expanded));
}

/* ---------- events ---------- */
document.addEventListener("click", function (e) {
  var card = e.target.closest("article.task");
  var b = e.target.closest("[data-act]");
  // Controls must never trigger expand/collapse, including slider dragging,
  // comment editing and plus/minus buttons.
  if (card && !b) {
    if (
      !e.target.closest(
        "button, input, textarea, select, a, label, .bar, [contenteditable]",
      )
    ) {
      toggleTaskCard(card);
    }
    return;
  }
  if (!b || b.disabled) return;
  var act = b.getAttribute("data-act");
  var id = card && card.getAttribute("data-id");
  if (act === "dec") setActual(id, actualOf(id) - 1);
  else if (act === "inc") setActual(id, actualOf(id) + 1);
  else if (act === "save") save();
  else if (act === "clearsearch") {
    S.search = "";
    render();
    var sf = document.getElementById("task-search");
    if (sf) sf.focus();
  } else if (act === "addnote") {
    S.noteOpen[id] = true;
    S.expanded[id] = true;
    card.classList.add("noteopen", "expanded");
    card.setAttribute("aria-expanded", "true");
    var ta = card.querySelector("textarea.note");
    if (ta) ta.focus();
  } else if (act === "removenote") {
    delete S.notes[id];
    delete S.noteOpen[id];
    var tb2 = card.querySelector("textarea.note");
    if (tb2) tb2.value = "";
    card.classList.remove("noteopen");
    noteChanged(id, card);
    var ab = card.querySelector('[data-act="addnote"]');
    if (ab) ab.focus();
  } else if (act === "diarytap") {
    var now = Date.now();
    S.taps = (S.taps || []).filter(function (t) {
      return now - t < 3000;
    });
    S.taps.push(now);
    if (S.taps.length >= 5) {
      S.taps = [];
      showDiary();
    }
  } else if (act === "diaryclose") {
    $("#diaryview").remove();
  } else if (act === "diaryclear") {
    diaryClear();
    $("#diaryview").remove();
    live("Load diary cleared");
  } else if (act === "diarycopy") {
    var tx = $("#diarytext");
    tx.select();
    try {
      document.execCommand("copy");
      live("Copied");
    } catch (e) {}
  } else if (act === "tab") {
    S.tab = b.getAttribute("data-tab");
    S.tabPicked = true;
    S.focusTab = !!b.closest("[role=tablist]");
    render();
  } else if (act === "discard") {
    clearDrafts();
    S.saveError = null;
    render();
    live("Changes discarded");
  } else if (act === "closetoast") {
    clearTimeout(toastTimer);
    S.toast = null;
    paintBottom();
  } else if (act === "refresh") {
    if (dirtyIds().length) {
      S.dialog = true;
      paintDialog();
    } else refresh();
  } else if (act === "closedialog") {
    S.dialog = false;
    paintDialog();
  } else if (act === "discardrefresh") {
    S.dialog = false;
    clearDrafts();
    refresh();
  } else if (act === "saverefresh") {
    S.dialog = false;
    paintDialog();
    save().then(function () {
      if (!S.saveError) refresh(true);
    });
  }
});
document.addEventListener("input", function (e) {
  if (e.target.matches("#task-search")) {
    S.search = e.target.value;
    // Re-render filtered tabs and cards without discarding unsaved edits.
    var pos = e.target.selectionStart;
    render();
    var replacement = document.getElementById("task-search");
    if (replacement) {
      replacement.focus();
      try {
        replacement.setSelectionRange(pos, pos);
      } catch (_) {}
    }
    return;
  }
  if (e.target.matches("textarea.note")) {
    var card = e.target.closest("article.task"),
      id = card.getAttribute("data-id");
    S.notes[id] = e.target.value;
    noteChanged(id, card);
    return;
  }
  if (!e.target.matches("input.range")) return;
  setActual(
    e.target.closest("article.task").getAttribute("data-id"),
    e.target.value,
  );
});
document.addEventListener("focusin", function (e) {
  if (e.target.matches("input.range"))
    e.target.closest("article.task").classList.add("focus");
});
document.addEventListener("focusout", function (e) {
  if (e.target.matches("input.range"))
    e.target.closest("article.task").classList.remove("focus");
});
document.addEventListener("keydown", function (e) {
  if (
    e.target.matches("article.task") &&
    (e.key === "Enter" || e.key === " ")
  ) {
    e.preventDefault();
    toggleTaskCard(e.target);
    return;
  }
  if (e.key === "Escape" && S.dialog) {
    S.dialog = false;
    paintDialog();
  }
  if (
    (e.key === "ArrowRight" || e.key === "ArrowLeft") &&
    e.target.matches("[role=tab]")
  ) {
    var order = ["carried", "week", "upcoming"];
    var at = order.indexOf(S.tab);
    S.tab =
      order[
        (at + (e.key === "ArrowRight" ? 1 : order.length - 1)) %
          order.length
      ];
    S.tabPicked = true;
    S.focusTab = true;
    render();
    e.preventDefault();
  }
});
window.addEventListener("beforeunload", function (e) {
  if (dirtyIds().length) {
    e.preventDefault();
    e.returnValue = "";
  }
});

/* ---------- start ---------- */
function problemBox(title, body) {
  return (
    '<main><div class="wrap"><div class="problem"><p class="h">' +
    title +
    "</p>" +
    body +
    "</div></div></main>"
  );
}
function showFatal(err) {
  window.__appReady = true;
  step(
    "Stopped: " +
      ((err &&
        (err.message ||
          (err.setup && "board setup") ||
          (err.noBoards && "no boards connected"))) ||
        err),
  );
  if (!(err && (err.setup || err.noBoards))) {
    // NO_MONDAY recovers by itself (the app reloads once), so it is not reported
    if (!(err && err.message === "NO_MONDAY")) AM.reportLoadFailure(err, "App stopped");
    showDiag("Stopped with a problem.");
  }
  if (err && err.setup) {
    S.fatal =
      headerHTML() +
      problemBox(
        S.boards.length > 1
          ? "None of these boards are set up for My week yet"
          : "This board isn\u2019t set up for My week yet",
        "<ul>" +
          S.boards
            .map(function (b) {
              return b.problems
                .map(function (p) {
                  return (
                    "<li>" +
                    (S.boards.length > 1 ? esc(b.name) + ": " : "") +
                    esc(p) +
                    "</li>"
                  );
                })
                .join("");
            })
            .join("") +
          "</ul>" +
          '<p class="s">Add or rename the column on the board, or update the column list at the top of the app\u2019s code.</p>' +
          setupHTML(),
      );
  } else if (err && err.noBoards) {
    S.fatal = problemBox(
      "Connect your project boards",
      '<p class="s">Open this widget\u2019s settings and choose the project boards to show tasks from. Pick every project you work on and your tasks from all of them appear together.</p>',
    );
  } else if (
    err &&
    err.message === "NO_MONDAY" &&
    window.top !== window
  ) {
    var reloaded = false;
    try {
      reloaded = sessionStorage.getItem("myweek_reloaded") === "1";
    } catch (e) {}
    if (!reloaded) {
      try {
        sessionStorage.setItem("myweek_reloaded", "1");
      } catch (e) {}
      diary("no answer from monday after 20s, reloading once");
      location.reload();
      return;
    }
    S.fatal = problemBox(
      "Can\u2019t reach monday",
      '<p class="s">The app loaded, but monday didn\u2019t answer. Close this dashboard and open it again.</p><button type="button" class="btn primary" onclick="try{sessionStorage.removeItem(\'myweek_reloaded\')}catch(e){};location.reload()" style="margin-top:8px">Try again</button>',
    );
  } else if (err && err.message === "NO_MONDAY") {
    S.fatal = problemBox(
      "Open this inside monday",
      '<p class="s">My week runs inside monday as a board view or a dashboard widget.</p>',
    );
  } else {
    S.fatal = problemBox(
      "Couldn\u2019t load your tasks",
      '<p class="s">' +
        esc((err && err.message) || err) +
        '</p><p class="s">Check your connection, then reload.</p>',
    );
  }
  render();
}

function idsFromContext(ctx) {
  var ids =
    ctx.boardIds && ctx.boardIds.length
      ? ctx.boardIds
      : ctx.boardId
        ? [ctx.boardId]
        : [];
  return ids.map(String).filter(function (v, i, a) {
    return v && a.indexOf(v) === i;
  });
}
function start() {
  S.fatal = null;
  S.loaded = false;
  render();
  return load()
    .then(function () {
      S.loaded = true;
      S.fatal = null;
      if (!S.tabPicked)
        S.tab = visibleViews().carried.length ? "carried" : "week";
      render();
      window.__appReady = true;
      document.getElementById("diag").style.display = "none";
      try {
        sessionStorage.removeItem("myweek_reloaded");
      } catch (e) {}
      diary("READY · " + S.tasks.length + " tasks");
      // Read the board structure once, shortly after the list is shown, so a
      // save doesn't have to wait for it. It's kept for 10 minutes and
      // re-read on the next edit after that (see warmForEdit). No timer.
      setTimeout(function () {
        okBoards().forEach(function (bc) {
          warmSaveHierarchy(bc).catch(function (error) {
            console.warn("[My Week] Hierarchy pre-load failed:", error);
          });
        });
      }, 1000);
    })
    .catch(showFatal);
}

function applyTheme(t) {
  document.documentElement.setAttribute(
    "data-theme",
    t === "dark" || t === "black" ? t : "light",
  );
}
getContext()
  .then(function (ctx) {
    applyTheme(ctx.theme);
    step(
      "Connected (" +
        (ctx.instanceType || "unknown view") +
        ", boards: " +
        JSON.stringify(ctx.boardIds || ctx.boardId || []) +
        "). Reading your profile…",
    );
    S.instanceType = ctx.instanceType || null;
    S.boardIds = idsFromContext(ctx);
    return api("query { me { id name photo_thumb_small } }");
  })
  .then(function (data) {
    if (!data || !data.me)
      throw new Error("monday didn\u2019t return your profile.");
    S.me = data.me;
    step(
      "Signed in as " + (data.me && data.me.name) + ". Loading boards…",
    );
    // Widget users can change which boards are connected; reload when they do
    try {
      monday.listen("context", function (res) {
        if (res && res.data && res.data.theme) applyTheme(res.data.theme);
        var next = idsFromContext((res && res.data) || {});
        if (
          next.join(",") !== S.boardIds.join(",") &&
          !dirtyIds().length
        ) {
          S.boardIds = next;
          start();
        }
      });
    } catch (e) {
      /* context updates are optional */
    }
    return start();
  })
  .catch(showFatal);
