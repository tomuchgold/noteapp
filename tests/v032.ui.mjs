/**
 * v0.32.0 验证：
 *  1. 点编辑器内图片 → 大图灯箱；缩放/旋转/适应/复位/Esc 关闭
 *  2. 右键图片 → 图片菜单（查看大图/系统显示/打开/另存/复制引用/替换/改说明/删除）+ 视口钳制
 *  3. HEIC 插入 → 调用 convert_heic 命令并插入 PNG 引用
 */
import { chromium } from "/root/.nvm/versions/node/v22.13.1/lib/node_modules/playwright/index.mjs";
import { createServer } from "vite";

const results = [];
const check = (name, cond, extra = "") => {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
  if (!cond) process.exitCode = 1;
};

// 用 Vite 虚拟模块 stub @tauri-apps/plugin-dialog（open/save 由测试脚本控制）
const dialogStub = {
  name: "dialog-stub",
  resolveId(id) {
    if (id === "@tauri-apps/plugin-dialog") return "\0dialog-stub";
  },
  load(id) {
    if (id === "\0dialog-stub") {
      return `
        export async function open() {
          window.__DIALOG_OPEN_CALLED__ = (window.__DIALOG_OPEN_CALLED__ || 0) + 1;
          const q = window.__DIALOG_OPEN__ || [];
          return q.length ? [q.shift()] : null;
        }
        export async function save() { return (window.__DIALOG_SAVE__ || []).shift() ?? null; }
      `;
    }
  },
};

const server = await createServer({
  root: "/workspace/notepp",
  server: { port: 5262 },
  plugins: [dialogStub],
});
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
const page = await (await browser.newContext({ viewport: { width: 1500, height: 940 } })).newPage();
const alerts = [];
page.on("dialog", async (d) => {
  alerts.push(d.message());
  // window.prompt 用 accept + 填入值需要特殊处理
  if (d.type() === "prompt") await d.accept("新的说明");
  else await d.accept();
});

await page.addInitScript(() => {
  window.__FS__ = {
    "/demo/a.txt": {
      content: "标题行\n\n![测试图](media/pic.png)\n\n结尾行\n",
      mtime: 1,
    },
  };
  window.__heicCalls = [];
  window.__copyRefWrites = [];
  window.__DIALOG_OPEN__ = [];
  window.__DIALOG_SAVE__ = [];
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: (t) => { window.__copyRefWrites.push(t); return Promise.resolve(); } },
    configurable: true,
  });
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
      if (cmd === "plugin:dialog|open") {
        window.__DIALOG_OPEN_CALLED__ = (window.__DIALOG_OPEN_CALLED__ || 0) + 1;
        const q = window.__DIALOG_OPEN__ || [];
        return Promise.resolve(q.length ? [q.shift()] : null);
      }
      if (cmd === "plugin:dialog|save") {
        return Promise.resolve((window.__DIALOG_SAVE__ || []).shift() ?? null);
      }
      if (cmd === "convert_heic") {
        window.__heicCalls.push({ src: args.src, docPath: args.docPath });
        return Promise.resolve("media/heic-test.png");
      }
      if (cmd === "copy_media_file") return Promise.resolve("media/replaced.png");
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

await page.goto("http://localhost:5262/", { waitUntil: "networkidle" });
await page.waitForTimeout(900);
await page.locator(".tree-item", { hasText: "a.txt" }).first().click();
await page.waitForTimeout(400);

// 图片 widget 渲染（光标在标题行，不在图片行）
const imgCount = await page.locator(".cm-content .cm-media-img img").count();
check("图片引用渲染为缩略图", imgCount >= 1, `count=${imgCount}`);

// ---------- 1. 点图灯箱 ----------
await page.locator(".cm-content .cm-media-img img").first().click();
await page.waitForTimeout(250);
check("点击图片弹出大图灯箱", await page.locator(".lightbox-mask").isVisible());
check("灯箱含标题与尺寸", (await page.locator(".lightbox-title").innerText()).includes("测试图"));
const imgBox = page.locator(".lightbox-img");
check("灯箱图片已加载", (await imgBox.getAttribute("src"))?.includes("asset://localhost"));
// 放大
const zoom0 = await page.locator(".lightbox-zoom").innerText();
await page.locator(".lightbox-toolbar button[title^='放大']").click();
await page.waitForTimeout(100);
const zoom1 = await page.locator(".lightbox-zoom").innerText();
check("放大按钮改变缩放", zoom0 !== zoom1, `${zoom0} -> ${zoom1}`);
// 旋转
await page.locator(".lightbox-toolbar button[title^='向右旋转']").click();
await page.waitForTimeout(100);
const tf = await imgBox.getAttribute("style");
check("旋转按钮改变 transform", (tf || "").includes("rotate(90deg)"), tf || "");
// 适应/原始切换：放大后已自动切到 actual（按钮显示"适应窗口"），点它应切回 fit
const fitBtn = page.locator(".lightbox-toolbar button", { hasText: "适应窗口" });
check("缩放后处于原始尺寸模式", await page.locator(".lightbox-stage.actual").isVisible());
check("存在适应窗口切换按钮", await fitBtn.isVisible());
await fitBtn.click();
await page.waitForTimeout(100);
check("切到适应窗口模式", await page.locator(".lightbox-stage.fit").isVisible());
// 滚轮缩放
await page.locator(".lightbox-stage").hover();
await page.mouse.wheel(0, -120);
await page.waitForTimeout(100);
const zoom2 = await page.locator(".lightbox-zoom").innerText();
check("滚轮缩放生效", zoom2 !== "100%", zoom2);
// Esc 关闭
await page.keyboard.press("Escape");
await page.waitForTimeout(150);
check("Esc 关闭灯箱", (await page.locator(".lightbox-mask").count()) === 0);

