# Session Dispatcher for Claude Code

A panel inside VS Code for the `session-dispatcher` Claude Code plugin. It does nothing without that plugin.

1. Install the plugin at user scope and run `/plugin configure session-dispatcher@session-dispatcher` (see the repository README).
2. Run **Session Dispatcher: Open**, or press **Dispatcher** in the status bar.

The panel starts a headless Claude Code session that serves the page, and ends it when you close the panel.
Opening it sends no model request and starts no dispatcher.
