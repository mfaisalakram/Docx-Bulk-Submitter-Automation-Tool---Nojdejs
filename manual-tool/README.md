# Pak Law Case Splitter — Manual Tool

A self-contained HTML tool for reviewing and copying individual case content
from a `.docx` file without using the automated Chrome extension.

---

## What it does

1. Opens a `.docx` file in your browser (no server, no Node.js, no install)
2. Splits it into individual cases using the same rules as the parser
3. Displays each case as a card with two boxes:
   - **Detail 1** — the complete case HTML
   - **Detail 2** — the same HTML with the citation header removed  
     (e.g. "P L D 1971 Supreme Court 762")
4. Each box has a **Copy** button — click it, switch to the portal, paste

---

## How to use

1. **Open** `manual-tool/index.html` by double-clicking it (Chrome recommended)
2. Click **Choose .docx file** and pick any `.docx` from your batch
3. Wait a moment — a spinner shows while the file is being processed
4. Scroll through the case cards (50 per page)
5. For each case:
   - Click **📋 Copy Detail 1** → switch to the portal → `Ctrl+V` into Detail 1 field
   - Click **📋 Copy Detail 2** → paste into Detail 2 field
   - Click **Save** on the portal form
   - Come back and move to the next card
6. Cards turn **green** once both Detail 1 and Detail 2 have been copied
7. The header shows a running count: `✓ Copied: 47 cases (Detail 1: 47, Detail 2: 45)`

### Navigation

| Action | How |
|--------|-----|
| Next page | Click **Next »** or press **→** (right arrow) |
| Previous page | Click **« Prev** or press **←** (left arrow) |
| Jump to specific case | Enter case number in the "Go to case #" box |
| Reset all copied marks | Click **Reset copied marks** in the header |

---

## Why this exists alongside the auto-submitter extension

- For **small batches** where full automation isn't worth setting up
- When you want to **manually review** each case before submission
- As a **fallback** if the extension isn't working
- Useful for **quality checking** a batch before committing it

---

## Offline use

**First open** requires internet to load `mammoth.js` from the CDN  
(`cdnjs.cloudflare.com`). The browser caches it, so **subsequent opens work
offline** as long as the browser cache hasn't been cleared.

**To make it 100% always-offline:**
1. Download `mammoth.browser.min.js` from:  
   `https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.6.0/mammoth.browser.min.js`
2. Save it into the `manual-tool/` folder
3. Open `index.html`, find the `<script src="https://cdnjs...">` line,  
   and change it to `<script src="mammoth.browser.min.js">`

---

## Parsing rules (same as the automated parser)

- Cases are split on paragraphs containing only `;`
- **Detail 2** removes the citation header from the top of the case:
  - Removes lines like `P L D 1971 Supreme Court 762` or `1979 C L C 273`
  - If a `[Karachi]` / `[Lahore]` / `[Azad J & K]` bracket line appears
    **before** or **after** the citation, both are removed
- A ⚠ icon on a card means the parser couldn't identify the citation header;
  Detail 2 may be the same as Detail 1 — review it manually
