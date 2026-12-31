// The module page of the Modern frontend: installed modules, the module market and its sources.
//
// It reads boardd's module API directly (/api/modules, /api/modules/sources, /api/modules/market) and shows only what
// boardd reports. The page is the operating view (what is installed, what each one is doing, the actions to change
// that); a module's configuration form, its files, its source URL and the uninstall button live in its 设置 dialog.
// The market arrives from boardd as one module with its source offers (`sources`); this page shows each offer on its
// own, so the same module from two sources is two entries, each with its own install button.
import { action, call, notice, open, text } from "boardlab/ui";

const TYPE_LABELS = { active: "运行中", disabled: "已停用", error: "出错", starting: "启动中" };
const STATUS_TONE = { active: "ok", disabled: "neutral", error: "error", starting: "info" };
const KIND_LABELS = { registry: "市场安装", "local-link": "本地链接", "local-copy": "本地导入", legacy: "旧版安装" };

let known = null;
let problem = null;

const titleOf = (mod) => mod.manifest.ui?.title || mod.manifest.name || mod.manifest.id;
const versionOf = (mod) => mod.installedVersion ?? mod.manifest.version;

const readConfig = async (mod) => {
  const fields = mod.manifest.ui?.fields ?? [];
  if (!fields.length) return {};
  try {
    const answer = await call("GET", `api/modules/config?id=${encodeURIComponent(mod.manifest.id)}`);
    return answer?.config ?? {};
  } catch {
    return {};
  }
};

// boardd lists each module once with a `sources` array of source offers; one entry per (source, module) offer.
const offersOf = (modules) => modules.flatMap((item) => {
  const offers = Array.isArray(item.sources) && item.sources.length
    ? item.sources
    : [{ sourceId: item.sourceId, sourceName: item.sourceName, builtin: item.builtin, latestVersion: item.latestVersion }];
  return offers.map((offer) => ({
    id: item.id,
    name: item.name,
    category: item.category,
    description: item.description,
    author: item.author,
    contracts: item.contracts,
    latestVersion: offer.latestVersion,
    sourceId: offer.sourceId,
    sourceName: offer.sourceName,
    builtin: offer.builtin,
    installed: item.installed,
  }));
});

const load = async ({ refreshMarket = false } = {}) => {
  try {
    const [installed, sourceList, market] = await Promise.all([
      call("GET", "api/modules"),
      call("GET", "api/modules/sources"),
      call("GET", refreshMarket ? "api/modules/market?refresh=1" : "api/modules/market"),
    ]);
    known = {
      modules: installed?.modules ?? [],
      sources: sourceList?.sources ?? [],
      market: offersOf(market?.modules ?? []),
    };
    problem = null;
  } catch (error) {
    problem = error?.message ?? String(error);
  }
  return known;
};

let pending = null;
// The page redraws its views when the shell reads state again (a boardd event, its 30 s read). A page part's own
// `call` does not reach the shell's fetch hook, so the first read tells the shell to redraw the same route instead of
// leaving the page on its reading line; later reads follow boardd's events. A hashchange only redraws when this page is
// the one being shown, so it never pulls another page back to the top.
const nudge = () => {
  try {
    if (location.hash.startsWith("#/p/modules")) window.dispatchEvent(new HashChangeEvent("hashchange"));
  } catch { /* an old browser without HashChangeEvent: the shell's next read draws it */ }
};
const refresh = (options = {}) => {
  if (!pending) {
    pending = load(options).finally(() => {
      pending = null;
      if (options.nudge) nudge();
    });
  }
  return pending;
};

void refresh({ nudge: true });

// ---------- configuration form (shown only in a module's 设置 dialog) ----------

const fieldOf = (field, config) => {
  const key = field.key;
  const label = field.label ?? key;
  const help = field.description ?? undefined;
  switch (field.type) {
    case "password":
      return { kind: "secret", id: key, label, stored: Boolean(config[key]), help };
    case "number":
      return {
        kind: "number", id: key, label, help,
        initial: typeof config[key] === "number" ? config[key] : undefined,
        required: field.required === true,
      };
    case "boolean":
      return { kind: "switch", id: key, label, initial: config[key] === true, help };
    case "text":
      return {
        kind: "code", id: key, label, help, rows: 4,
        initial: typeof config[key] === "string" ? config[key] : "",
        placeholder: field.placeholder ?? undefined,
        required: field.required === true,
      };
    default:
      return {
        kind: "text", id: key, label, help,
        initial: typeof config[key] === "string" ? config[key] : "",
        placeholder: field.placeholder ?? undefined,
        required: field.required === true,
      };
  }
};

