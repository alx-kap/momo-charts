# momo desktop: what changed

Newest first. Changes are added under **Unreleased** as they land. A release renames that
section to its version, and the section becomes the release's notes on GitHub.

Changes to momo itself (charts, lists, keys) reach the app from its server without a new
version; this file is for the app around it.

## 0.1.7 · 2026-12-21

### What's new
- With momo running **On this computer**, this version brings its newest charts: smoother panning
  and zooming, an overview of every industry, and the **Panels workspace (beta)**, where you
  dock, tab and float your lists, screeners and stock details. Turn it on from the round button
  at the top left.

### Changed
- The tab menu and link panel match momo's new glass menus.
- The connect page and menus use momo's silver accent and neutral near-black grays instead of blue-tinted ones.

### Fixed
- Tighter checks on what a page may do: permissions go only to the server's exact origin, a
  tab can open only the server and momo's own pages, and only momo's connect page can change
  the server or start local mode.
- The bundled server starts on Windows (time zone data included; no Unix-only import).

## 0.1.6 · 2026-11-03

### Fixed
- Clicking off a window while its tab menu or link panel is open no longer makes a Mac's window flicker for a few seconds.
- Detaching a tab opens it fresh in the new window (same chart, colour and title) instead of moving the live page, which made a Mac's window flicker for a few seconds once the tab was linked.

## 0.1.5 · 2026-11-03

### What's new
- The tab menu, its switches and the setup pages share momo's new corner radii, shadows and type sizes, so the app and the charts read as one.

### Fixed
- A tab detached into its own window now shows in that window's tab strip (it was missing, so it couldn't be renamed or linked).

## 0.1.4 · 2026-11-02

### What's new
- momo can run on your computer: on first launch choose **On this computer**, and the app runs
  momo itself, with nothing else to install. **Connect to a server** works as before. Switch any
  time with momo → Server….
- A step-by-step guide to connecting your Schwab account: making a free Schwab developer app,
  what to fill in, where its keys go, then signing in. Each step is ticked as you finish it.
- Split view syncs like linked tabs: Symbol, Interval, Time, Date range and Crosshair between
  its two charts.

## 0.1.3 · 2026-11-02

### What's new
- Tab syncing on the tab itself: click the slot at a tab's left edge to pick a colour, and
  tabs of one colour follow each other's symbol and, with their switches on, interval,
  scrolling and dates in view. A linked tab shows its colour in the slot and along its top
  edge. (Before this version, momo's chain button does the linking.)
- Right-click a tab for its menu: Duplicate tab (⌘U), Reload tab, Pin tab, Detach tab (into
  its own window), Customize tab title, Close, Close other tabs, Close tabs to the right.
- Tabs are named by their chart: symbol and timeframe, such as "NVDA 1D".
- Pinned tabs and custom titles come back with the rest of your tabs.
- Running from source (`npm run dev` in `desktop/`) pulls the latest code first, keeps its own
  tabs and settings so it opens beside an installed momo, and marks its tab strip "dev".

## 0.1.2 · 2026-11-02

### Fixed
- Chart keys are TradingView's again: ⌥T trend line, ⌥W add to watchlist and so on. On a Mac,
  ⌘T, ⌘W, ⌘N and ⌘1–9 are tabs and windows.
- The window buttons on a Mac sit centred on the tabs.

## 0.1.1 · 2026-11-02

Tried ⌘ for chart keys on a Mac; 0.1.2 went back to ⌥.

## 0.1.0 · 2026-11-02

### What's new
- momo in native tabs drawn in the title bar: switch, drag to reorder, middle-click to close,
  ⌘T / ⌘W / ⇧⌘T / ⌘1–9 / ⌃Tab (Ctrl on Windows), and ⌘N for another window.
- Windows and tabs come back where they were, each tab on its own chart.
- A connect page for the first launch, and a calm page that reconnects by itself when the
  server stops answering.
- Native menus: Settings (⌘,), Keyboard Shortcuts, Check for Updates.
- An "Update available" pill when a new version is out.
