// core/src/core/errors.ts
var BoardError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
  code;
};
var BusyError = class extends BoardError {
  constructor(message) {
    super("conflict", message);
  }
};
var CancelledError = class extends BoardError {
  answers = [];
  /** Why the backend would not stop, once every ask it handed over was refused: the run goes on, and is not cancelled. */
  refused = null;
  constructor(message) {
    super("cancelled", message.startsWith("\u5DF2\u53D6\u6D88") ? message : `\u5DF2\u53D6\u6D88\uFF1A${message}`);
  }
  /**
   * A backend that stops a run by asking something else to stop it (a host's job) hands over that ask when the run's
   * signal aborts with this cancel: whoever cancelled then learns whether it was refused (`answered`).
   */
  answer(asked) {
    asked.catch(() => {
    });
    this.answers.push(asked);
  }
  /**
   * Resolves once one ask handed over was taken, or at once when none was; rejects with the first refusal when every
   * one was refused (`refused`).
   */
  async answered() {
    if (!this.answers.length) return;
    try {
      await Promise.any(this.answers);
    } catch (error) {
      const first = error.errors?.[0] ?? error;
      this.refused = first;
      throw first;
    }
  }
};

// core/src/core/api.ts
var EventStream = class {
  constructor(start) {
    this.start = start;
  }
  start;
};
var TextReply = class {
  /** `filename`: offered as a download under this name (Content-Disposition: attachment). */
  constructor(text2, type = "text/plain; charset=utf-8", filename) {
    this.text = text2;
    this.type = type;
    this.filename = filename;
  }
  text;
  type;
  filename;
};
var StreamTextReply = class {
  constructor(chunks, type = "text/plain; charset=utf-8", filename, length) {
    this.chunks = chunks;
    this.type = type;
    this.filename = filename;
    this.length = length;
  }
  chunks;
  type;
  filename;
  length;
};
var RawReply = class {
  constructor(status, headers, body) {
    this.status = status;
    this.headers = headers;
    this.body = body;
  }
  status;
  headers;
  body;
};
var FileReply = class {
  constructor(path) {
    this.path = path;
  }
  path;
};
function required(value, name) {
  if (typeof value !== "string" || !value) throw new BoardError("invalid", `\u7F3A\u5C11\u53C2\u6570 ${name}`);
  return value;
}