const patchOf = (fields, input) => {
  const patch = {};
  for (const field of fields) {
    const key = field.key;
    const value = input[key];
    if (field.type === "password") {
      // A secret already stored stays unless the person types a new one; an empty box never clears it.
      if (typeof value === "string" && value !== "") patch[key] = value;
    } else if (field.type === "boolean") {
      patch[key] = value === true;
    } else if (field.type === "number") {
      if (value !== "" && value !== undefined && value !== null && !Number.isNaN(Number(value))) patch[key] = Number(value);
    } else {
      patch[key] = typeof value === "string" ? value : String(value ?? "");
    }
  }
  return patch;
};

const configForm = (mod, config) => {
  const fields = mod.manifest.ui?.fields ?? [];
  if (!fields.length) return null;
  const id = mod.manifest.id;
  return {
    kind: "form",
    submitLabel: "保存配置",
    fields: fields.map((field) => fieldOf(field, config)),
    submit: action(`config-${id}`, "保存", async (input) => {
      await call("POST", "api/modules/config", { id, config: patchOf(fields, input) });
      await refresh();
      return "配置已保存";
    }, { intent: "primary" }),
  };
};

// ---------- installed modules ----------

const moduleSettingsBody = (mod, config = null) => {
  const manifest = mod.manifest;
  const facts = [
    { label: "标识", value: [{ code: manifest.id }] },
    { label: "版本", value: versionOf(mod) },
    { label: "分类", value: manifest.category },
    { label: "状态", value: TYPE_LABELS[mod.status] ?? mod.status, tone: mod.status === "error" ? "error" : undefined },
  ];
  if (mod.sourceName) facts.push({ label: "来源", value: mod.sourceName });
  if (mod.installKind) facts.push({ label: "安装方式", value: KIND_LABELS[mod.installKind] ?? mod.installKind });
  if (mod.error) facts.push({ label: "原因", value: mod.error, tone: "error" });
  const form = config ? configForm(mod, config) : null;
  const hasFields = (manifest.ui?.fields ?? []).length > 0;
  return [
    ...(manifest.description ? [text(manifest.description)] : []),
    ...(mod.status === "error" && mod.error ? [notice(mod.error, "error")] : []),
    ...(mod.enabled === false && mod.status !== "disabled" ? [notice("模块已停用，不提供能力。", "neutral")] : []),
    { kind: "facts", items: facts },
    ...(form ? [form] : hasFields ? [text("读取配置中…")] : []),
    ...moduleSettingsActions(mod),
  ];
};

const moduleSettingsActions = (mod) => {
  const id = mod.manifest.id;
  const title = titleOf(mod);
  const list = mod.actions ?? mod.manifest.ui?.actions ?? [];
  const ops = [];
  if (list.length) {
    ops.push({
      kind: "actions",
      actions: list.map((item) => action(`action-${id}-${item.id}`, item.label ?? item.id, async () => {
        await call("POST", "api/modules/action", { id, action: item.id, params: {} });
        await refresh();
        return `已执行 ${item.label ?? item.id}`;
      }, { intent: item.danger ? "danger" : "default", blocked: !mod.enabled ? "先启用模块" : undefined })),
    });
  }
  ops.push({
    kind: "actions",
    actions: [
      action(`reload-${id}`, "重载", async () => {
        await call("POST", "api/modules/reload", { id });
        await refresh();
        return `已重载 ${title}`;
      }),
      action(`uninstall-${id}`, "卸载", async () => {
        await call("POST", "api/modules/uninstall", { id });
        await refresh();
        return `已卸载 ${title}`;
      }, {
        intent: "danger",
        confirm: { title: `卸载 ${title}`, body: "模块会从 boardd 卸下，它提供的接口和页面随之消失。配置会留在 boardd 里。", action: "卸载" },
      }),
    ],
  });
  return ops;
};

const installedItem = (mod) => {
  const id = mod.manifest.id;
  const title = titleOf(mod);
  const description = [
    mod.manifest.description ?? "",
    mod.sourceName ? `来源 ${mod.sourceName}` : "",
  ].filter(Boolean).join(" · ");
  const hasFields = (mod.manifest.ui?.fields ?? []).length > 0;
  return {
    key: id,
    title: `${title} ${versionOf(mod)}`,
    description: description || undefined,
    tag: mod.manifest.category,
    status: { tone: STATUS_TONE[mod.status] ?? "neutral", text: TYPE_LABELS[mod.status] ?? mod.status },
    actions: [
      action(`toggle-${id}`, mod.enabled ? "停用" : "启用", async () => {
        await call("POST", "api/modules/toggle", { id, enabled: !mod.enabled });
        await refresh();
        return mod.enabled ? `已停用 ${title}` : `已启用 ${title}`;
      }, { intent: mod.enabled ? "default" : "primary" }),
      open(`settings-${id}`, "设置", `${title} 设置`, () => moduleSettingsBody(mod), hasFields
        ? { load: async () => moduleSettingsBody(mod, await readConfig(mod)) }
        : {}),
    ],
  };
};

