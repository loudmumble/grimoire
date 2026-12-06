/**
 * Privacy Glasses — Blurs the entire editor content and optionally the sidebar,
 * revealing content only on mouse hover at configurable granularity:
 *   - "line": reveals the hovered line only
 *   - "paragraph": reveals the hovered paragraph block
 *   - "note": reveals the entire note on hover
 *
 * Implemented as a CSS injection that applies blur to editor content,
 * with :hover selectors at the appropriate granularity to un-blur.
 */
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";

export default function PrivacyGlassesStyles() {
  const {
    privacyGlassesEnabled,
    privacyRevealMode,
    privacyBlurSidebar,
    privacyBlurStrength,
  } = useStore(useShallow((s) => ({
    privacyGlassesEnabled: s.privacyGlassesEnabled,
    privacyRevealMode: s.privacyRevealMode,
    privacyBlurSidebar: s.privacyBlurSidebar,
    privacyBlurStrength: s.privacyBlurStrength,
  })));

  if (!privacyGlassesEnabled) return null;

  const blur = `${privacyBlurStrength}px`;

  // Base blur on all prose content
  const lineReveal = `
    /* Privacy Glasses — Line reveal mode */
    .grimoire-prose p,
    .grimoire-prose h1, .grimoire-prose h2, .grimoire-prose h3,
    .grimoire-prose h4, .grimoire-prose h5, .grimoire-prose h6,
    .grimoire-prose li,
    .grimoire-prose blockquote,
    .grimoire-prose pre,
    .grimoire-prose table tr,
    .grimoire-prose hr {
      filter: blur(${blur});
      transition: filter 0.15s ease;
    }
    .grimoire-prose p:hover,
    .grimoire-prose h1:hover, .grimoire-prose h2:hover, .grimoire-prose h3:hover,
    .grimoire-prose h4:hover, .grimoire-prose h5:hover, .grimoire-prose h6:hover,
    .grimoire-prose li:hover,
    .grimoire-prose blockquote:hover,
    .grimoire-prose pre:hover,
    .grimoire-prose table tr:hover,
    .grimoire-prose hr:hover {
      filter: blur(0);
    }
  `;

  const paragraphReveal = `
    /* Privacy Glasses — Paragraph reveal mode */
    .grimoire-prose > * {
      filter: blur(${blur});
      transition: filter 0.15s ease;
    }
    .grimoire-prose > *:hover {
      filter: blur(0);
    }
  `;

  const noteReveal = `
    /* Privacy Glasses — Note reveal mode */
    .grimoire-prose {
      filter: blur(${blur});
      transition: filter 0.2s ease;
    }
    .grimoire-prose:hover {
      filter: blur(0);
    }
  `;

  const modeCSS =
    privacyRevealMode === "line" ? lineReveal
      : privacyRevealMode === "paragraph" ? paragraphReveal
        : noteReveal;

  const sidebarCSS = privacyBlurSidebar ? `
    /* Privacy Glasses — Sidebar blur */
    [data-privacy-blur-sidebar="true"] .grimoire-sidebar-tree {
      filter: blur(${blur});
      transition: filter 0.15s ease;
    }
    [data-privacy-blur-sidebar="true"] .grimoire-sidebar-tree:hover {
      filter: blur(0);
    }
  ` : "";

  // Tab titles and note titles blur
  const tabTitleCSS = `
    /* Privacy Glasses — Tab titles + note tree titles blur */
    .grimoire-tab-title,
    .grimoire-note-title-bar {
      filter: blur(${blur});
      transition: filter 0.15s ease;
    }
    .grimoire-tab-title:hover,
    .grimoire-note-title-bar:hover {
      filter: blur(0);
    }
  `;

  // CodeMirror (Source + Vim mode) blur
  const codemirrorCSS = `
    /* Privacy Glasses — CodeMirror (Source/Vim mode) blur */
    .cm-content .cm-line {
      filter: blur(${blur});
      transition: filter 0.15s ease;
    }
    .cm-content .cm-line:hover {
      filter: blur(0);
    }
  `;

  return <style>{modeCSS + sidebarCSS + tabTitleCSS + codemirrorCSS}</style>;
}
