import { describe, it, expect } from "vitest";
import { isHtmlFile, isCustomViewerFile, buildRenamedPath } from "@/lib/fileTypes";
import { isHtmlFenceLanguage, buildSandboxedHtmlDocument } from "@/lib/htmlSandbox";
import { enqueueHtmlWrite, awaitPendingHtmlWrites } from "@/lib/htmlWriteQueue";

describe("HTML file detection & fence language helpers", () => {
  it("recognizes .html and .htm as HTML custom viewer files", () => {
    expect(isHtmlFile("chart.html")).toBe(true);
    expect(isHtmlFile("visuals/report.HTM")).toBe(true);
    expect(isHtmlFile("notes.md")).toBe(false);
    expect(isCustomViewerFile("chart.html")).toBe(true);
    expect(isCustomViewerFile("visuals/report.htm")).toBe(true);
    expect(buildRenamedPath("visuals/chart.html", "Q4 Chart")).toBe("visuals/Q4 Chart.html");
  });

  it("recognizes supported HTML fenced code block languages", () => {
    expect(isHtmlFenceLanguage("html")).toBe(true);
    expect(isHtmlFenceLanguage("HTML")).toBe(true);
    expect(isHtmlFenceLanguage("html-preview")).toBe(true);
    expect(isHtmlFenceLanguage("html-render")).toBe(true);
    expect(isHtmlFenceLanguage("html-widget")).toBe(true);
    expect(isHtmlFenceLanguage("mermaid")).toBe(false);
    expect(isHtmlFenceLanguage("javascript")).toBe(false);
  });
});

describe("buildSandboxedHtmlDocument", () => {
  it("wraps HTML fragments with strict CSP, theme CSS vars, and auto-resize script", () => {
    const doc = buildSandboxedHtmlDocument("<table><tr><th>A</th></tr><tr><td>1</td></tr></table>", {
      frameId: "frame-123",
      themeVars: { "--text": "#cdd6f4", "--surface": "#313244" },
    });

    expect(doc).toContain("<!DOCTYPE html>");
    expect(doc).toContain('http-equiv="Content-Security-Policy"');
    expect(doc).toContain("connect-src 'none'");
    expect(doc).toContain("img-src data: blob:;");
    expect(doc).toContain("font-src data:;");
    expect(doc).not.toContain("https:");
    expect(doc).not.toContain("http:");
    expect(doc).toContain("script-src 'unsafe-inline' blob:");
    expect(doc).toContain("--text: #cdd6f4;");
    expect(doc).toContain("--surface: #313244;");
    expect(doc).toContain("<table><tr><th>A</th></tr><tr><td>1</td></tr></table>");
    expect(doc).toContain('"frame-123"');
    expect(doc).toContain("grimoire-html-resize");
    expect(doc).not.toContain("html.scrollHeight");
  });

  it("externalizes inline scripts and inline event handlers to blob URLs when createScriptUrl is provided", () => {
    const scripts: string[] = [];
    const doc = buildSandboxedHtmlDocument(
      '<button onclick="this.textContent=\'Done\'">Run</button><script>window.ok = 1;</script>',
      {
        frameId: "frame-blob",
        themeVars: {},
        createScriptUrl: (code) => {
          scripts.push(code);
          return `blob:mock-${scripts.length}`;
        },
      },
    );

    expect(scripts.length).toBe(3); // resize script + user <script> + inline handler binder
    expect(scripts.some((s) => s.includes("grimoire-html-resize"))).toBe(true);
    expect(scripts.some((s) => s.includes("window.ok = 1;"))).toBe(true);
    expect(scripts.some((s) => s.includes("addEventListener") && s.includes("this.textContent='Done'"))).toBe(true);
    expect(doc).not.toContain("onclick=");
    expect(doc).toContain("data-grimoire-ev-1=");
    expect(doc).toContain('src="blob:mock-1"');
    expect(doc).toContain('src="blob:mock-2"');
    expect(doc).toContain('src="blob:mock-3"');
  });

  it("binds body window-forwarded events like onload and onerror in isolated scripts while keeping element handlers on elements", () => {
    const scripts: string[] = [];
    const doc = buildSandboxedHtmlDocument(
      '<!DOCTYPE html><html><head><title>T</title></head><body onload="initApp()" onerror="return handleErr(event, source, lineno)" onclick=bodyClick()><button onclick="btnClick(&apos;a&gt;b&apos;)">Go</button></body></html>',
      {
        frameId: "frame-win",
        themeVars: {},
        createScriptUrl: (code) => {
          scripts.push(code);
          return `blob:win-${scripts.length}`;
        },
      },
    );

    const binders = scripts.filter((s) => !s.includes("grimoire-html-resize") && s.includes("addEventListener"));
    // Each inline handler compiles in its own isolated script unit
    expect(binders.length).toBe(4);
    expect(binders.some((s) => s.includes('window.addEventListener("load"') && s.includes("initApp()"))).toBe(true);
    expect(
      binders.some(
        (s) =>
          s.includes('window.addEventListener("error"') &&
          s.includes("event.message,event.filename,event.lineno,event.colno,event.error") &&
          s.includes("if(res===true)event.preventDefault()") &&
          s.includes("handleErr(event, source, lineno)"),
      ),
    ).toBe(true);
    expect(binders.some((s) => s.includes("bodyClick()"))).toBe(true);
    expect(binders.some((s) => s.includes("btnClick('a>b')"))).toBe(true);
    expect(doc).not.toContain("onload=");
    expect(doc).not.toContain("onerror=");
    expect(doc).not.toContain("onclick=");
  });

  it("injects CSP before author markup in full HTML documents", () => {
    const full = "<!DOCTYPE html><html><head><title>Chart</title></head><body><canvas id='c'></canvas></body></html>";
    const doc = buildSandboxedHtmlDocument(full, {
      frameId: "frame-full",
      themeVars: { "--accent": "#89b4fa" },
    });

    const cspIdx = doc.indexOf('http-equiv="Content-Security-Policy"');
    const titleIdx = doc.indexOf("<title>Chart</title>");
    expect(cspIdx).toBeGreaterThan(-1);
    expect(titleIdx).toBeGreaterThan(cspIdx);
    expect(doc).toContain("--accent: #89b4fa;");
    expect(doc).toContain("<canvas id='c'></canvas>");
    expect(doc).toContain('"frame-full"');
  });

  it("omits resize script when autoResize is false", () => {
    const doc = buildSandboxedHtmlDocument("<div>Hi</div>", {
      frameId: "frame-fixed",
      themeVars: {},
      autoResize: false,
    });

    expect(doc).not.toContain("grimoire-html-resize");
    expect(doc).toContain("<div>Hi</div>");
  });
});

describe("htmlWriteQueue", () => {
  it("commits writes to the same vault+path in strict submission order and blocks barrier until done", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const p1 = enqueueHtmlWrite("/vault", "chart.html", async () => {
      await firstGate;
      order.push("first");
    });
    const p2 = enqueueHtmlWrite("/vault", "chart.html", async () => {
      order.push("second");
    });

    const barrier = awaitPendingHtmlWrites("/vault", "chart.html");
    expect(order).toEqual([]);
    releaseFirst();
    await barrier;
    // Assert immediately after the barrier resolves, before joining p1/p2
    expect(order).toEqual(["first", "second"]);
    await Promise.all([p1, p2]);
  });
});