// ---------- module market: one entry per (source, module) offer ----------

const cmpVersion = (a, b) => {
  const left = String(a).split("-")[0].split(".").map((part) => Number(part) || 0);
  const right = String(b).split("-")[0].split(".").map((part) => Number(part) || 0);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

const installAction = (offer, label, verb, extra = {}) => action(`install-${offer.sourceId}-${offer.id}`, label, async () => {
  await call("POST", "api/modules/install", { id: offer.id, sourceId: offer.sourceId, version: offer.latestVersion });
  await refresh();
  return `已${verb} ${offer.name} ${offer.latestVersion}`;
}, extra);

const offerItem = (offer) => {
  const installed = offer.installed;
  const installedHere = !!installed && installed.sourceId === offer.sourceId;
  const installedElsewhere = installed ? installed.sourceName ?? "本地" : null;
  const hasUpdate = installedHere && cmpVersion(offer.latestVersion, installed.version) > 0;
  const actions = [];
  if (!installedHere) {
    // Installing from this offer replaces a copy installed from another source: say so before it runs.
    actions.push(installAction(offer, "安装", "安装", installed
      ? { intent: "primary", confirm: { title: `安装 ${offer.name} ${offer.latestVersion}`, body: `现在装的是来自「${installedElsewhere}」的 ${installed.version}。安装这个来源会更换安装来源。`, action: "安装" } }
      : { intent: "primary" }));
  } else if (hasUpdate) {
    actions.push(installAction(offer, "更新", "更新", { intent: "primary" }));
  }
  const status = installedHere
    ? { tone: "ok", text: `已安装 ${installed.version}` }
    : installed ? { tone: "neutral", text: `已从 ${installedElsewhere} 安装` } : undefined;
  const description = [
    offer.description ?? "",
    offer.author ? `作者 ${offer.author}` : "",
    installed && !installedHere ? `已从 ${installedElsewhere} 安装 v${installed.version}，安装这个来源会更换安装来源` : "",
  ].filter(Boolean).join(" · ");
  return {
    key: `${offer.sourceId}:${offer.id}`,
    title: `${offer.name} ${offer.latestVersion}`,
    description: description || undefined,
    tag: offer.category,
    status,
    actions,
  };
};

const marketBody = () => {
  const items = known?.market ?? [];
  if (!known) return [text("读取中…")];
  if (!items.length) return [notice("模块市场还没有模块。在下面添加一个来源并同步，市场就会列出它提供的模块。", "neutral")];
  const bySource = new Map();
  for (const offer of items) {
    const group = bySource.get(offer.sourceId) ?? { name: offer.sourceName, offers: [] };
    group.offers.push(offer);
    bySource.set(offer.sourceId, group);
  }
  return [...bySource.entries()].map(([sourceId, group]) => ({
    kind: "group",
    title: group.name,
    status: { tone: "neutral", text: `${group.offers.length} 个模块` },
    body: [{ kind: "list", items: group.offers.map(offerItem) }],
  }));
};

// ---------- module sources ----------

const sourceStatus = (source) => source.lastError
  ? { tone: "error", text: "同步失败" }
  : source.lastSyncAt ? { tone: "ok", text: "已同步" } : { tone: "neutral", text: "未同步" };

const sourceSummary = (source) => [
  source.builtin ? "内置" : "",
  source.enabled ? "" : "已停用",
  source.lastError ? `上次同步失败：${source.lastError}` : source.lastSyncAt ? `上次同步 ${source.lastSyncAt}` : "还没同步",
].filter(Boolean).join(" · ");

const syncSourceAction = (source) => action(`sync-${source.id}`, "同步", async () => {
  await call("POST", "api/modules/sources/sync", { id: source.id });
  await refresh({ refreshMarket: true });
  return `已同步 ${source.name}`;
});

const removeSourceAction = (source) => action(`remove-source-${source.id}`, "删除", async () => {
  await call("POST", "api/modules/sources/remove", { id: source.id });
  await refresh({ refreshMarket: true });
  return `已删除来源 ${source.name}`;
}, {
  intent: "danger",
  confirm: { title: `删除来源 ${source.name}`, body: "市场不再列出它提供的模块；已经安装的模块不受影响。", action: "删除" },
});

const sourceSettingsBody = (source) => [
  {
    kind: "facts",
    items: [
      { label: "标识", value: [{ code: source.id }] },
      { label: "地址", value: [{ code: source.url }] },
      { label: "类型", value: source.builtin ? "内置" : "自定义" },
      { label: "状态", value: source.enabled ? "启用" : "已停用", tone: source.enabled ? undefined : "warn" },
      { label: "上次同步", value: source.lastSyncAt ?? "还没同步" },
      ...(source.lastError ? [{ label: "上次失败", value: source.lastError, tone: "error" }] : []),
    ],
  },
  {
    kind: "actions",
    actions: [syncSourceAction(source), ...(source.builtin ? [] : [removeSourceAction(source)])],
  },
];

const sourceItem = (source) => ({
  key: source.id,
  title: source.name,
  description: sourceSummary(source),
  status: sourceStatus(source),
  actions: [
    syncSourceAction(source),
    open(`source-${source.id}`, "设置", `${source.name} 设置`, () => sourceSettingsBody(source)),
  ],
});

// ---------- page ----------

const ui = {
  module: "modern",
  views() {
    // The page redraws when a `call` settles; if the first read finished before the page subscribed, read again now
    // so the view never stays on its reading line.
    if (!known && !problem && !pending) void refresh({ nudge: true });
    const installed = known?.modules ?? [];
    const sources = known?.sources ?? [];
    const market = known?.market ?? [];
    const body = [
      ...(problem ? [notice(`读取模块信息失败：${problem}`, "error")] : []),
      {
        kind: "group",
        title: "已安装",
        status: { tone: "neutral", text: `${installed.length} 个模块` },
        body: !known
          ? [text("读取中…")]
          : installed.length
            ? [{ kind: "list", items: installed.map(installedItem) }]
            : [notice("还没有安装任何模块。在下面的模块市场里挑一个装上。", "neutral")],
      },
      {
        kind: "group",
        title: "模块市场",
        status: { tone: "neutral", text: `${market.length} 个模块` },
        body: [
          ...marketBody(),
          {
            kind: "actions",
            actions: [
              action("market-refresh", "刷新市场", async () => {
                await refresh({ refreshMarket: true });
                return "市场已刷新";
              }, { intent: "default" }),
              action("market-sync", "同步全部来源", async () => {
                await call("POST", "api/modules/sources/sync", {});
                await refresh({ refreshMarket: true });
                return "来源已同步";
              }, { intent: "default" }),
            ],
          },
        ],
      },
      {
        kind: "group",
        title: "来源",
        status: { tone: "neutral", text: `${sources.length} 个来源` },
        body: [
          text("来源是一份提供 registry.json 的地址，市场从它列出可装的模块。添加来源不会安装模块，装上以后才由 boardd 加载。"),
          {
            kind: "list",
            empty: "还没有来源",
            items: sources.map(sourceItem),
          },
          {
            kind: "form",
            submitLabel: "添加来源",
            note: "支持提供 registry.json 的 HTTP(S)、GitLab 或 file:// 地址。私有来源可填写只读令牌。",
            fields: [
              { kind: "text", id: "name", label: "名称", placeholder: "例如：团队内部源", required: true },
              { kind: "text", id: "url", label: "地址", placeholder: "https://example.com/registry.json", required: true, wide: true },
              { kind: "secret", id: "token", label: "访问令牌", placeholder: "可选" },
              { kind: "switch", id: "insecureTls", label: "跳过 TLS 校验", initial: false, help: "仅在内网自签名证书环境开启。" },
            ],
            submit: action("source-add", "添加来源", async (input) => {
              const name = String(input.name ?? "").trim();
              const url = String(input.url ?? "").trim();
              if (!name || !url) throw new Error("名称和地址都要填");
              const token = typeof input.token === "string" && input.token !== "" ? input.token : undefined;
              const saved = await call("POST", "api/modules/sources", { name, url, token, insecureTls: input.insecureTls === true });
              try { await call("POST", "api/modules/sources/sync", { id: saved.id }); } catch { /* the source row shows lastError */ }
              await refresh({ refreshMarket: true });
              return `已添加来源 ${saved.name}`;
            }, { intent: "primary" }),
          },
        ],
      },
    ];
    return [{
      id: "modules",
      slot: "page",
      title: "模块",
      status: { tone: problem ? "error" : "neutral", text: `${installed.length} 个已安装` },
      body,
    }];
  },
};

export { ui };
export default ui;
