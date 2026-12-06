import React, { useSyncExternalStore } from "react";
import {
  PanelLeft, FileText, Search, Star, GitFork, CalendarDays,
  Sparkles, Bot, Columns, Settings, Sun, Moon, Shuffle, EyeOff, Eye, Home,
} from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { getRibbonIcons, subscribeRibbonIcons } from "@/lib/plugins";
import { sanitizeHtml } from "@/lib/sanitize";

interface LeftRibbonProps {
  onOpenSettings: () => void;
  onRandomNote: () => void;
}

export default function LeftRibbon({ onOpenSettings, onRandomNote }: LeftRibbonProps) {
  // Re-render when a plugin registers an icon after first paint.
  const ribbonIcons = useSyncExternalStore(subscribeRibbonIcons, getRibbonIcons);
  const {
    sidebarCollapsed, setSidebarCollapsed,
    setGraphViewOpen, setKanbanViewOpen,
    rightSidebarTab, setRightSidebarTab,
    theme, setTheme,
    searchQuery, setSearchQuery,
    privacyGlassesEnabled, setPrivacyGlassesEnabled,
    setActiveTab,
    activeTabId,
  } = useStore(useShallow((s) => ({
    sidebarCollapsed: s.sidebarCollapsed, setSidebarCollapsed: s.setSidebarCollapsed,
    setGraphViewOpen: s.setGraphViewOpen, setKanbanViewOpen: s.setKanbanViewOpen,
    rightSidebarTab: s.rightSidebarTab, setRightSidebarTab: s.setRightSidebarTab,
    theme: s.theme, setTheme: s.setTheme,
    searchQuery: s.searchQuery, setSearchQuery: s.setSearchQuery,
    privacyGlassesEnabled: s.privacyGlassesEnabled, setPrivacyGlassesEnabled: s.setPrivacyGlassesEnabled,
    setActiveTab: s.setActiveTab,
    activeTabId: s.activeTabId,
  })));

  const items: {
    icon: React.ReactNode;
    label: string;
    onClick: () => void;
    active?: boolean;
  }[] = [
    {
      icon: <Home size={18} />,
      label: "Home dashboard",
      onClick: () => setActiveTab(null),
      active: activeTabId === null,
    },
    {
      icon: <PanelLeft size={18} />,
      label: "Toggle sidebar",
      onClick: () => setSidebarCollapsed(!sidebarCollapsed),
      active: !sidebarCollapsed,
    },
    {
      icon: <FileText size={18} />,
      label: "File explorer",
      onClick: () => {
        setSidebarCollapsed(false);
        useStore.getState().setSidebarView("folders");
      },
    },
    {
      icon: <Search size={18} />,
      label: "Search",
      onClick: () => {
        setSidebarCollapsed(false);
        setSearchQuery(searchQuery || "");
        window.dispatchEvent(new CustomEvent("grimoire:focus-sidebar-search"));
      },
    },
    {
      icon: <Star size={18} />,
      label: "Bookmarks",
      onClick: () => {
        setSidebarCollapsed(false);
        useStore.getState().setSidebarView("starred");
      },
    },
    {
      icon: <GitFork size={18} />,
      label: "Graph view",
      onClick: () => setGraphViewOpen(true),
    },
    {
      icon: <CalendarDays size={18} />,
      label: "Calendar",
      onClick: () => setRightSidebarTab(rightSidebarTab === "calendar" ? null : "calendar"),
      active: rightSidebarTab === "calendar",
    },
    {
      icon: <Sparkles size={18} />,
      label: "Smart connections",
      onClick: () => setRightSidebarTab(rightSidebarTab === "connections" ? null : "connections"),
      active: rightSidebarTab === "connections",
    },
    {
      icon: <Bot size={18} />,
      label: "AI assistant",
      onClick: () => setRightSidebarTab(rightSidebarTab === "ai" ? null : "ai"),
      active: rightSidebarTab === "ai",
    },
    {
      icon: <Columns size={18} />,
      label: "Kanban",
      onClick: () => setKanbanViewOpen(true),
    },
    {
      icon: privacyGlassesEnabled ? <EyeOff size={18} /> : <Eye size={18} />,
      label: privacyGlassesEnabled ? "Disable privacy glasses" : "Enable privacy glasses",
      onClick: () => setPrivacyGlassesEnabled(!privacyGlassesEnabled),
      active: privacyGlassesEnabled,
    },
  ];

  const bottomItems: {
    icon: React.ReactNode;
    label: string;
    onClick: () => void;
  }[] = [
    {
      icon: <Shuffle size={18} />,
      label: "Random note",
      onClick: onRandomNote,
    },
    {
      icon: (theme === "catppuccin-latte" || theme === "gruvbox-light" || theme === "solarized-light") ? <Moon size={18} /> : <Sun size={18} />,
      label: (theme === "catppuccin-latte" || theme === "gruvbox-light" || theme === "solarized-light") ? "Dark mode" : "Light mode",
      onClick: () => setTheme(
        (theme === "catppuccin-latte" || theme === "gruvbox-light" || theme === "solarized-light")
          ? "catppuccin-mocha"
          : "catppuccin-latte"
      ),
    },
    {
      icon: <Settings size={18} />,
      label: "Settings",
      onClick: onOpenSettings,
    },
  ];

  return (
    <div style={ribbonStyle} className="grimoire-left-ribbon">
      <div style={topSection}>
        {items.map((item, i) => (
          <button
            key={i}
            className="left-ribbon-btn"
            style={{
              ...iconBtnStyle,
              color: item.active ? "var(--lavender)" : "var(--subtle)",
            }}
            title={item.label}
            onClick={item.onClick}
          >
            {item.icon}
          </button>
        ))}

        {/* Plugin ribbon icons */}
        {ribbonIcons.map((icon) => (
          <button
            key={icon.id}
            className="left-ribbon-btn"
            style={iconBtnStyle}
            title={icon.tooltip}
            onClick={icon.handler}
          >
            <span dangerouslySetInnerHTML={{ __html: sanitizeHtml(icon.icon) }} style={{ display: "flex", fontSize: 18 }} />
          </button>
        ))}
      </div>
      <div style={bottomSection}>
        {bottomItems.map((item, i) => (
          <button
            key={i}
            className="left-ribbon-btn"
            style={iconBtnStyle}
            title={item.label}
            onClick={item.onClick}
          >
            {item.icon}
          </button>
        ))}
      </div>
    </div>
  );
}

const ribbonStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  width: 40,
  minWidth: 40,
  flexShrink: 0,
  background: "var(--crust)",
  borderRight: "1px solid var(--overlay)",
  height: "100%",
  paddingTop: 8,
  paddingBottom: 8,
};

const topSection: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 2,
  flex: 1,
};

const bottomSection: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 2,
};

const iconBtnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 32,
  height: 32,
  borderRadius: 6,
  color: "var(--subtle)",
  cursor: "pointer",
  transition: "background 0.15s, color 0.15s",
  border: "none",
  background: "none",
  padding: 0,
};
