/**
 * parse.js
 * Reads every .docx in ./incoming/, converts to HTML via mammoth,
 * splits on ";" separators into individual cases, and writes queue.json.
 */

const mammoth = require('mammoth');
const { v4: uuidv4 } = require('uuid');
const fs   = require('fs');
const path = require('path');

const INCOMING_DIR = path.join(__dirname, 'incoming');
const OUTPUT_FILE  = path.join(__dirname, 'queue.json');
const MIN_CASE_LENGTH = 50; // characters of plain text; below this = skip

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Strip HTML tags, decode common entities, collapse whitespace. */
function stripHtml(html) {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/gi,  '&')
    .replace(/&lt;/gi,   '<')
    .replace(/&gt;/gi,   '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#x[\dA-Fa-f]+;/gi, ' ')
    .replace(/&#\d+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract all <p>…</p> blocks from an HTML string in document order.
 * Returns an array of objects: { html, textContent, start, end }
 *
 * We use a simple regex here — safe because mammoth never nests <p> inside <p>.
 */
function extractParagraphs(html) {
  const re = /<p[^>]*>[\s\S]*?<\/p>/gi;
  const paras = [];
  let m;
  while ((m = re.exec(html)) !== null) {
    paras.push({
      html:        m[0],
      textContent: stripHtml(m[0]),
      start:       m.index,
      end:         m.index + m[0].length,
    });
  }
  return paras;
}

/**
 * Return true if a text string looks like a Pakistani legal citation header.
 * Examples:
 *   "P L D 1971 Supreme Court 762"
 *   "1979 C L C 273"
 *   "2005 SCMR 441"
 *   "1983 PCrLJ 900"
 */
function isCitationHeader(text) {
  const t = text.trim();
  if (t.length === 0 || t.length > 200) return false;

  // Accept years 18xx–20xx. No trailing \b so compact forms like "1983CLC"
  // still match (digit→letter has no word boundary in regex).
  // Also handle OCR-split years like "193 3".
  const hasYear = /\b(18|19|20)\d{2}/.test(t) ||
                  /\b19\d\s+\d/.test(t);
  if (!hasYear) return false;

  // Known reporter abbreviations — spaced (P L D) or compact (PLD / 1983CLC)
  return (
    /P\.?\s*L\.?\s*D\.?/i.test(t)           ||  // PLD
    /C\.?\s*L\.?\s*C\.?/i.test(t)           ||  // CLC / 1983CLC317
    /S\.?\s*C\.?\s*M\.?\s*R\.?/i.test(t)    ||  // SCMR
    /P\.?\s*Cr\.?\s*L\.?\s*J\.?/i.test(t)   ||  // PCrLJ
    /M\.?\s*L\.?\s*D\.?/i.test(t)           ||  // MLD
    /Y\.?\s*L\.?\s*R\.?/i.test(t)           ||  // YLR
    /P\.?\s*T\.?\s*D\.?/i.test(t)           ||  // PTD
    /A\.?\s*I\.?\s*R\.?/i.test(t)           ||  // AIR (older)
    /\bKLR\b/i.test(t)                      ||  // KLR
    // Fallback: year then 2+ capital letters (handles compact forms)
    /\b(18|19|20)\d{2}\s*[A-Z]{2,}/.test(t)
  );
}

/**
 * Return true if a line is a standalone court/location bracket like:
 *   [Karachi]  [Lahore]  [Azad J & K]  [Baghdad-ul-jadid]  [SC(AJ&K)]
 *   (Lahore)   (Karachi]   — handle mixed/mismatched brackets from OCR
 *
 * These lines contain ONLY the bracket text, no trailing page numbers.
 */

function isLocationBracket(text) {
  const t = text.trim();
  // Must be short (location names are concise)
  if (t.length > 60) return false;
  // Allow [Text], (Text), [Text), (Text] — OCR often produces mismatched brackets.
  // \s? after the opening bracket handles " Azad J & K" (leading space OCR artifact).
  return /^[\[\(]\s?[A-Za-z][A-Za-z0-9\s\-\.&\(\)]*[\]\)]\s*$/.test(t);
}

/**
 * Split an HTML string into per-case chunks.
 * Cases are delimited by <p>;</p> (possibly with whitespace or simple inline
 * formatting such as <strong>;</strong>).
 */
function splitIntoCases(html) {
  // Match a <p> that contains only ";", optional whitespace, and optional
  // wrapping inline tags (<strong>, <em>, <span>, etc.)
  const separatorRe = /<p[^>]*>(?:\s|<\/?(?:strong|em|span|b|i|u)[^>]*>)*;(?:\s|<\/?(?:strong|em|span|b|i|u)[^>]*>)*<\/p>/gi;
  return html.split(separatorRe);
}

/**
 * Build the "detail2" variant of a case: the full HTML minus the citation
 * header line (and the location bracket that sometimes precedes it).
 */
function buildDetail2(html) {
  const paras = extractParagraphs(html);
  if (paras.length === 0) return html;

  const firstText = paras[0].textContent;
  let skipCount = 1; // always strip at least the first paragraph

  if (isLocationBracket(firstText)) {
    // [Location] comes BEFORE the citation — strip both
    if (paras.length > 1) skipCount = 2;
  } else {
    // Citation (or unknown header) is first.
    // Check if the immediately following paragraph is a location bracket
    // (pattern: "1983 C L C 576\n[Baghdad-ul-jadid]\nBefore..." )
    if (paras.length > 1 && isLocationBracket(paras[1].textContent)) {
      skipCount = 2;
    }
  }

  const cutAt = paras[skipCount - 1].end;
  return html.slice(cutAt).trim();
}

/**
 * Extract the human-readable "first line" of a case for the queue's firstLine
 * field (used as a preview / identifier in the popup).
 */
function getFirstLine(html) {
  const paras = extractParagraphs(html);
  for (const p of paras) {
    const t = p.textContent.trim();
    if (t.length > 0) return t;
  }
  return '(unknown)';
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  // Ensure incoming directory exists
  if (!fs.existsSync(INCOMING_DIR)) {
    fs.mkdirSync(INCOMING_DIR, { recursive: true });
  }

  const docxFiles = fs.readdirSync(INCOMING_DIR)
    .filter(f => f.toLowerCase().endsWith('.docx'))
    .sort();

  if (docxFiles.length === 0) {
    console.log('No .docx files found in ./incoming/');
    console.log('Drop your .docx files into the incoming/ folder and re-run.');
    process.exit(0);
  }

  console.log(`Reading ${docxFiles.length} docx file(s)...\n`);

  const queue = [];
  let totalCases = 0;

  for (const filename of docxFiles) {
    const filePath = path.join(INCOMING_DIR, filename);

    let result;
    try {
      // mammoth.convertToHtml preserves bold, italic, headings, paragraphs.
      // styleMap entries map Word styles to HTML — extend if your docs use
      // custom heading styles.
      result = await mammoth.convertToHtml({ path: filePath }, {
        styleMap: [
          "b => strong",
          "i => em",
          "u => u",
        ],
      });
    } catch (err) {
      console.error(`  ✗ ${filename} — conversion error: ${err.message}`);
      continue; // skip this file, keep going
    }

    if (result.messages && result.messages.length > 0) {
      // mammoth warnings (e.g. unknown styles) — print but don't abort
      const warnings = result.messages.filter(m => m.type === 'warning');
      if (warnings.length > 0) {
        console.warn(`  ⚠ ${filename} — ${warnings.length} mammoth warning(s)`);
      }
    }

    const rawHtml    = result.value;
    const rawCases   = splitIntoCases(rawHtml);
    let   fileCount  = 0;

    rawCases.forEach((caseHtml, idx) => {
      const plainText = stripHtml(caseHtml);

      // Skip effectively empty chunks
      if (plainText.length < MIN_CASE_LENGTH) return;

      const detail1   = caseHtml.trim();
      const detail2   = buildDetail2(detail1);
      const firstLine = getFirstLine(detail1);

      // Warn if we couldn't detect a citation header on the first line
      if (!isCitationHeader(firstLine) && !isLocationBracket(firstLine)) {
        console.warn(
          `  ⚠ ${filename} case ${idx + 1}: no citation header detected. ` +
          `First line: "${firstLine.slice(0, 80)}"`
        );
      }

      queue.push({
        id:         uuidv4(),
        sourceFile: filename,
        caseIndex:  idx + 1,
        firstLine,
        detail1,
        detail2,
        status:     'pending',
      });

      fileCount++;
      totalCases++;
    });

    console.log(`  ✓ ${filename} → ${fileCount} case(s)`);
  }

  // Write the queue
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(queue, null, 2), 'utf8');

  console.log(`\nTotal: ${totalCases} cases extracted → queue.json`);
  if (totalCases === 0) {
    console.log('(No cases were extracted — check that your docx files have content)');
  }
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
