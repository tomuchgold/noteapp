/**
 * v0.31.0 验证：剪贴板图片直接粘贴
 *  1. 已保存文档：粘贴图片 → 落盘 media/clipboard-* + 插入 Markdown 引用（编辑器内渲染）
 *  2. 普通文字粘贴不受影响
 *  3. 未保存文档：提示先保存，不落盘
 */
import { chromium } from "/root/.nvm/versions/node/v22.13.1/lib/node_modules/playwright/index.mjs";
import { createServer } from "vite";

const results = [];
const check = (name, cond, extra = "") => {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
  if (!cond) process.exitCode = 1;
};

const server = await createServer({ root: "/workspace/notepp", server: { port: 5252 } });
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
const page = await (await browser.newContext({ viewport: { width: 1500, height: 940 } })).newPage();
const alerts = [];
page.on("dialog", async (d) => {
  alerts.push(d.message());
  await d.accept();
});

await page.addInitScript(() => {
  window.__FS__ = { "/demo/a.txt": { content: "第一行\n第二行\n", mtime: 1 } };
  window.__clipboardCalls = [];
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => cb,
    convertFileSrc: (p) => "asset://localhost/" + encodeURIComponent(p),
    invoke: (cmd, args) => {
      if (cmd === "opened_urls") return Promise.resolve([]);
      if (cmd === "read_text_file") {
        const f = window.__FS__[args.path];
        if (!f) return Promise.reject("not found");
        return Promise.resolve({ content: f.content, encoding: "UTF-8", bom: false, eol: "LF", size: f.content.length });
      }
      if (cmd === "file_info") {
        const f = window.__FS__[args.path];
        if (!f) return Promise.reject("not found");
        return Promise.resolve({ size: f.content.length, mtime: f.mtime });
      }
      if (cmd === "write_text_file") {
        const f = window.__FS__[args.path];
        if (f) f.content = args.req.content;
        return Promise.resolve(null);
      }
      if (cmd === "save_clipboard_image_b64") {
        window.__clipboardCalls.push({ docPath: args.docPath, ext: args.ext, len: args.b64.length });
        return Promise.resolve("media/clipboard-test.png");
      }
      if (cmd === "list_dir") {
        if (args.path === "/demo") return Promise.resolve([{ name: "a.txt", path: "/demo/a.txt", is_dir: false }]);
        return Promise.resolve([]);
      }
      if (cmd === "path_is_dir") return Promise.resolve(args.path === "/demo");
      if (cmd === "plugin:event|listen") return Promise.resolve(1);
      return Promise.resolve(null);
    },
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    unregisterListener: () => {},
    registerListener: () => {},
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  window.addEventListener("DOMContentLoaded", () => {
    localStorage.setItem("notepp.library", JSON.stringify([
      { path: "/demo/a.txt", name: "a.txt", category: null, favorite: false, lastOpened: 2, preview: "" },
    ]));
    localStorage.setItem("notepp.folder", "/demo");
  });
});

/** 在编辑区合成一次 paste 事件；image=true 时附带一个 PNG 文件 */
async function doPaste({ image = false, text = "" } = {}) {
  return await page.evaluate(
    ({ image, text }) => {
      const dt = new DataTransfer();
      if (image) {
        // 1x1 透明 PNG（合法性对 FileReader 无所谓，只要类型对）
        const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        dt.items.add(new File([bytes], "clip.png", { type: "image/png" }));
      }
      if (text) dt.setData("text/plain", text);
      const host = document.querySelector(".editor-host");
      const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
      host.dispatchEvent(ev);
      return ev.defaultPrevented;
    },
    { image, text }
  );
}

await page.goto("http://localhost:5252/", { waitUntil: "networkidle" });
await page.waitForTimeout(900);
await page.locator(".tree-item", { hasText: "a.txt" }).first().click();
await page.waitForTimeout(400);

// ---------- 1. 图片粘贴 ----------
await page.locator(".cm-content").click();
await page.keyboard.press("Control+End");
await doPaste({ image: true });
await page.waitForTimeout(700);
const calls = await page.evaluate(() => window.__clipboardCalls);
check("剪贴板图片落盘命令被调用", calls.length === 1 && calls[0].docPath === "/demo/a.txt" && calls[0].ext === "png", JSON.stringify(calls));
const mdNow = await page.locator(".cm-content").innerText();
check("原位置插入 Markdown 引用", mdNow.includes("![clipboard](media/clipboard-test.png)"), mdNow.replace(/\n/g, "|").slice(-80));
// 光标移到上一行后，媒体引用应渲染为缩略图
await page.locator(".cm-content").click({ position: { x: 120, y: 20 } });
await page.waitForTimeout(300);
const alt = await page.locator(".cm-content .cm-media-img img").first().getAttribute("alt");
check("引用 alt=clipboard", alt === "clipboard", `alt=${alt}`);
// ---------- 2. 普通文字输入/粘贴不受影响 ----------
await page.keyboard.press("Control+End");
const textPrevented = await doPaste({ text: "纯文字粘贴事件" });
check("文字 paste 事件未被拦截", textPrevented === false, `prevented=${textPrevented}`);
await page.keyboard.insertText("纯文字输入测试");
await page.waitForTimeout(400);
const afterText = await page.locator(".cm-content").innerText();
check("文字输入未被图片逻辑吞掉", afterText.includes("纯文字输入测试"), afterText.replace(/\n/g, "|").slice(-80));
check("文字输入未触发图片落盘", (await page.evaluate(() => window.__clipboardCalls.length)) === 1);

// ---------- 3. 未保存文档提示 ----------
await page.keyboard.press("Control+n");
await page.waitForTimeout(300);
await doPaste({ image: true });
await page.waitForTimeout(400);
check("未保存文档提示先保存", alerts.some((a) => a.includes("尚未保存")), JSON.stringify(alerts));
check("未保存文档不落盘", (await page.evaluate(() => window.__clipboardCalls.length)) === 1);

console.log(`\n===== v031: ${results.filter((r) => r.ok).length}/${results.length} PASS =====`);
await browser.close();
await server.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
