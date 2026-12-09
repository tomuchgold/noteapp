/**
 * v0.33.0 验证：
 *  1. 冷启动竞态：drain 缓冲时 open-files 监听必须已注册（先 listen 后 drain）
 *  2. drain 返回的系统路径被打开为标签（macOS Opened / Windows argv 冷启动）
 *  3. 事件晚到（页面加载后 emit open-files）也能打开
 *  4. 同一路径从事件与缓冲重复到达时不重复开标签
 *  5. 无扩展名文件按文本打开（见手册：系统双击关联依赖扩展名，无扩展名请用软件内打开）
 *
 * Rust 侧 Windows 盘符路径解析由 `cargo test --lib` 覆盖；此处用 Tauri invoke stub
 * 模拟系统传参，验证前端消费链路不再丢路径。
 */
import { chromium } from "/root/.nvm/versions/node/v22.13.1/lib/node_modules/playwright/index.mjs";
import { createServer } from "vite";

const results = [];
const check = (name, cond, extra = "") => {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
  if (!cond) process.exitCode = 1;
};

const PORT = 5265;
const server = await createServer({ root: "/workspace/notepp", server: { port: PORT } });
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });

async function makePage(cfg) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  page.on("dialog", async (d) => { await d.accept(); });
  await page.addInitScript((c) => {
    window.__FS__ = c.fs || {};
    window.__DRAIN__ = c.drain || [];
    window.__CALL_ORDER__ = [];
    window.__EVENT_HANDLERS__ = {};
    window.__EVENT_MAP__ = {};
    window.__EVENT_ID__ = 0;
    window.__CALLBACKS__ = {};
    window.__CB_ID__ = 0;
    window.__DRAIN_STATE__ = null;
    window.__TAURI_INTERNALS__ = {
      transformCallback: (cb) => {
        const id = ++window.__CB_ID__;
        window.__CALLBACKS__[id] = cb;
        return id;
      },
      convertFileSrc: (p) => "asset://localhost/" + encodeURIComponent(p),
      invoke: (cmd, args) => {
        window.__CALL_ORDER__.push(cmd);
        if (cmd === "plugin:event|listen") {
          const ev = args.event || "unknown";
          const id = ++window.__EVENT_ID__;
          let handler = null;
          for (const v of Object.values(args)) {
            if (typeof v === "function" || typeof v === "number") { handler = v; break; }
          }
          window.__EVENT_MAP__[id] = { event: ev, handler };
          (window.__EVENT_HANDLERS__[ev] ||= []).push(handler);
          return Promise.resolve(id);
        }
        if (cmd === "plugin:event|unlisten") {
          const rec = window.__EVENT_MAP__[args.eventId];
          if (rec) {
            const arr = window.__EVENT_HANDLERS__[rec.event] || [];
            const i = arr.indexOf(rec.handler);
            if (i >= 0) arr.splice(i, 1);
            delete window.__EVENT_MAP__[args.eventId];
          }
          return Promise.resolve(null);
        }
        if (cmd === "opened_urls") {
          window.__DRAIN_STATE__ = {
            listenersAtDrain: (window.__EVENT_HANDLERS__["open-files"] || []).length,
            order: window.__CALL_ORDER__.slice(),
          };
          return Promise.resolve(window.__DRAIN__.slice());
        }
        if (cmd === "read_text_file") {
          const f = window.__FS__[args.path];
          if (!f) return Promise.reject("not found");
          return Promise.resolve({ content: f.content, encoding: "UTF-8", bom: false, eol: "LF", size: f.content.length });
        }
        if (cmd === "file_info") {
          const f = window.__FS__[args.path];
          if (!f) return Promise.reject("not found");
          return Promise.resolve({ size: f.content.length, mtime: f.mtime || 1 });
        }
        if (cmd === "write_text_file") {
          const f = window.__FS__[args.path];
          if (f) f.content = args.req.content;
          return Promise.resolve(null);
        }
        if (cmd === "path_is_dir") return Promise.resolve(args.path === "/demo");
        if (cmd === "list_dir") {
          if (args.path === "/demo") return Promise.resolve([]);
          return Promise.resolve([]);
        }
        if (cmd === "plugin:dialog|open") return Promise.resolve(null);
        return Promise.resolve(null);
      },
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      unregisterListener: () => {},
      registerListener: () => {},
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    window.matchMedia = window.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  }, cfg);
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: "networkidle" });
  await page.waitForTimeout(900);
  return page;
}

async function emitOpenFiles(page, paths) {
  await page.evaluate((payload) => {
    for (const h of window.__EVENT_HANDLERS__["open-files"] || []) {
      const fn = typeof h === "function" ? h : window.__CALLBACKS__[h];
      if (fn) fn({ event: "open-files", payload });
    }
  }, paths);
  await page.waitForTimeout(500);
}

// ---------- 1. 冷启动：先监听后 drain ----------
const coldFs = {
  "/demo/cold.txt": { content: "冷启动内容", mtime: 1 },
  "/demo/late.txt": { content: "晚到事件内容", mtime: 2 },
};
const page = await makePage({ fs: coldFs, drain: ["/demo/cold.txt"] });

const state = await page.evaluate(() => window.__DRAIN_STATE__);
check("drain 执行时 open-files 监听已注册", state && state.listenersAtDrain >= 1, JSON.stringify(state));
const order = state?.order || [];
check("调用顺序为 listen 先于 opened_urls",
  order.indexOf("plugin:event|listen") >= 0 &&
  order.indexOf("plugin:event|listen") < order.indexOf("opened_urls"),
  JSON.stringify(order));

const tabNames = () => page.locator(".tabbar .tab-name").allInnerTexts();
check("冷启动 drain 的文件被打开", (await tabNames()).some((n) => n.includes("cold.txt")), JSON.stringify(await tabNames()));
check("冷启动文件内容正确", (await page.locator(".cm-content").innerText()).includes("冷启动内容"));

// ---------- 2. 事件晚到 ----------
await emitOpenFiles(page, ["/demo/late.txt"]);
check("事件晚到也能打开文件", (await tabNames()).some((n) => n.includes("late.txt")), JSON.stringify(await tabNames()));

// ---------- 3. 重复路径去重 ----------
await emitOpenFiles(page, ["/demo/cold.txt"]);
const coldCount = (await tabNames()).filter((n) => n.includes("cold.txt")).length;
check("重复路径不重复开标签", coldCount === 1, `coldCount=${coldCount}`);

// ---------- 4. 无扩展名文件 ----------
const noextFs = { "/demo/noext": { content: "无扩展名内容", mtime: 3 } };
const page2 = await makePage({ fs: noextFs, drain: ["/demo/noext"] });
const names2 = await page2.locator(".tabbar .tab-name").allInnerTexts();
check("无扩展名文件按文本打开", names2.some((n) => n.includes("noext")), JSON.stringify(names2));
check("无扩展名文件内容可读", (await page2.locator(".cm-content").innerText()).includes("无扩展名内容"));

console.log(`\n===== v033: ${results.filter((r) => r.ok).length}/${results.length} PASS =====`);
await browser.close();
await server.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
