import mammoth from "mammoth";
import pdf from "pdf-parse";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_EXTRACTED_CHARS = 12000;

export { PROPOSAL_UPLOAD_ACCEPT } from "@/lib/proposal-upload-constants";

function normalizeExtractedText(text: string) {
  return text.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

type PdfTextItem = {
  str: string;
  transform: number[];
  width: number;
};

type PdfLine = {
  y: number;
  left: number;
  right: number;
  fontSize: number;
  text: string;
};

function groupPdfLines(items: PdfTextItem[]) {
  const lines: PdfLine[] = [];

  for (const item of items) {
    if (!item.str) {
      continue;
    }

    const [a, b, , d, x, y] = item.transform;
    const fontSize = Math.abs(d) || Math.hypot(a, b) || 1;
    const last = lines[lines.length - 1];

    if (last && Math.abs(last.y - y) < Math.max(2, fontSize * 0.3)) {
      const needsSpace =
        x - last.right > fontSize * 0.15 &&
        !last.text.endsWith(" ") &&
        !item.str.startsWith(" ");

      last.text += (needsSpace ? " " : "") + item.str;
      last.right = Math.max(last.right, x + item.width);
      last.fontSize = Math.max(last.fontSize, fontSize);
    } else {
      lines.push({ y, left: x, right: x + item.width, fontSize, text: item.str });
    }
  }

  return lines
    .map((line) => ({ ...line, text: line.text.replace(/\s+/g, " ").trim() }))
    .filter((line) => line.text);
}

// Paragraph spacing in a PDF is only a larger vertical gap between lines, never an empty line.
function isParagraphGap(gap: number, minGap: number, maxGap: number, fontSize: number) {
  if (maxGap - minGap < 2) {
    return gap > fontSize * 1.6;
  }

  return gap - minGap > Math.max(2, minGap * 0.15);
}

function isSoftWrap(prev: PdfLine, next: PdfLine, rightLimit: number) {
  const charWidth = (prev.right - prev.left) / Math.max(prev.text.length, 1);
  const firstWord = next.text.split(" ")[0] || "";
  const neededWidth = (firstWord.length + 1) * charWidth;

  return prev.right + neededWidth > rightLimit - charWidth * 0.5;
}

async function renderPdfPageWithParagraphs(pageData: {
  view: number[];
  getTextContent: (options: object) => Promise<{ items: PdfTextItem[] }>;
}) {
  const content = await pageData.getTextContent({
    normalizeWhitespace: false,
    disableCombineTextItems: false,
  });
  const lines = groupPdfLines(content.items);

  if (lines.length === 0) {
    return "";
  }

  const gaps = lines.slice(1).map((line, index) => lines[index].y - line.y);
  const positiveGaps = gaps.filter((gap) => gap > 0);
  const minGap = positiveGaps.length ? Math.min(...positiveGaps) : 0;
  const maxGap = positiveGaps.length ? Math.max(...positiveGaps) : 0;
  const minLeft = Math.min(...lines.map((line) => line.left));
  const maxRight = Math.max(...lines.map((line) => line.right));
  const pageWidth = pageData.view[2] - pageData.view[0];
  const rightLimit = Math.max(maxRight, pageWidth - minLeft);

  let text = lines[0].text;

  for (let index = 1; index < lines.length; index += 1) {
    const prev = lines[index - 1];
    const line = lines[index];
    const gap = gaps[index - 1];

    if (gap <= 0 || isParagraphGap(gap, minGap, maxGap, prev.fontSize)) {
      text += "\n\n";
    } else if (isSoftWrap(prev, line, rightLimit)) {
      text += " ";
    } else {
      text += "\n";
    }

    text += line.text;
  }

  return text;
}

function truncateText(text: string) {
  if (text.length <= MAX_EXTRACTED_CHARS) {
    return text;
  }

  return `${text.slice(0, MAX_EXTRACTED_CHARS).trim()}\n\n[...]`;
}

export async function extractProposalFileText(
  buffer: Buffer,
  mimeType: string,
  filename: string
) {
  if (buffer.byteLength > MAX_FILE_BYTES) {
    throw new Error("Fajl je prevelik. Maksimalna veličina je 5 MB.");
  }

  const lowerName = filename.toLowerCase();
  const isPdf = mimeType === "application/pdf" || lowerName.endsWith(".pdf");
  const isDocx =
    mimeType ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    lowerName.endsWith(".docx");

  if (!isPdf && !isDocx) {
    throw new Error("Podržani formati su PDF i DOCX.");
  }

  let extracted = "";

  if (isPdf) {
    const parsed = await pdf(buffer, {
      pagerender: renderPdfPageWithParagraphs,
    });
    extracted = parsed.text || "";
  } else {
    const parsed = await mammoth.extractRawText({ buffer });
    extracted = parsed.value || "";
  }

  const normalized = normalizeExtractedText(extracted);

  if (!normalized) {
    throw new Error("Iz fajla nije moguće izvući tekst.");
  }

  return truncateText(normalized);
}
