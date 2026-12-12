import { describe, it, expect } from "vitest";
import { isHtmlFile, isCustomViewerFile, buildRenamedPath } from "@/lib/fileTypes";
import { isHtmlFenceLanguage, buildSandboxedHtmlDocument } from "@/lib/htmlSandbox";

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
    expect(doc).toContain("script-src 'unsafe-inline' blob:");
    expect(doc).toContain("--text: #cdd6f4;");
    expect(doc).toContain("--surface: #313244;");
    expect(doc).toContain("<table><tr><th>A</th></tr><tr><td>1</td></tr></table>");
    expect(doc).toContain('"frame-123"');
    expect(doc).toContain("grimoire-html-resize");
  });

  it("externalizes inline scripts to blob URLs when createScriptUrl is provided", () => {
    const scripts: string[] = [];
    const doc = buildSandboxedHtmlDocument('<div id="x"></div><script>window.ok = 1;</script>', {
      frameId: "frame-blob",
      themeVars: {},
      createScriptUrl: (code) => {
        scripts.push(code);
        return `blob:mock-${scripts.length}`;
      },
    });

    expect(scripts.length).toBe(2); // user script + resize script
    expect(scripts[0]).toContain("grimoire-html-resize");
    expect(scripts[1]).toContain("window.ok = 1;");
    expect(doc).toContain('src="blob:mock-1"');
    expect(doc).toContain('src="blob:mock-2"');
  });

  it("injects CSP, theme base style, and resize script into full HTML documents", () => {
    const full = "<!DOCTYPE html><html><head><title>Chart</title></head><body><canvas id='c'></canvas></body></html>";
    const doc = buildSandboxedHtmlDocument(full, {
      frameId: "frame-full",
      themeVars: { "--accent": "#89b4fa" },
    });

    expect(doc).toContain("<title>Chart</title>");
    expect(doc).toContain('http-equiv="Content-Security-Policy"');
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