// ---------- 2. 图片右键菜单 ----------
await page.locator(".cm-content .cm-media-img img").first().click({ button: "right" });
await page.waitForTimeout(200);
const menu = page.locator(".media-context-menu");
check("右键图片弹出图片菜单", await menu.isVisible());
const labels = await menu.locator("button").allInnerTexts();
const expect = ["查看大图", "在系统中显示", "用系统程序打开", "另存为", "复制 Markdown 引用", "替换图片", "修改说明文字", "删除引用"];
check("菜单含全部 8 项操作", expect.every((e) => labels.some((l) => l.includes(e))), JSON.stringify(labels));
// 视口钳制：在右下角触发右键，菜单不得越界
await page.evaluate(() => {
  window.dispatchEvent(new CustomEvent("notepp.media-context", {
    detail: { src: "asset://localhost/x", ref: "media/pic.png", alt: "测试图", tabId: null, x: window.innerWidth - 5, y: window.innerHeight - 5 },
  }));
});
await page.waitForTimeout(200);
const box = await menu.boundingBox();
check(
  "菜单钳制在视口内",
  box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 1500 && box.y + box.height <= 940,
  JSON.stringify(box)
);
// 复制引用
await menu.locator("button", { hasText: "复制 Markdown 引用" }).click();
await page.waitForTimeout(150);
check("复制引用写入剪贴板", (await page.evaluate(() => window.__copyRefWrites)).some((t) => t.includes("![测试图](media/pic.png)")));
// 修改说明文字
await page.locator(".cm-content .cm-media-img img").first().click({ button: "right" });
await page.waitForTimeout(150);
await page.locator(".media-context-menu button", { hasText: "修改说明文字" }).click();
await page.waitForTimeout(300);
// 光标移到图片行（第3行）让原文显示，再读 innerText
await page.locator(".cm-content").click();
await page.keyboard.press("Control+Home");
await page.keyboard.press("ArrowDown");
await page.keyboard.press("ArrowDown");
await page.waitForTimeout(200);
const afterRenameLine = await page.locator(".cm-content").innerText();
check("修改说明文字写回文档", afterRenameLine.includes("![新的说明](media/pic.png)"), afterRenameLine.replace(/\n/g, "|"));
// 删除引用（先让光标离开图片行，使其重新渲染为 widget）
await page.keyboard.press("Control+Home");
await page.waitForTimeout(150);
await page.locator(".cm-content .cm-media-img img").first().click({ button: "right" });
await page.waitForTimeout(150);
await page.locator(".media-context-menu button", { hasText: "删除引用" }).click();
await page.waitForTimeout(250);
const afterRemove = await page.locator(".cm-content").innerText();
check("删除引用移除图片行", !afterRemove.includes("![新的说明]"), afterRemove.replace(/\n/g, "|"));

// ---------- 3. HEIC 转码 ----------
// reload 到干净状态，避免前面 rename/删除在测试环境未落盘的干扰
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(900);
await page.locator(".tree-item", { hasText: "a.txt" }).first().click();
await page.waitForTimeout(400);
await page.evaluate(() => { window.__DIALOG_OPEN__ = ["/demo/photo.heic"]; });
await page.locator(".cm-content").click();
await page.keyboard.press("Control+End");
await page.keyboard.insertText("\n");
// 在编辑区空白处右键（无选区）→ 弹出「插入」菜单
await page.locator(".cm-content").click({ button: "right", position: { x: 60, y: 40 } });
await page.waitForTimeout(150);
const insertMediaBtn = page.locator(".ai-menu button", { hasText: "插入媒体" });
check("右键空白处出现插入媒体项", (await insertMediaBtn.count()) > 0);
if (await insertMediaBtn.count()) await insertMediaBtn.first().click();
await page.waitForTimeout(600);
const heicCalls = await page.evaluate(() => window.__heicCalls);
check("HEIC 插入调用 convert_heic 命令", heicCalls.length === 1 && heicCalls[0].src === "/demo/photo.heic", JSON.stringify(heicCalls));
// 插入的 PNG 引用位于光标行，innerText 可见原文
const afterHeic = await page.locator(".cm-content").innerText();
check("HEIC 转码后插入 PNG 引用", afterHeic.includes("](media/heic-test.png)"), afterHeic.replace(/\n/g, "|").slice(-120));

console.log(`\n===== v032: ${results.filter((r) => r.ok).length}/${results.length} PASS =====`);
await browser.close();
await server.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
