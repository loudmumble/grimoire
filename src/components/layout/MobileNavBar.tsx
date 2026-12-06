/**
 * Bottom navigation bar for mobile — replaces LeftRibbon.
 * 5 primary actions: Home, Notes, Search, Graph, Settings.
 */

import React from "react";
import { Home, FileText, Search, GitFork, Settings } from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";

interface MobileNavBarProps {
  onOpenSettings: () => void;
  onOpenDrawer: () => void;
  onOpenSearch: () => void;
}

export default function MobileNavBar({ onOpenSettings, onOpenDrawer, onOpenSearch }: MobileNavBarProps) {
  const {
    activeTabId, setActiveTab,
    setGraphViewOpen,
  } = useStore(useShallow((s) => ({
    activeTabId: s.activeTabId,
    setActiveTab: s.setActiveTab,
    setGraphViewOpen: s.setGraphViewOpen,
  })));

  const items = [
    {
      icon: <Home size={22} />,
      label: "Home",
      active: activeTabId === null,
      onClick: () => setActiveTab(null),
    },
    {
      icon: <FileText size={22} />,
      label: "Notes",
      active: false,
      onClick: onOpenDrawer,
    },
    {
      icon: <Search size={22} />,
      label: "Search",
      active: false,
      onClick: onOpenSearch,
    },
    {
      icon: <GitFork size={22} />,
      label: "Graph",
      active: false,
      onClick: () => setGraphViewOpen(true),
    },
    {
      icon: <Settings size={22} />,
      label: "Settings",
      active: false,
      onClick: onOpenSettings,
    },
  ];

  return (
    <nav style={navStyle}>
      {items.map((item) => (
        <button
          key={item.label}
          style={{
            ...btnStyle,
            color: item.active ? "var(--lavender)" : "var(--subtle)",
          }}
          onClick={item.onClick}
        >
          {item.icon}
          <span style={labelStyle}>{item.label}</span>
        </button>
      ))}
    </nav>
  );
}

const navStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-around",
  height: 56,
  minHeight: 56,
  background: "var(--crust)",
  borderTop: "1px solid var(--overlay)",
  paddingBottom: "env(safe-area-inset-bottom, 0px)",
  flexShrink: 0,
  zIndex: 100,
};

const btnStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 2,
  flex: 1,
  height: "100%",
  border: "none",
  background: "none",
  cursor: "pointer",
  padding: 0,
  minWidth: 0,
  WebkitTapHighlightColor: "transparent",
};

const labelStyle: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 500,
  lineHeight: 1,
};
