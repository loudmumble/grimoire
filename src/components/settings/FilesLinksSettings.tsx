import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import type { NewNoteLocation, WikilinkFormat, ExcalidrawLocation } from "@/store";
import { SettingRow, Toggle, Dropdown, TextInput, SectionHeader, NumberInput } from "./shared";

export default function FilesLinksSettings() {
  const {
    newNoteLocation, setNewNoteLocation,
    specificFolderPath, setSpecificFolderPath,
    detectAllExtensions, setDetectAllExtensions,
    showHiddenFolders, setShowHiddenFolders,
    showHiddenFiles, setShowHiddenFiles,
    wikilinkFormat, setWikilinkFormat,
    autoUpdateLinks, setAutoUpdateLinks,
    defaultAttachmentFolder, setDefaultAttachmentFolder,
    excludeAttachmentsFromSearch, setExcludeAttachmentsFromSearch,
    searchNoteDirForImages, setSearchNoteDirForImages,
    excalidrawLocation, setExcalidrawLocation,
    excalidrawFolderPath, setExcalidrawFolderPath,
    graphNodeLimit, setGraphNodeLimit,
  } = useStore(useShallow((s) => ({
    newNoteLocation: s.newNoteLocation, setNewNoteLocation: s.setNewNoteLocation,
    specificFolderPath: s.specificFolderPath, setSpecificFolderPath: s.setSpecificFolderPath,
    detectAllExtensions: s.detectAllExtensions, setDetectAllExtensions: s.setDetectAllExtensions,
    showHiddenFolders: s.showHiddenFolders, setShowHiddenFolders: s.setShowHiddenFolders,
    showHiddenFiles: s.showHiddenFiles, setShowHiddenFiles: s.setShowHiddenFiles,
    wikilinkFormat: s.wikilinkFormat, setWikilinkFormat: s.setWikilinkFormat,
    autoUpdateLinks: s.autoUpdateLinks, setAutoUpdateLinks: s.setAutoUpdateLinks,
    defaultAttachmentFolder: s.defaultAttachmentFolder, setDefaultAttachmentFolder: s.setDefaultAttachmentFolder,
    excludeAttachmentsFromSearch: s.excludeAttachmentsFromSearch, setExcludeAttachmentsFromSearch: s.setExcludeAttachmentsFromSearch,
    searchNoteDirForImages: s.searchNoteDirForImages, setSearchNoteDirForImages: s.setSearchNoteDirForImages,
    excalidrawLocation: s.excalidrawLocation, setExcalidrawLocation: s.setExcalidrawLocation,
    excalidrawFolderPath: s.excalidrawFolderPath, setExcalidrawFolderPath: s.setExcalidrawFolderPath,
    graphNodeLimit: s.graphNodeLimit, setGraphNodeLimit: s.setGraphNodeLimit,
  })));

  return (
    <div>
      <SectionHeader title="Files & Links" />

      <SettingRow label="Default location for new notes" description="Where newly created notes are placed">
        <Dropdown<NewNoteLocation>
          value={newNoteLocation}
          options={[
            { value: "vault-root", label: "Vault root" },
            { value: "same-folder", label: "Same folder as active" },
            { value: "specific-folder", label: "Specific folder" },
          ]}
          onChange={setNewNoteLocation}
          width={180}
        />
      </SettingRow>

      {newNoteLocation === "specific-folder" && (
        <SettingRow label="Specific folder path" description="Relative path within the vault">
          <TextInput
            value={specificFolderPath}
            onChange={setSpecificFolderPath}
            placeholder="e.g. inbox"
            width={180}
          />
        </SettingRow>
      )}

      <SettingRow label="Wikilink format" description="How internal links are formatted">
        <Dropdown<WikilinkFormat>
          value={wikilinkFormat}
          options={[
            { value: "wikilink", label: "[[Note Title]]" },
            { value: "wikilink-alias", label: "[[Note Title|Alias]]" },
          ]}
          onChange={setWikilinkFormat}
          width={180}
        />
      </SettingRow>

      <SettingRow label="Auto-update internal links" description="Update links when a note is renamed">
        <Toggle value={autoUpdateLinks} onChange={setAutoUpdateLinks} />
      </SettingRow>

      <SettingRow label="Default attachment folder" description="Folder for pasted/dropped files">
        <TextInput
          value={defaultAttachmentFolder}
          onChange={setDefaultAttachmentFolder}
          placeholder="e.g. attachments"
          width={180}
        />
      </SettingRow>
      <SettingRow label="Exclude attachments from search" description="Skip the attachment folder in vault-wide search for better performance">
        <Toggle value={excludeAttachmentsFromSearch} onChange={setExcludeAttachmentsFromSearch} />
      </SettingRow>

      <SettingRow label="Search note directory for images" description="When enabled, images are also resolved from the note's own folder and subfolders (covers common /images variations in cloned repos)">
        <Toggle value={searchNoteDirForImages} onChange={setSearchNoteDirForImages} />
      </SettingRow>

      <SettingRow label="Detect all file extensions" description="Show non-markdown files in the file explorer">
        <Toggle value={detectAllExtensions} onChange={setDetectAllExtensions} />
      </SettingRow>

      <SettingRow label="Show hidden folders" description="Show folders starting with a dot (e.g. .grimoire, .venv)">
        <Toggle value={showHiddenFolders} onChange={setShowHiddenFolders} />
      </SettingRow>

      <SettingRow label="Show hidden files" description="Show files starting with a dot (e.g. .env, .gitignore)">
        <Toggle value={showHiddenFiles} onChange={setShowHiddenFiles} />
      </SettingRow>

      <SectionHeader title="Excalidraw" />

      <SettingRow label="Default location for new drawings" description="Where newly created Excalidraw drawings are saved">
        <Dropdown<ExcalidrawLocation>
          value={excalidrawLocation}
          options={[
            { value: "vault-root", label: "Vault root" },
            { value: "same-folder", label: "Same folder as active" },
            { value: "specific-folder", label: "Specific folder" },
          ]}
          onChange={setExcalidrawLocation}
          width={180}
        />
      </SettingRow>

      {excalidrawLocation === "specific-folder" && (
        <SettingRow label="Excalidraw folder path" description="Relative path within the vault for drawings">
          <TextInput
            value={excalidrawFolderPath}
            onChange={setExcalidrawFolderPath}
            placeholder="e.g. drawings"
            width={180}
          />
        </SettingRow>
      )}

      <SectionHeader title="Graph View" />
      <SettingRow label="Max notes in graph" description="High values (5000+) require powerful hardware">
        <NumberInput
          value={graphNodeLimit}
          onChange={setGraphNodeLimit}
          min={100}
          max={10000}
          step={100}
          width={80}
        />
      </SettingRow>
    </div>
  );
}
