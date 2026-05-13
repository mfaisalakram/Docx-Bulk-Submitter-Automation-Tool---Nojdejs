# Pak Law Auto-Submitter

Automates bulk submission of Pakistani legal case judgments to a web portal.

---

## System Overview

```
.docx files  →  [parser/parse.js]  →  queue.json  →  [Chrome Extension]  →  Portal
```

1. **Parser** (Node.js): reads `.docx` files, splits individual cases, outputs `queue.json`
2. **Extension** (Chrome): loads `queue.json`, fills the form for each case, submits one by one

---

## Part 1 — Parser

### Install

```bash
cd parser
npm install
```

### Run

```bash
node parse.js
```

1. Drop your `.docx` files into `parser/incoming/`
2. Run the command above
3. `parser/queue.json` is created — load it into the extension

### What it does

- Converts each `.docx` to HTML (preserving bold, italic, paragraphs) using **mammoth**
- Splits cases on lines containing only `;`
- For each case:
  - `detail1` — full HTML
  - `detail2` — full HTML minus the citation header line (e.g. `P L D 1971 Supreme Court 762`)  
    If a `[Karachi]` / `[Lahore]` bracket precedes the citation, both lines are removed
- Outputs a `queue.json` array; each item:

```json
{
  "id": "uuid-v4",
  "sourceFile": "1971_PLD_FILE.docx",
  "caseIndex": 1,
  "firstLine": "P L D 1971 Supreme Court 762",
  "detail1": "<p>...full HTML...</p>",
  "detail2": "<p>...HTML without first line...</p>",
  "status": "pending"
}
```

---

## Part 2 — Chrome Extension

### Install

1. Open Chrome and go to `chrome://extensions`
2. Enable **Developer mode** (toggle, top-right)
3. Click **Load unpacked**
4. Select the `extension/` folder

The **Pak Law Auto-Submitter** icon appears in your toolbar.

> **Icons**: Run `node create-icons.js` inside `extension/` once if icons are
> missing (requires Node.js). Replace the generated PNGs with your own artwork any time.

### How to use — end to end

1. **Parse your files**
   ```bash
   cd parser && npm install && node parse.js
   ```
   Verify the summary output and check `queue.json`.

2. **Log in** to the portal's case creation page in a Chrome tab.

3. **Open the extension popup** (click the toolbar icon).

4. **Load queue.json**: click "Load queue.json" and pick the file produced by the parser.
   The stats row shows the total case count.

5. **Switch to the portal tab** (the Create page must be the active tab).

6. **Click Start** in the popup.
   - The extension fills the two HTML detail fields automatically
   - Submits the form
   - Waits for the redirect to the list page
   - Navigates back to the Create page
   - Repeats for every pending case

7. **Monitor progress** — the popup polls every 500 ms and shows:
   - Queue / Done / Failed / Now (case N/total)
   - Elapsed time and estimated time remaining

8. **Pause / Resume** — safe between any two submissions.

9. **Failed cases** — click "View Failed" to open a list of cases that timed out
   or had validation errors, with individual or bulk Retry buttons.

10. **Reset** — clears the queue from storage (requires confirmation).

---

## Delay Setting

Default: **1500 ms** between submissions. Adjust in the popup's "Delay (ms)" field.
Lower values are faster but may trigger rate-limiting. 1000–2000 ms is safe.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|-------------|-----|
| "Load queue.json" shows an error | Wrong file or malformed JSON | Re-run `node parse.js`; check for errors in output |
| Start button stays disabled | No pending cases, or wrong tab active | Check queue count; switch to the portal tab before clicking Start |
| "Session expired" warning appears | Portal login timed out | Log in again at the portal, then click Resume |
| Cases keep failing with "timeout" | Portal is slow or network issue | Increase the Delay setting; check portal response time |
| Cases fail with "validation" | A required field the extension doesn't fill is empty | Inspect the Create page manually; fill any required field and retry via "View Failed → Retry" |
| Cases fail with "fields-not-found" | Portal page structure changed | Verify the detail field IDs still exist on the Create page |
| Extension icon missing / grey | Icons not generated | Run `node create-icons.js` inside `extension/`, then reload the extension |
| `node parse.js` exits with 0 cases | `incoming/` folder empty or wrong path | Check that `.docx` files are directly inside `parser/incoming/` |
| Mammoth warnings about unknown styles | Custom Word styles in your files | Safe to ignore — content is still extracted |

---

## File Structure

```
paklaw-automator/
├── README.md
├── parser/
│   ├── package.json
│   ├── parse.js
│   └── incoming/          ← drop .docx files here
│       └── (queue.json written here after running parse.js)
└── extension/
    ├── manifest.json
    ├── background.js      ← service worker: orchestrates the loop
    ├── content.js         ← injected into portal: fills form, signals results
    ├── popup.html/js/css  ← toolbar popup UI
    ├── failed.html        ← failed-cases viewer (opens in a new tab)
    ├── create-icons.js    ← run once to generate placeholder icons
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

---

## Technical Notes

**Why two detail fields?**  
`detail1` is the raw case HTML. `detail2` removes the citation header (e.g.
`P L D 1971 Supreme Court 762`) because the portal stores that information in
separate structured fields; the body text should begin with the bench/judges line.

**WYSIWYG editors**  
The portal uses a jQuery-based WYSIWYG editor. The content script writes to the
underlying hidden `<textarea>` and to the editor's `<iframe>` directly, so the
value is captured correctly on form submit.

**Service worker lifetime**  
Chrome may terminate the MV3 service worker when idle. All state lives in
`chrome.storage.local` (not JS variables) so the worker can resume cleanly
after being restarted by any incoming event.
