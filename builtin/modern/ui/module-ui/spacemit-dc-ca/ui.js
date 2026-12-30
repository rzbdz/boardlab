// spacemit-dc-ca/ui.ts
import { call, text } from "boardlab/ui";
var about = null;
var load = async () => {
  about = await call("GET", "api/ca").catch(() => null);
  return about;
};
void load();
var ui = {
  module: "spacemit-dc-ca",
  views() {
    const a = about;
    return [{
      id: "internal-ca",
      slot: "settings",
      title: "\u5185\u90E8\u8BC1\u4E66",
      status: a?.cert ? { tone: "ok", text: "\u6709" } : void 0,
      body: [text(a ? a.cert ? `\u677F\u5361\u4E3B\u673A\u88C5 bspd \u65F6\u88C5\u4E0A\u5B83\uFF1A${a.subject ?? "?"}\uFF0C\u5230 ${a.notAfter ?? "?"} \u6709\u6548\u3002\u4E4B\u540E\u4E3B\u673A\u80FD\u4ECE\u5185\u90E8\u955C\u50CF\u670D\u52A1\u5668\u4E0B\u8F7D\u5237\u673A\u5305\u3002` : `\u6CA1\u6709\u5185\u90E8\u8BC1\u4E66\u53EF\u7528\uFF08${a.error ?? "\u627E\u4E0D\u5230\u6587\u4EF6"}\uFF09\u3002` : "\u8BFB\u53D6\u4E2D\u2026")]
    }];
  }
};
export {
  ui
};
