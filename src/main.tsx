import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ToastProvider } from "@/components/ui/Toast";
import ErrorBoundary from "@/components/ui/ErrorBoundary";
import { useStore } from "@/store";
import { loadGlobalConfig, saveGlobalConfig } from "@/lib/globalConfig";
import "./index.css";

// One name per global config file, used for BOTH load and save. Loads used
// "AI_CONFIG"/"APPEARANCE"/"HOTKEYS" while saves wrote "ai-config.json" etc.,
// so these files were written but never read back (P1-8).
const AI_CONFIG_KEY = "ai-config";
const APPEARANCE_KEY = "appearance";
const HOTKEYS_KEY = "hotkeys";

type StoreState = ReturnType<typeof useStore.getState>;
const aiConfig = loadGlobalConfig<{
  inlineAI?: StoreState['inlineAI'];
  agentAI?: StoreState['agentAI'];
  embedAI?: StoreState['embedAI'];
  aiToolSummarize?: StoreState['aiToolSummarize'];
  aiToolExpand?: StoreState['aiToolExpand'];
  aiToolRewrite?: StoreState['aiToolRewrite'];
  aiToolTags?: StoreState['aiToolTags'];
  aiPromptPresets?: StoreState['aiPromptPresets'];
}>(AI_CONFIG_KEY, {});

if (aiConfig.inlineAI !== undefined) useStore.setState({ inlineAI: aiConfig.inlineAI });
if (aiConfig.agentAI !== undefined) useStore.setState({ agentAI: aiConfig.agentAI });
if (aiConfig.embedAI !== undefined) useStore.setState({ embedAI: aiConfig.embedAI });
if (aiConfig.aiToolSummarize !== undefined) useStore.setState({ aiToolSummarize: aiConfig.aiToolSummarize });
if (aiConfig.aiToolExpand !== undefined) useStore.setState({ aiToolExpand: aiConfig.aiToolExpand });
if (aiConfig.aiToolRewrite !== undefined) useStore.setState({ aiToolRewrite: aiConfig.aiToolRewrite });
if (aiConfig.aiToolTags !== undefined) useStore.setState({ aiToolTags: aiConfig.aiToolTags });
if (aiConfig.aiPromptPresets !== undefined) useStore.setState({ aiPromptPresets: aiConfig.aiPromptPresets });

const appearance = loadGlobalConfig<{
  theme?: string;
  accentColor?: string;
  fontFamily?: string;
  interfaceFontSize?: number;
  compactMode?: boolean;
}>(APPEARANCE_KEY, {});

if (appearance.theme !== undefined) useStore.setState({ theme: appearance.theme });
if (appearance.accentColor !== undefined) useStore.setState({ accentColor: appearance.accentColor });
if (appearance.fontFamily !== undefined) useStore.setState({ fontFamily: appearance.fontFamily });
if (appearance.interfaceFontSize !== undefined) useStore.setState({ interfaceFontSize: appearance.interfaceFontSize });
if (appearance.compactMode !== undefined) useStore.setState({ compactMode: appearance.compactMode });

const hotkeys = loadGlobalConfig<Array<{ id: string; binding: string }>>(HOTKEYS_KEY, []);
if (hotkeys.length > 0) {
  const hotkeyMap = new Map(hotkeys.map(h => [h.id, h.binding]));
  useStore.setState({
    hotkeys: useStore.getState().hotkeys.map(h => ({
      ...h,
      binding: hotkeyMap.get(h.id) || h.defaultBinding,
    })),
  });
}

// E2E test hook: expose the store ONLY when launched with a ?vault= query param
// (the GRIMOIRE_VAULT harness signal). Never present in normal use, so this has
// no effect on shipped builds opened by users.
if (new URLSearchParams(window.location.search).get("vault")) {
  (window as unknown as { __grimoireStore?: typeof useStore }).__grimoireStore = useStore;
}

let lastSavedState: string = "";

useStore.subscribe((state) => {
  const currentState = JSON.stringify({
    hotkeys: state.hotkeys,
    theme: state.theme,
    accentColor: state.accentColor,
    fontFamily: state.fontFamily,
    interfaceFontSize: state.interfaceFontSize,
    compactMode: state.compactMode,
    aiToolSummarize: state.aiToolSummarize,
    aiToolExpand: state.aiToolExpand,
    aiToolRewrite: state.aiToolRewrite,
    aiToolTags: state.aiToolTags,
    aiPromptPresets: state.aiPromptPresets,
    inlineAI: state.inlineAI,
    agentAI: state.agentAI,
    embedAI: state.embedAI,
  });
  
  if (currentState !== lastSavedState) {
    lastSavedState = currentState;
    saveGlobalConfig(HOTKEYS_KEY, state.hotkeys);
    saveGlobalConfig(APPEARANCE_KEY, {
      theme: state.theme, accentColor: state.accentColor, fontFamily: state.fontFamily,
      interfaceFontSize: state.interfaceFontSize, compactMode: state.compactMode,
    });
    saveGlobalConfig(AI_CONFIG_KEY, {
      inlineAI: state.inlineAI, agentAI: state.agentAI, embedAI: state.embedAI,
      aiToolSummarize: state.aiToolSummarize, aiToolExpand: state.aiToolExpand,
      aiToolRewrite: state.aiToolRewrite, aiToolTags: state.aiToolTags,
      aiPromptPresets: state.aiPromptPresets,
    });
  }
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <ToastProvider>
        <App />
      </ToastProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