// core/src/core/backend.ts
function noticing(progress, notice2) {
  const fn = progress;
  if (notice2) fn.notice = notice2;
  return fn;
}
var CHANNEL_ACTIONS = ["on", "off", "toggle", "pulse", "press", "release", "click"];
var JUMP = /^[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+(:\d{1,5})?$/;

// core/src/core/text.ts
var ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
var HOLDER = /^[a-z][a-z0-9-]{0,31}:[^\s]{1,120}$/;
var BOARD_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
var isHuman = (holder) => holder.startsWith("user:");
var stripAnsi = (text2) => text2.replace(ANSI, "").replace(/\r(?!\n)/g, "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
var str = (value) => typeof value === "string" && value ? value : null;

// core/src/core/boot-marks.ts
var BOOT_MARKS = [
  { id: "spl", title: "U-Boot SPL", pattern: "U-Boot (?:SPL|TPL|VPL) \\d{4}\\.\\d{2}", stage: 1, tone: "spl" },
  { id: "edk2", title: "EDK2", pattern: "(?:UEFI firmware \\(version|EDK II|Tianocore/EDK2|BdsDxe: loading Boot)", stage: 2, tone: "firmware" },
  { id: "opensbi", title: "OpenSBI", pattern: "^\\s*(?:\\[[^\\]]*\\]\\s*)?OpenSBI v\\d+\\.\\d+", stage: 2, tone: "firmware" },
  { id: "uboot", title: "U-Boot", pattern: "U-Boot \\d{4}\\.\\d{2}(?:[-.\\w+]*)? \\(", stage: 3, tone: "loader" },
  { id: "linux", title: "Linux", pattern: "Linux version \\d+\\.\\d+[\\w.+~-]* \\(", stage: 4, tone: "kernel" }
];
function findBootLines(lines, base, marks, max = 1e5, from = 0) {
  const found = [];
  if (!marks.length) return { marks: found, marksTruncated: false };
  const plain2 = marks.filter((mark) => mark.flags !== "i"), blind = marks.filter((mark) => mark.flags === "i");
  const any = [plain2, blind].map((group, index) => group.length ? new RegExp(group.map((mark) => `(?:${mark.pattern})`).join("|"), index ? "i" : "") : null);
  const each = marks.map((mark) => new RegExp(mark.pattern, mark.flags ?? ""));
  let truncated = false;
  for (let index = Math.max(0, from - base); index < lines.length; index++) {
    const line = lines.at(index);
    if (!any.some((rx) => rx?.test(line))) continue;
    const which = each.findIndex((rx) => rx.test(line));
    if (found.length >= max) {
      truncated = true;
      break;
    }
    found.push({ line: base + index, id: marks[which].id, text: line.slice(0, 200) });
  }
  return { marks: found, marksTruncated: truncated };
}

// core/src/core/boot-log.ts
function badBoot(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? null : `boot \u8981\u5199\u6B63\u6574\u6570\uFF1A${String(value)}`;
}
function groupBootLines(lines, marks) {
  const stage = new Map(marks.map((mark) => [mark.id, mark.stage]));
  const boots = [];
  let last = Infinity;
  for (const found of lines) {
    const at = stage.get(found.id) ?? 0;
    if (!boots.length || at <= last) boots.push([]);
    boots.at(-1).push(found);
    last = at;
  }
  return boots;
}
function lastBoots(lines, marks, count) {
  const boots = groupBootLines(lines, marks);
  return count >= boots.length ? boots : boots.slice(-count);
}
function bootStartLine(marks, defs, count) {
  const selected = lastBoots(marks, defs, count);
  return selected[0]?.[0]?.line ?? null;
}
function bootSliceLines(lines, marks, count) {
  const found = findBootLines({ length: lines.length, at: (index) => lines[index] }, 0, marks).marks;
  const start = bootStartLine(found, marks, count);
  return start === null ? [...lines] : lines.slice(start);
}

// core/src/core/human.ts
var STATUSES = ["open", "done", "canceled"];
var TABLE = `
  CREATE TABLE IF NOT EXISTS human_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL, updated_at TEXT NOT NULL, actor TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'task', title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
    context TEXT, task_key TEXT, status TEXT NOT NULL DEFAULT 'open',
    resolution TEXT, resolved_at TEXT, resolved_by TEXT,
    subject TEXT, source TEXT NOT NULL DEFAULT 'ask'
  );
  CREATE INDEX IF NOT EXISTS human_requests_status ON human_requests(status, id);
  CREATE UNIQUE INDEX IF NOT EXISTS human_requests_key ON human_requests(actor, task_key)
    WHERE task_key IS NOT NULL AND status = 'open';
`;
var ADDED = [
  ["human_requests", "subject", "TEXT"],
  ["human_requests", "source", "TEXT NOT NULL DEFAULT 'ask'"]
];
var isStatus = (value) => STATUSES.includes(value);
var oneLine = (text2) => text2.replace(/\s+/g, " ").trim();
var cleaned = (text2) => text2.replace(/\r\n?/g, "\n").trim();
var toRequest = (row) => ({
  id: Number(row.id),
  at: String(row.at),
  updatedAt: String(row.updated_at),
  actor: String(row.actor),
  kind: String(row.kind),
  title: String(row.title),
  body: String(row.body),
  context: row.context === null || row.context === void 0 ? null : JSON.parse(String(row.context)),
  status: row.status,
  resolution: str(row.resolution),
  resolvedAt: str(row.resolved_at),
  resolvedBy: str(row.resolved_by),
  subject: str(row.subject),
  source: row.source === null || row.source === void 0 ? "ask" : String(row.source)
});
function humanArchive(kernel) {
  kernel.schema(TABLE, ADDED);
  const find = (id) => {
    const row = kernel.db.prepare("SELECT * FROM human_requests WHERE id=?").get(id);
    return row ? toRequest(row) : null;
  };
  const list = (status, limit = 100) => (status ? kernel.db.prepare("SELECT * FROM human_requests WHERE status=? ORDER BY id DESC LIMIT ?").all(status, limit) : kernel.db.prepare("SELECT * FROM human_requests ORDER BY id DESC LIMIT ?").all(limit)).map(toRequest);
  const count = () => Number(kernel.db.prepare(`SELECT count(*) AS n FROM human_requests WHERE status='open'`).get()?.n ?? 0);
  const openByActorKey = (actor, key) => {
    const row = kernel.db.prepare(`SELECT * FROM human_requests WHERE actor=? AND task_key=? AND status='open' ORDER BY id DESC LIMIT 1`).get(actor, key);
    return row ? toRequest(row) : null;
  };
  const openBySubject = (subject) => {
    const row = kernel.db.prepare(`SELECT * FROM human_requests WHERE subject=? AND status='open' ORDER BY id DESC LIMIT 1`).get(subject);
    return row ? toRequest(row) : null;
  };
  const resolve = (id, status, by, note = null) => {
    const before = find(id);
    if (!before) return null;
    const now = kernel.iso();
    const reopening = status === "open";
    kernel.db.prepare("UPDATE human_requests SET status=?, resolution=?, resolved_at=?, resolved_by=?, updated_at=? WHERE id=?").run(status, reopening ? null : note ?? before.resolution, reopening ? null : now, reopening ? null : by, now, id);
    kernel.changed(null);
    return find(id);
  };
  const close = (subject, status, by, note = null) => {
    const open3 = openBySubject(subject);
    return open3 ? resolve(open3.id, status, by, note) : null;
  };
  return {
    isStatus,
    count,
    find: (id) => find(id),
    list,
    inbox: (shown = 50) => ({ open: count(), items: list("open", shown) }),
    resolve,
    close,
    /** The ask about a board follows the board's name: a person renamed it while it waited for someone. */
    rename(from, to) {
      const before = `board:${from}`;
      if (!kernel.db.prepare("SELECT id FROM human_requests WHERE subject=? LIMIT 1").get(before)) return;
      kernel.db.prepare("UPDATE human_requests SET subject=? WHERE subject=?").run(`board:${to}`, before);
      kernel.changed(null);
    },
    /**
     * File a request. With a `subject`, an open request about that subject is updated in place (the ask changed) and
     * returned; with a `key`, one open request per actor and key is kept, as the API promises. Otherwise a new row.
     */
    file(ask) {
      const now = kernel.iso();
      const title = (oneLine(ask.title ?? "") || oneLine((ask.body ?? "").split("\n")[0] ?? "")).slice(0, 200);
      const body = ask.body === void 0 ? "" : cleaned(ask.body);
      const kind = (ask.kind && oneLine(ask.kind) ? oneLine(ask.kind) : "task").slice(0, 40);
      const context = ask.context === void 0 || ask.context === null ? null : JSON.stringify(ask.context);
      const key = ask.key ? String(ask.key).trim().slice(0, 120) : null;
      const subject = ask.subject ? String(ask.subject).trim().slice(0, 200) : null;
      const source = ask.source ? String(ask.source).slice(0, 40) : "ask";
      if (subject) {
        const open3 = openBySubject(subject);
        if (open3 && open3.title === title && open3.body === body) return open3;
        if (open3) {
          kernel.db.prepare("UPDATE human_requests SET title=?, body=?, kind=?, context=?, updated_at=? WHERE id=?").run(title, body, kind, context, now, open3.id);
          kernel.changed(null);
          return find(open3.id);
        }
      }
      if (key) {
        const existing = openByActorKey(ask.actor, key);
        if (existing) return existing;
      }
      const result = kernel.db.prepare("INSERT INTO human_requests(at, updated_at, actor, kind, title, body, context, task_key, subject, source) VALUES(?,?,?,?,?,?,?,?,?,?)").run(now, now, ask.actor, kind, title, body, context, key, subject, source);
      kernel.changed(null);
      return find(Number(result.lastInsertRowid));
    }
  };
}

// src/ui/api.ts
var ApiError = class extends Error {
  constructor(status, message, code = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
  status;
  code;
};
var isCancelled = (error) => error instanceof ApiError && error.code === "cancelled";
function refusal(status, text2) {
  try {
    const body = JSON.parse(text2);
    return new ApiError(status, body.error ?? text2, typeof body.code === "string" ? body.code : null);
  } catch {
    return new ApiError(status, text2);
  }
}
var USER_KEY = "boards.user";
var identity = {
  get: () => localStorage.getItem(USER_KEY) ?? "",
  set: (name) => name ? localStorage.setItem(USER_KEY, name) : localStorage.removeItem(USER_KEY)
};
var fetched = /* @__PURE__ */ new Set();
var tellFetched = () => queueMicrotask(() => {
  for (const listener of fetched) listener();
});
var READ_RETRY_MS = [200, 300, 500, 1e3, 2e3, 3e3, 5e3, 8e3, 1e4];
var AWAY = /* @__PURE__ */ new Set([502, 503, 504]);
async function call(method, path, body, signal, options = {}) {
  const user = identity.get();
  const run = options.follow ? newRunId() : null;
  const send = () => fetch(path, {
    method,
    headers: { ...body === void 0 ? {} : { "Content-Type": "application/json" }, ...user ? { "X-Boards-User": user } : {}, ...run ? { "x-boards-run": run } : {} },
    body: body === void 0 ? void 0 : JSON.stringify(body),
    ...signal ? { signal } : {}
  });
  let response;
  let text2 = null;
  for (let attempt = 0; ; attempt++) {
    const last = method !== "GET" || attempt >= READ_RETRY_MS.length;
    try {
      response = await send();
    } catch (error) {
      if (run && !signal?.aborted) {
        const ended = await followRun(run, void 0, signal);
        if (ended) {
          if (!options.quiet) tellFetched();
          return { output: ended.message, message: ended.message, followed: run };
        }
      }
      if (signal?.aborted) throw error;
      if (last) throw error;
      await new Promise((resolve) => setTimeout(resolve, READ_RETRY_MS[attempt]));
      continue;
    }
    if (last || !AWAY.has(response.status)) break;
    text2 = await response.text();
    if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
    if (refusal(response.status, text2).code) break;
    text2 = null;
    await new Promise((resolve) => setTimeout(resolve, READ_RETRY_MS[attempt]));
  }
  text2 ??= await response.text();
  if (!response.ok) throw refusal(response.status, text2);
  const value = (response.headers.get("content-type") ?? "").includes("json") ? JSON.parse(text2) : text2;
  if (!options.quiet) tellFetched();
  return value;
}
var STREAM_RETRY_MS = [300, 700, 1500, 3e3, 6e3, 1e4, 1e4];
var FOLLOW_MS = 2e3;
var FOLLOW_QUIET_MS = 10 * 6e4;
var newRunId = () => Array.from({ length: 24 }, () => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[Math.floor(Math.random() * 64)]).join("");
async function followRun(id, sink = { line: () => {
} }, signal) {
  let said, heard = Date.now();
  for (; ; ) {
    if (signal?.aborted) return null;
    let run;
    try {
      run = await call("GET", `api/run?id=${encodeURIComponent(id)}`, void 0, signal);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 501)) return null;
      throw error;
    }
    if (typeof run?.status !== "string") return null;
    if (run.status === "succeeded") return { ok: true, message: run.message ?? "" };
    if (run.status === "cancelled") throw new ApiError(409, run.message ?? "\u5DF2\u53D6\u6D88", "cancelled");
    if (run.status === "failed") throw new ApiError(502, run.message ?? "\u5931\u8D25\u4E86", "hardware");
    if (run.status === "interrupted") throw new ApiError(503, run.message ?? "\u88AB\u6253\u65AD\u4E86", "interrupted");
    if (run.line !== null && run.line !== said) {
      sink.line(run.line);
      said = run.line;
      heard = Date.now();
    } else if (Date.now() - heard > FOLLOW_QUIET_MS) throw new ApiError(504, `\u8FD9\u6B21\u8FD0\u884C ${Math.round(FOLLOW_QUIET_MS / 6e4)} \u5206\u949F\u6CA1\u6709\u65B0\u8FDB\u5C55\u4E86\uFF1B\u5B83\u5728 boardd \u91CC\u63A5\u7740\u8DD1\uFF0C\u4E0D\u7528\u518D\u7B49\u8FD9\u4E2A\u9875\u9762`, "timeout");
    await new Promise((resolve) => setTimeout(resolve, FOLLOW_MS));
  }
}
async function stream(path, body, sink, signal) {
  const user = identity.get();
  const run = newRunId();
  const headers = { "Content-Type": "application/json", ...user ? { "X-Boards-User": user } : {}, "x-boards-run": run };
  const response = await (async () => {
    const text2 = JSON.stringify(body);
    for (let attempt = 0; ; attempt++) {
      let answer;
      try {
        answer = await fetch(path, { method: "POST", headers, body: text2, signal });
      } catch (error) {
        if (signal?.aborted) throw error;
        const ended2 = await followRun(run, sink, signal);
        if (ended2) return ended2;
        throw error;
      }
      if (answer.ok && answer.body) return answer;
      const said = await answer.text();
      if (attempt >= STREAM_RETRY_MS.length || !AWAY.has(answer.status) || refusal(answer.status, said).code) throw refusal(answer.status, said);
      await new Promise((resolve) => setTimeout(resolve, STREAM_RETRY_MS[attempt]));
    }
  })();
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = "";
  let exited = false;
  try {
    for (; ; ) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let at;
      while ((at = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        const event = /^event: (.*)$/m.exec(block)?.[1];
        const data = block.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("\n");
        if (!data) continue;
        const parsed = JSON.parse(data);
        if (event === "out") sink.line(String(parsed.text ?? ""));
        else if (event === "exit") {
          exited = true;
          if (!parsed.ok) throw new Error(parsed.message);
          return parsed;
        }
      }
    }
  } catch (error) {
    if (exited || signal?.aborted) throw error;
    const ended2 = await followRun(run, sink, signal);
    if (ended2) return ended2;
    throw error;
  }
  const ended = await followRun(run, sink, signal);
  if (ended) return ended;
  throw new Error("\u8FDE\u63A5\u65AD\u4E86\uFF0C\u6CA1\u6536\u5230\u7ED3\u679C");
}
var modelsCache = null;
var modelsRead = null;
var modelsEpoch = 0;
function readModels() {
  if (modelsCache) return Promise.resolve(modelsCache);
  if (modelsRead) return modelsRead;
  const epoch = modelsEpoch;
  modelsRead = call("GET", "api/models").then((out) => {
    const list = out?.models ?? [];
    if (epoch === modelsEpoch) {
      modelsCache = list;
      modelsRead = null;
    }
    return list;
  }).catch((error) => {
    if (epoch === modelsEpoch) modelsRead = null;
    throw error;
  });
  return modelsRead;
}
var api = {
  /**
   * boardd's whole state: the core's `State`, and each module's own part under its id (`lab.addState` on the server
   * side). A frontend hands the whole thing to the modules' views; each module's `own` picks its part.
   */
  state: () => call("GET", "api/state"),
  board: (name) => call("GET", `api/board?name=${encodeURIComponent(name)}`),
  /** A run's complete log (backend-reported command sequences and output), the lines after `since`. */
  runLog: (id, since = 0) => call("GET", `api/run/log?id=${encodeURIComponent(id)}&since=${since}`, void 0, void 0, { quiet: true }),
  /** A run's state by its id. */
  run: (id) => call("GET", `api/run?id=${encodeURIComponent(id)}`, void 0, void 0, { quiet: true }),
  /** Models people typed in themselves, most recent first: read once per page, `refresh` to read again. */
  models: (refresh = false) => {
    if (refresh) {
      modelsEpoch++;
      modelsCache = null;
      modelsRead = null;
    }
    return readModels();
  },
  /** Rename a board everywhere (backend names, lock, queue, history); returns the name it has afterwards. */
  renameBoard: (name, to) => call("POST", "api/board/rename", { board: name, name: to }),
  /** Set a board's model, or clear it with null; a set one is remembered for the model list. */
  setModel: async (name, product) => {
    const out = await call("POST", "api/board", { name, product });
    modelsEpoch++;
    modelsCache = null;
    modelsRead = null;
    return out;
  },
  /** Set a board's note (what it is being used for right now), or clear it with null. */
  setNotes: (name, notes) => call("POST", "api/board", { name, notes: notes?.trim() ? notes.trim() : null }),
  /** Recent actions and leases; `kind` keeps one kind (a flash's history, say). A page that shows the history reads it on
   *  every refresh, so the read is not announced as a fetch: that announcement is what a read of the page's own data
   *  uses to redraw, and a history page redrawing on its own read would ask again, forever. */
  history: (options = {}) => {
    const query = new URLSearchParams({ ...options.limit ? { limit: String(options.limit) } : {}, ...options.kind ? { kind: options.kind } : {} });
    return call("GET", `api/history${query.size ? `?${query}` : ""}`, void 0, void 0, { quiet: true });
  },
  lock: (board, purpose) => call("POST", "api/lock", { board, purpose }),
  queue: (board, purpose) => call("POST", "api/lock", { board, purpose, queue: "join" }),
  unqueue: (board) => call("POST", "api/unqueue", { board }),
  unlock: (board) => call("POST", "api/unlock", { board }),
  steal: (board, reason) => call("POST", "api/steal", { board, reason }),
  /** A person takes a board someone else holds, for one operation: boardd gives it back to nobody once that ends. */
  /** Step in on a board for one operation beside whoever holds it: the lock stays theirs, and this ends with that one operation. */
  takeOver: (board) => call("POST", "api/take-over", { board }),
  /** The old name of `takeOver`, for pages loaded from a boardd that has not restarted since it was renamed. */
  forceTake: (board) => call("POST", "api/take-over", { board }),
  /** A run boardd keeps: a connection cut under it is followed by its run id. */
  reset: (board) => call("POST", "api/reset", { board }, void 0, { follow: true }),
  channels: (board) => call("GET", `api/relay?board=${encodeURIComponent(board)}`),
  setChannel: (board, channel, action2, ms) => call("POST", "api/relay", { board, channel, action: action2, ms: ms ?? void 0 }),
  /** A chip's serial configuration: its current speed, presets, and whether its backend can change it (read-only). */
  serialConfig: (board, die) => {
    const query = new URLSearchParams({ board });
    if (die) query.set("die", die);
    return call("GET", `api/serial/config?${query}`);
  },
  /** Switch a chip's serial line speed once under the board's lock; the backend verifies and rolls back on failure. */
  setSerialBaud: (board, baud, die) => call("POST", "api/serial/config", { board, die, baud }),
  confirm: (board, request) => call("POST", "api/confirm", { board, request: request ?? void 0 }),
  /** Answer an agent waiting for a board a person holds: let it have the board, or keep it. */
  answerYield: (board, action2) => call("POST", "api/yields", { board, action: action2 }),
  /** Stop what boardd is doing to a board or a lab (`lab:<id>`): whatever `busy.cancellable` says can be stopped. */
  /** It says it stops once the current step ends: `message` says so in boardd's words. */
  cancel: (target) => call("POST", "api/cancel", { target }),
  cancelBoard: (board) => call("POST", "api/board/cancel", { board }),
  /** The ways a board's backend starts an SDK, as it reports them: id, title, ready, why not, whether it writes storage. */
  bootMethods: (board, sdk) => call("GET", `api/boot/methods?board=${encodeURIComponent(board)}&sdk=${encodeURIComponent(sdk)}`),
  /** Start a board from an SDK's build in a way the backend names (`BootMethod.id`), optionally stopping early (`brk`). */
  bootSdk: (board, sdk, method, brk, variant) => call("POST", "api/boot/sdk", { board, sdk, method, ...brk ? { brk } : {}, ...variant ? { variant } : {} }, void 0, { follow: true }),
  /** What a way offers: where it can stop early and its variants (both empty when it has none). */
  bootOptions: (board, sdk, method) => call("GET", `api/boot/options?board=${encodeURIComponent(board)}&sdk=${encodeURIComponent(sdk)}${method ? `&method=${encodeURIComponent(method)}` : ""}`),
  /** The tools a board's backend can write a package with (empty: the backend picks one, and a person names none). */
  flashTools: (board) => call("GET", `api/flash/tools?board=${encodeURIComponent(board)}`),
  /** Flash a package: a `url` the board's backend downloads itself, a file sent to boardd (its `sha256`, see upload.ts), or an image of a market by its place there; only the chosen partitions when given, and a reset after when asked. Which layouts the board's media get is the backend's own choice. */
  flashPackage: (board, input) => call("POST", "api/flash/package", { board, ...input }, void 0, { follow: true }),
  /** What a package would write, medium by medium, without touching the board: the backend's progress (fetching the package) goes to `line`. */
  flashPlan: async (board, input, line, signal) => {
    const done = await stream("api/flash/plan", { board, ...input }, { line }, signal);
    if (!done.plan) throw new Error("\u770B\u4E0D\u4E86\u5237\u673A\u5305\u91CC\u6709\u4EC0\u4E48");
    return done.plan;
  },
  /** How much boardd's file store holds: kept files, what is still arriving, its bound, the disk's free space. */
  filesUsage: () => call("GET", "api/files/usage"),
  /** The image markets that are set up, and why one cannot be used when it cannot. */
  markets: () => call("GET", "api/markets"),
  /** One folder of a market, newest first; `soc` keeps that SoC's entries, `board` marks what that board cannot take, `refresh` reads the market again instead of using the minute's cache. */
  marketFolder: (market, path = "", options = {}) => {
    const query = new URLSearchParams({ path });
    if (options.soc) query.set("soc", options.soc);
    if (options.refresh) query.set("refresh", "1");
    if (options.board) query.set("board", options.board);
    return call("GET", `api/markets/${encodeURIComponent(market)}/list?${query}`);
  },
  /** A market searched whole: the images whose name has `text`, and the folders leading to them, in the tree's order. */
  marketSearch: (market, text2, options = {}) => {
    const query = new URLSearchParams({ q: text2 });
    if (options.soc) query.set("soc", options.soc);
    if (options.board) query.set("board", options.board);
    if (options.refresh) query.set("refresh", "1");
    return call("GET", `api/markets/${encodeURIComponent(market)}/search?${query}`, void 0, options.signal);
  },
  /** The boards an image could be flashed onto: yours first, then free ones, then the rest with why not. */
  marketTargets: (market, path) => call("GET", `api/markets/${encodeURIComponent(market)}/targets?path=${encodeURIComponent(path)}`),
  /** Restart a board into its boot ROM's download mode. */
  download: (board) => call("POST", "api/download", { board }, void 0, { follow: true }),
  /** Keystrokes for the online console, sent as they are. */
  // People on the page type without the lock (agents use the CLI and need it).
  input: (board, die, data) => call("POST", "api/console/input", { board, die, data, human: true }),
  // Fire and forget: the console stream already shows the output, so the request does not wait for any.
  send: (board, die, text2) => call("POST", "api/send", { board, die, text: text2, newline: true, timeoutMs: 0 }),
  proposals: (ids, decision, names) => call("POST", "api/proposals", { ids, decision, names }),
  /** A person saw that boardd restored its database from a copy: the state stops reporting it. */
  acknowledgeRestore: () => call("POST", "api/database/acknowledge", {}),
  // The password goes only when typed; leaving it empty keeps the stored one.
  configureLab: (input) => call("POST", "api/labs", { ...input, password: input.password || void 0 }),
  testLab: (id) => call("POST", "api/labs/test", { id }),
  /** The kinds of lab modules offer, and which module offers each (so a module lists only its own when adding one). */
  labKinds: () => call("GET", "api/labs/kinds"),
  /** Add a lab of a kind under a new id; it starts off, for its module to set up on the same page. */
  addLab: (id, kind) => call("POST", "api/labs/add", { id, kind }),
  /** Remove a lab added at runtime: its boards go with it, so none may be held. */
  removeLab: (id) => call("POST", "api/labs/remove", { id }),
  refresh: (board, options) => call("POST", "api/boards/refresh", { board, ...options }),
  rebuildLab: (id, host, keepInUse = false) => call("POST", "api/labs/rebuild", { id, host, confirmed: true, keepInUse }, void 0, { follow: true }),
  discoverMethods: (id, context = {}) => {
    const query = new URLSearchParams({ id });
    if (context.host) query.set("host", context.host);
    if (context.slot) query.set("slot", context.slot);
    return call("GET", `api/labs/discover/methods?${query}`);
  },
  discoverLab: (id, request) => call("POST", "api/labs/discover", { id, confirmed: true, ...request }),
  cancelDiscovery: (id) => call("POST", "api/labs/discover/cancel", { id }),
  /** Register a board a scan cannot see, from a backend's `compose` method (a person says what each role is). */
  composeBoard: (id, request) => call("POST", "api/labs/compose", { id, ...request }),
  labPorts: (id, fresh = false) => call("GET", `api/labs/slots?id=${encodeURIComponent(id)}${fresh ? "&fresh=1" : ""}`),
  removeBoard: (name) => call("POST", "api/boards/remove", { name })
};

// src/ui/contract.ts
var custom = (type, data, fallback) => ({ kind: "custom", type, data, fallback });
var text = (value, tone) => ({ kind: "text", text: value, tone });
var notice = (value, tone = "warn") => ({ kind: "text", text: value, tone });
function action(id, label, run, extra = {}) {
  return { kind: "action", id, label, ...extra, async run(input) {
    const out = await run(input);
    return typeof out === "string" ? { message: out } : out ?? {};
  } };
}
function open(id, label, title, body, extra = {}) {
  return { kind: "open", id, label, title, body, ...extra };
}
function job(id, label, start, extra = {}) {
  return { kind: "job", id, label, ...extra, async start(input, sink, signal) {
    const out = await start(input, sink, signal);
    return typeof out === "string" ? { message: out } : out ?? {};
  } };
}
function plain(value) {
  const one = (part) => typeof part === "string" ? part : "code" in part ? part.code : "strong" in part ? part.strong : "link" in part ? part.link : "muted" in part ? part.muted : part.time;
  return Array.isArray(value) ? value.map(one).join("") : one(value);
}

// src/ui/alerts.ts
var BUS_PAGE = "alerts";
var TOPICS = ["failed", "attention", "aging", "free", "granted", "stolen"];
var TOPIC_TEXT = {
  failed: "\u5931\u8D25",
  attention: "\u7B49\u4EBA",
  aging: "\u8001\u5316",
  free: "\u7A7A\u95F2",
  granted: "\u62FF\u9501",
  stolen: "\u88AB\u62A2"
};
var alerts = (limit = 50, signal) => call("GET", `api/alerts?limit=${limit}`, void 0, signal);
var isTopic = (topic) => TOPICS.includes(topic);

// src/ui/events.ts
var MAX_RETRY_MS = 15e3;
var CONNECT_MS = 15e3;
var QUIET_MS = 45e3;
var shared = null;
var CORE_EVENTS = ["changed", "lease-stolen", "lease-granted", "lab-ports", "attention", "sessions-stopped"];
function events(path = "api/events") {
  return shared ??= open2(path);
}
function open2(path) {
  const listeners = /* @__PURE__ */ new Set();
  const named = /* @__PURE__ */ new Set();
  let source = null;
  let live = false, attempts = 0;
  let retry, quiet, waiting;
  const alive = () => {
    window.clearTimeout(quiet);
    window.clearTimeout(waiting);
    quiet = window.setTimeout(drop, QUIET_MS);
  };
  const tell = (name) => {
    for (const listener of listeners) {
      try {
        listener[name]?.();
      } catch (error) {
        console.error(error);
      }
    }
  };
  const closeSource = () => {
    window.clearTimeout(retry);
    window.clearTimeout(quiet);
    window.clearTimeout(waiting);
    source?.close();
    source = null;
  };
  function drop() {
    closeSource();
    if (!listeners.size) {
      live = false;
      return;
    }
    if (live) {
      live = false;
      tell("lost");
    }
    retry = window.setTimeout(connect, Math.min(500 * 2 ** attempts++, MAX_RETRY_MS));
  }
  const accept = (name) => (event) => {
    if (!source) return;
    alive();
    if (name === "ping") return;
    const data = event;
    let value = data.data;
    try {
      value = JSON.parse(String(data.data));
    } catch {
    }
    for (const listener of listeners) {
      try {
        listener.event(name, value);
      } catch (error) {
        console.error(error);
      }
    }
  };
  function connect() {
    if (!listeners.size) return;
    window.clearTimeout(retry);
    source?.close();
    let stream2;
    try {
      stream2 = new EventSource(path);
    } catch (error) {
      console.error(error);
      schedule();
      return;
    }
    source = stream2;
    window.clearTimeout(waiting);
    waiting = window.setTimeout(() => {
      if (stream2 === source && !live) drop();
    }, CONNECT_MS);
    stream2.onopen = () => {
      if (stream2 !== source) return;
      attempts = 0;
      alive();
      if (!live) {
        live = true;
        tell("back");
      }
    };
    stream2.onerror = () => {
      if (stream2 === source) drop();
    };
    stream2.onmessage = accept("message");
    for (const name of named) stream2.addEventListener(name, accept(name));
    stream2.addEventListener("ping", accept("ping"));
  }
  const schedule = () => {
    retry = window.setTimeout(connect, Math.min(500 * 2 ** attempts++, MAX_RETRY_MS));
  };
  const hear = (name) => {
    if (named.has(name)) return;
    named.add(name);
    source?.addEventListener(name, accept(name));
  };
  const wake = () => {
    if (!listeners.size) return;
    if (source) closeSource();
    attempts = 0;
    connect();
  };
  const onVisible = () => {
    if (document.visibilityState === "visible") wake();
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", wake);
  return {
    listen(handlers) {
      for (const name of handlers.names ?? []) hear(name);
      listeners.add(handlers);
      if (!source) connect();
      return () => {
        listeners.delete(handlers);
        if (listeners.size) return;
        document.removeEventListener("visibilitychange", onVisible);
        window.removeEventListener("online", wake);
        closeSource();
        live = false;
        shared = null;
      };
    }
  };
}

// src/ui/labs.ts
var LABS_EXTRA = "labs.module";
function labsOf(state, module) {
  return state.labs.filter((lab) => lab.module === module);
}
var configurable = (lab) => Object.keys(lab.fields).length > 0;
function settingsForm(lab) {
  const values = lab.values ?? {};
  const fields = Object.entries(lab.fields).filter(([, field]) => !!field).map(([key, field]) => {
    const secret = key === "password" || field.secret === true;
    const placeholder = key === "password" && lab.hasPassword ? "\u5DF2\u4FDD\u5B58\uFF0C\u7559\u7A7A\u4E0D\u6539" : key === "jump" ? lab.defaultJump ?? field.placeholder ?? void 0 : field.placeholder ?? void 0;
    return { kind: "text", id: `field.${key}`, label: field.label, initial: secret ? "" : values[key] ?? "", placeholder, required: field.required && !secret, wide: false };
  });
  return [{
    kind: "form",
    fields: [
      ...fields,
      { kind: "text", id: "devices", label: "\u53EA\u5217\u8FD9\u4E9B\u677F\u5B50", initial: lab.devices ?? "", placeholder: "\u8BBE\u5907\u540D\u6216\u5E26 * \u7684\u6A21\u5F0F\uFF0C\u7A7A\u683C\u5206\u5F00\uFF1B\u7559\u7A7A\u5217\u51FA\u5168\u90E8", wide: true },
      { kind: "switch", id: "enabled", label: "\u4F7F\u7528\u8FD9\u4E2A\u5B9E\u9A8C\u5BA4\uFF08\u4FDD\u5B58\u65F6\u9A8C\u8BC1\u5E76\u6253\u5F00\uFF09", initial: lab.enabled }
    ],
    submitLabel: "\u4FDD\u5B58\u5E76\u9A8C\u8BC1",
    submit: action("save", "\u4FDD\u5B58\u5E76\u9A8C\u8BC1", async (input) => {
      const typed = Object.fromEntries(Object.keys(lab.fields).map((key) => [key, String(input[`field.${key}`] ?? "")]));
      const next = await api.configureLab({
        id: lab.id,
        enabled: input.enabled === true,
        devices: String(input.devices ?? ""),
        url: typed.url ?? "",
        username: typed.username ?? "",
        jump: typed.jump ?? "",
        password: typed.password || void 0,
        fields: Object.keys(lab.fields).some((key) => lab.fields[key]?.custom) ? Object.fromEntries(Object.entries(typed).filter(([key]) => lab.fields[key]?.custom)) : void 0
      });
      if (next.verifyOk === false) return { message: `\u4FDD\u5B58\u4E86\uFF0C\u4F46\u8FDE\u4E0D\u4E0A\uFF1A${next.verifyMessage ?? ""}` };
      return { message: `\u4FDD\u5B58\u4E86${next.enabled ? "\uFF0C\u6253\u5F00\u4E86" : ""}${next.verifyMessage ? `\uFF1A${next.verifyMessage}` : ""}` };
    }, { intent: "primary" }),
    note: "\u7559\u7A7A\u7684\u5BC6\u7801\u4FDD\u6301\u5DF2\u4FDD\u5B58\u7684\u90A3\u4E2A\u3002"
  }];
}
function settingsDialog(lab) {
  const body = [];
  if (configurable(lab)) body.push(text("\u8FD9\u91CC\u7684\u6BCF\u4E00\u9879\u90FD\u7531\u8FD9\u4E2A\u5B9E\u9A8C\u5BA4\u7684\u6A21\u5757\u58F0\u660E\uFF1B\u7559\u7A7A\u7684\u5BC6\u7801\u4FDD\u6301\u5DF2\u4FDD\u5B58\u7684\u90A3\u4E2A\u3002"), ...settingsForm(lab));
  else body.push(notice("\u8FD9\u4E2A\u5B9E\u9A8C\u5BA4\u6CA1\u6709\u80FD\u5728\u8FD9\u91CC\u586B\u7684\u8BBF\u95EE\u8BBE\u7F6E\uFF1A\u5B83\u6309\u81EA\u5DF1\u6A21\u5757\u7684\u9875\u9762\u8BBE\u7F6E\u3002", "neutral"));
  if (lab.verifiedAt) body.push(text([lab.verifyOk ? "\u4E0A\u6B21\u9A8C\u8BC1\u901A\u8FC7\uFF1A" : "\u4E0A\u6B21\u9A8C\u8BC1\u5931\u8D25\uFF1A", lab.verifyMessage ?? "", " \xB7 ", { time: lab.verifiedAt }]));
  return body;
}
var switchOperation = (lab) => action(`switch-${lab.id}`, lab.enabled ? "\u5173\u95ED" : "\u6253\u5F00", async () => {
  const values = Object.fromEntries(Object.keys(lab.fields).map((key) => [key, (lab.values ?? {})[key] ?? ""]));
  const next = await api.configureLab({
    id: lab.id,
    enabled: !lab.enabled,
    url: lab.url ?? "",
    username: lab.username ?? "",
    jump: lab.jump ?? "",
    devices: lab.devices ?? "",
    fields: Object.keys(lab.fields).some((key) => lab.fields[key]?.custom) ? values : void 0
  });
  return next.enabled ? `\u6253\u5F00\u4E86 ${lab.id}${next.verifyMessage ? `\uFF1A${next.verifyMessage}` : ""}` : `\u5173\u6389\u4E86 ${lab.id}\uFF1A\u5B83\u7684\u677F\u5B50\u4ECE\u5217\u8868\u91CC\u53BB\u6389`;
});
function labRow(section, lab) {
  const where = [lab.kind, lab.url?.replace(/^[a-z0-9]+\+/, "") ?? "\u8FD8\u6CA1\u8BBE\u7F6E", ...lab.verifyMessage ? [lab.verifyMessage] : [], ...lab.hosts.length ? [`${lab.hosts.length} \u53F0\u4E3B\u673A`] : []].join(" \xB7 ");
  return {
    key: lab.id,
    title: lab.id,
    description: section.describe ? section.describe(lab) ?? where : where,
    status: lab.busy ? { tone: "neutral", text: lab.busy.line ? `${lab.busy.label}\uFF1A${lab.busy.line.slice(0, 60)}` : `${lab.busy.label}\u2026` } : !lab.enabled ? { tone: "warn", text: "\u5173\u7740" } : lab.verifyOk === false ? { tone: "error", text: "\u8FDE\u4E0D\u4E0A" } : { tone: "ok", text: lab.verifiedAt ? "\u5728\u7528" : "\u6CA1\u7528\u8FC7" },
    actions: [
      ...section.actions?.(lab) ?? [],
      ...configurable(lab) ? [open(`settings-${lab.id}`, "\u8BBE\u7F6E", `${lab.id} \u7684\u8BBE\u7F6E`, () => settingsDialog(lab))] : [],
      switchOperation(lab),
      action(`test-${lab.id}`, "\u91CD\u65B0\u9A8C\u8BC1", async () => {
        const next = await api.testLab(lab.id);
        if (next.verifyOk === false) throw new Error(next.verifyMessage ?? "\u8FDE\u4E0D\u4E0A");
        return next.verifyMessage ? `\u8FDE\u4E0A\u4E86\uFF1A${next.verifyMessage}` : "\u8FDE\u4E0A\u4E86";
      }),
      ...lab.addedAs && section.removal !== false ? [action(`remove-${lab.id}`, "\u5220\u9664", async () => {
        await api.removeLab(lab.id);
        return `\u5220\u9664\u4E86\u5B9E\u9A8C\u5BA4 ${lab.id}`;
      }, { intent: "danger", confirm: { title: `\u5220\u9664\u5B9E\u9A8C\u5BA4 ${lab.id}`, body: "\u5B83\u7684\u677F\u5B50\u4ECE boardlab \u91CC\u53BB\u6389\u3002\u6709\u4EBA\u62FF\u7740\u5B83\u7684\u677F\u5B50\u65F6\u4E0D\u80FD\u5220\u3002", action: "\u5220\u9664" } })] : []
    ]
  };
}
async function addDialog(module) {
  const mine = (await api.labKinds()).filter((kind) => kind.module === module);
  if (!mine.length) return [notice("\u8FD9\u4E2A\u6A21\u5757\u6CA1\u6709\u80FD\u5728\u9875\u9762\u4E0A\u6DFB\u52A0\u7684\u5B9E\u9A8C\u5BA4\u79CD\u7C7B\uFF1A\u5728 boardd \u7684\u914D\u7F6E\u91CC\u5199\u5B83\uFF08\u4F8B\u5982\u4E00\u4E2A hub \u7684\u5404\u53F0\u4E3B\u673A\uFF09\u3002", "neutral")];
  return [{
    kind: "form",
    fields: [
      { kind: "text", id: "id", label: "\u540D\u5B57", placeholder: "\u4F8B\u5982 bench-a\uFF08\u5B57\u6BCD\u3001\u6570\u5B57\u3001\u6A2A\u7EBF\u3001\u4E0B\u5212\u7EBF\uFF09", required: true },
      ...mine.length > 1 ? [{ kind: "choice", id: "kind", label: "\u79CD\u7C7B", initial: mine[0].kind, options: mine.map((kind) => ({ value: kind.kind, label: `${kind.title}\uFF1A${kind.about}` })) }] : []
    ],
    submitLabel: "\u6DFB\u52A0",
    submit: action("add-lab", "\u6DFB\u52A0", async (input) => {
      const lab = await api.addLab(String(input.id ?? "").trim(), String(input.kind ?? mine[0].kind));
      return { message: `\u6DFB\u52A0\u4E86\u5B9E\u9A8C\u5BA4 ${lab.id}\uFF1A\u6253\u5F00\u5B83\u7684\u300C\u8BBE\u7F6E\u300D\uFF0C\u586B\u597D\u8BBF\u95EE\u65B9\u5F0F\u3002` };
    }, { intent: "primary" }),
    note: "\u6DFB\u52A0\u540E\u5B83\u5148\u5173\u7740\uFF1A\u6253\u5F00\u5B83\u7684\u8BBE\u7F6E\u586B\u597D\u8BBF\u95EE\u65B9\u5F0F\uFF0C\u4FDD\u5B58\u65F6\u9A8C\u8BC1\u5E76\u6253\u5F00\u3002"
  }];
}
function labsView(state, section) {
  const labs = labsOf(state, section.module);
  const body = [
    ...section.intro ? [text(section.intro)] : [],
    ...labs.length ? [{ kind: "list", items: labs.map((lab) => labRow(section, lab)) }] : [notice(`\u8FD8\u6CA1\u6709\u914D\u7F6E ${section.title}\uFF1A${section.add === false ? "\u5728\u4E0B\u9762\u6DFB\u52A0\u4E00\u4E2A\u3002" : "\u5728\u8FD9\u4E00\u9875\u6DFB\u52A0\u4E00\u4E2A\u3002"}`, "neutral")],
    ...labs.flatMap((lab) => section.details?.(lab) ?? [])
  ];
  if (section.add !== false) {
    const label = section.add?.label ?? "\u6DFB\u52A0";
    body.push({ kind: "actions", actions: [open("add", label, label, () => [], { intent: labs.length ? "default" : "primary", load: () => addDialog(section.module) })] });
  } else body.push(...section.footer ?? []);
  return {
    id: section.id ?? `${section.module}-labs`,
    slot: "settings",
    title: section.title,
    summary: section.summary,
    help: section.help,
    order: section.order,
    status: section.status?.(labs),
    done: section.done ? section.done(labs) : labs.length > 0 && labs.every((lab) => lab.enabled && lab.verifyOk !== false),
    extra: { [LABS_EXTRA]: section.module },
    body
  };
}

// src/ui/help.ts
var help = {
  list: () => call("GET", "api/docs").then((out) => out.docs),
  /** A page by name: boardd's own (`site`), or one a market module brings (`human/boards` — see `View.help`). */
  get: (name) => call("GET", `api/docs/${name.split("/").map(encodeURIComponent).join("/")}`)
};
export {
  ApiError,
  BOARD_NAME,
  BOOT_MARKS,
  BUS_PAGE,
  BoardError,
  BusyError,
  CHANNEL_ACTIONS,
  CORE_EVENTS,
  CancelledError,
  EventStream,
  FileReply,
  HOLDER,
  JUMP,
  LABS_EXTRA,
  RawReply,
  STATUSES,
  StreamTextReply,
  TOPICS,
  TOPIC_TEXT,
  TextReply,
  action,
  alerts,
  api,
  badBoot,
  bootSliceLines,
  bootStartLine,
  call,
  cleaned,
  custom,
  events,
  findBootLines,
  groupBootLines,
  help,
  humanArchive,
  isCancelled,
  isHuman,
  isStatus,
  isTopic,
  job,
  labsOf,
  labsView,
  lastBoots,
  notice,
  noticing,
  oneLine,
  open,
  plain,
  required,
  str,
  stream,
  stripAnsi,
  text
};
//# sourceMappingURL=sdk.browser.js.map
