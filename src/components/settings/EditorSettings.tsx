import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import type { EditorFontFamily, TabSizeOption, OpenView } from "@/store";
import { SettingRow, Toggle, Dropdown, NumberInput, SectionHeader } from "./shared";

export default function EditorSettings() {
  const {
    editorFontFamily, setEditorFontFamily,
    editorFontSize, setEditorFontSize,
    lineHeight, setLineHeight,
    editorPadding, setEditorPadding,
    showLineNumbers, setShowLineNumbers,
    vimMode, setVimMode,
    tabSize, setTabSize,
    wordWrap, setWordWrap,
    showFrontmatter, setShowFrontmatter,
    readableLineLength, setReadableLineLength,
    markdownFormatHighlighting, setMarkdownFormatHighlighting,
    linkAutocompleteEnabled, setLinkAutocompleteEnabled,
    calloutsEnabled, setCalloutsEnabled,
    noteEmbedsEnabled, setNoteEmbedsEnabled,
    mediaAutoplay, setMediaAutoplay,
    defaultOpenView, setDefaultOpenView,
    readingMatchEditor, setReadingMatchEditor,
    readingFontSize, setReadingFontSize,
    readingLineHeight, setReadingLineHeight,
    readingParagraphSpacing, setReadingParagraphSpacing,
  } = useStore(useShallow((s) => ({
    editorFontFamily: s.editorFontFamily, setEditorFontFamily: s.setEditorFontFamily,
    editorFontSize: s.editorFontSize, setEditorFontSize: s.setEditorFontSize,
    lineHeight: s.lineHeight, setLineHeight: s.setLineHeight,
    editorPadding: s.editorPadding, setEditorPadding: s.setEditorPadding,
    showLineNumbers: s.showLineNumbers, setShowLineNumbers: s.setShowLineNumbers,
    vimMode: s.vimMode, setVimMode: s.setVimMode,
    tabSize: s.tabSize, setTabSize: s.setTabSize,
    wordWrap: s.wordWrap, setWordWrap: s.setWordWrap,
    showFrontmatter: s.showFrontmatter, setShowFrontmatter: s.setShowFrontmatter,
    readableLineLength: s.readableLineLength, setReadableLineLength: s.setReadableLineLength,
    markdownFormatHighlighting: s.markdownFormatHighlighting, setMarkdownFormatHighlighting: s.setMarkdownFormatHighlighting,
    linkAutocompleteEnabled: s.linkAutocompleteEnabled, setLinkAutocompleteEnabled: s.setLinkAutocompleteEnabled,
    calloutsEnabled: s.calloutsEnabled, setCalloutsEnabled: s.setCalloutsEnabled,
    noteEmbedsEnabled: s.noteEmbedsEnabled, setNoteEmbedsEnabled: s.setNoteEmbedsEnabled,
    mediaAutoplay: s.mediaAutoplay, setMediaAutoplay: s.setMediaAutoplay,
    defaultOpenView: s.defaultOpenView, setDefaultOpenView: s.setDefaultOpenView,
    readingMatchEditor: s.readingMatchEditor, setReadingMatchEditor: s.setReadingMatchEditor,
    readingFontSize: s.readingFontSize, setReadingFontSize: s.setReadingFontSize,
    readingLineHeight: s.readingLineHeight, setReadingLineHeight: s.setReadingLineHeight,
    readingParagraphSpacing: s.readingParagraphSpacing, setReadingParagraphSpacing: s.setReadingParagraphSpacing,
  })));

  return (
    <div>
      <SectionHeader title="Editor" />

      <SettingRow label="Font family" description="Font used in the editor area">
        <Dropdown<EditorFontFamily>
          value={editorFontFamily}
          options={[
            { value: "System Default", label: "System Default" },
            { value: "JetBrains Mono", label: "JetBrains Mono" },
            { value: "Fira Code", label: "Fira Code" },
            { value: "Source Code Pro", label: "Source Code Pro" },
            { value: "Cascadia Code", label: "Cascadia Code" },
            { value: "monospace", label: "monospace" },
          ]}
          onChange={setEditorFontFamily}
          width={180}
        />
      </SettingRow>

      <SettingRow label="Font size" description="Editor text size in pixels (10-24)">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input
            type="range"
            min={10}
            max={24}
            step={1}
            value={editorFontSize}
            onChange={(e) => setEditorFontSize(Number(e.target.value))}
            style={{ width: 120, accentColor: "var(--mauve)" }}
          />
          <span style={{ fontSize: 11, color: "var(--text)", minWidth: 30 }}>{editorFontSize}px</span>
        </div>
      </SettingRow>

      <SettingRow label="Line height" description="Spacing between lines (1.0 - 2.5)">
        <NumberInput
          value={lineHeight}
          onChange={(v) => setLineHeight(Math.round(v * 10) / 10)}
          min={1.0}
          max={2.5}
          step={0.1}
          width={60}
        />
      </SettingRow>

      <SettingRow label="Editor padding" description="Horizontal padding on the editor content (0-80px)">
        <NumberInput
          value={editorPadding}
          onChange={setEditorPadding}
          min={0}
          max={80}
          step={4}
          suffix="px"
          width={60}
        />
      </SettingRow>

      <SettingRow label="Show line numbers" description="Display line numbers in the editor gutter">
        <Toggle value={showLineNumbers} onChange={setShowLineNumbers} />
      </SettingRow>

      <SettingRow label="Vim mode" description="Use Vim keybindings in the editor">
        <Toggle value={vimMode} onChange={setVimMode} />
      </SettingRow>

      <SettingRow label="Tab size" description="Number of spaces per tab indent">
        <Dropdown<string>
          value={String(tabSize)}
          options={[
            { value: "2", label: "2" },
            { value: "4", label: "4" },
            { value: "8", label: "8" },
          ]}
          onChange={(v) => setTabSize(Number(v) as TabSizeOption)}
          width={80}
        />
      </SettingRow>

      <SettingRow label="Word wrap" description="Wrap long lines in the editor">
        <Toggle value={wordWrap} onChange={setWordWrap} />
      </SettingRow>

      <SettingRow label="Show frontmatter" description="Display YAML frontmatter block at the top of notes">
        <Toggle value={showFrontmatter} onChange={setShowFrontmatter} />
      </SettingRow>

      <SettingRow label="Readable line length" description="Limit editor width to ~700px for comfortable reading">
        <Toggle value={readableLineLength} onChange={setReadableLineLength} />
      </SettingRow>

      <SectionHeader title="Reading mode" />

      <SettingRow
        label="Match editor"
        description="Use the editor's font size, line height and paragraph spacing so switching between Edit and Reading mode doesn't move the text"
      >
        <Toggle value={readingMatchEditor} onChange={setReadingMatchEditor} />
      </SettingRow>

      {!readingMatchEditor && (
        <>
          <SettingRow label="Reading font size" description="Text size in Reading mode, in pixels (10-32)">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input
                type="range"
                aria-label="Reading font size"
                min={10}
                max={32}
                step={1}
                value={readingFontSize}
                onChange={(e) => setReadingFontSize(Number(e.target.value))}
                style={{ width: 120, accentColor: "var(--mauve)" }}
              />
              <span style={{ fontSize: 11, color: "var(--text)", minWidth: 30 }}>{readingFontSize}px</span>
            </div>
          </SettingRow>

          <SettingRow label="Reading line height" description="Spacing between lines in Reading mode (1.0 - 3.0)">
            <NumberInput
              value={readingLineHeight}
              onChange={setReadingLineHeight}
              min={1.0}
              max={3.0}
              step={0.1}
              width={60}
            />
          </SettingRow>

          <SettingRow label="Paragraph spacing" description="Space above and below each paragraph in Reading mode, in em (0 - 3)">
            <NumberInput
              value={readingParagraphSpacing}
              onChange={setReadingParagraphSpacing}
              min={0}
              max={3}
              step={0.05}
              suffix="em"
              width={60}
            />
          </SettingRow>
        </>
      )}

      <SettingRow label="Markdown format highlighting" description="Apply theme colors to bold and italic markdown formatting">
        <Toggle value={markdownFormatHighlighting} onChange={setMarkdownFormatHighlighting} />
      </SettingRow>

      <SettingRow label="Open notes in" description="Which view newly opened notes start in. Lock a note manually for read-only.">
        <Dropdown<OpenView>
          value={defaultOpenView}
          onChange={setDefaultOpenView}
          options={[
            { value: "edit", label: "Edit view" },
            { value: "reading", label: "Reading view" },
            { value: "source", label: "Source view" },
          ]}
        />
      </SettingRow>

      <SectionHeader title="Editor Features" />

      <SettingRow label="[[Link]] autocomplete" description="Suggest note titles when typing [[">
        <Toggle value={linkAutocompleteEnabled} onChange={setLinkAutocompleteEnabled} />
      </SettingRow>

      <SettingRow label="Callouts / admonitions" description="> [!NOTE], > [!WARNING], > [!TIP] etc.">
        <Toggle value={calloutsEnabled} onChange={setCalloutsEnabled} />
      </SettingRow>

      <SettingRow label="Note embeds (![[Note]])" description="Inline preview cards for ![[Note Title]]">
        <Toggle value={noteEmbedsEnabled} onChange={setNoteEmbedsEnabled} />
      </SettingRow>

      <SettingRow label="Media autoplay" description="Auto-play embedded video and audio files">
        <Toggle value={mediaAutoplay} onChange={setMediaAutoplay} />
      </SettingRow>
    </div>
  );
}
