# Extension Bookmarks & Discovery

Discover, bookmark, tag (in nested named lists), and annotate VS Code and Open VSX extensions—whether they are installed or not.

## Why a custom Discover & Detail Webview?

The official VS Code Extension API does not allow extensions to inject buttons, tags, or badges directly into the built-in Marketplace extension details page or the built-in Extensions search results. To work cleanly without unsupported workbench patching, this extension provides:

- **Extension Bookmarks sidebar** (dedicated Activity Bar icon):
  - **Discover & Search (`WebviewView`)**: search and browse directly in the sidebar; click an extension to open its full details and README in an editor tab.
  - **Tag Lists & Bookmarks (`TreeView`)**:
  - Nested named lists (seeded with `to-eval`, `git-helpers`, and `eval-bad`).
  - Create, nest (including slash-separated paths like `git-helpers/diff`), rename, move, delete, and drag-and-drop lists or extensions.
  - Virtual **Bookmarked** and **All Saved** views, showing both installed and uninstalled extensions with inline note previews.
- **Discover / Search & Detail (`WebviewPanel`)**:
  - Queries **VS Code Marketplace**, **Open VSX**, or **Both** (defaults to Open VSX in Cursor/VSCodium and Marketplace in VS Code via `extensionBookmarks.defaultRegistry`).
  - Also lets you browse **All Saved**, **Bookmarked**, **Installed**, or filter by any nested tag list.
  - Places **Bookmark**, **+ Tag**, removable nested tag chips, and **Note** controls directly next to the **Install / Uninstall** button in both search results and the detail page.
  - Includes a multi-line **Personal Notes** editor (`Ctrl+Enter` / `Cmd+Enter` to save) and README viewer.
- **Persistence & Sync**:
  - Stored in `globalState` and registered with VS Code Settings Sync.
  - **Export / Import JSON** commands for backups or sharing.

## Development

```bash
npm install
npm run compile
```

Open this folder in VS Code or Cursor and press **F5** to launch the Extension Development Host.

To package a `.vsix`:

```bash
npx @vscode/vsce package
```
