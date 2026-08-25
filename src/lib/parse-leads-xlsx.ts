import ExcelJS from "exceljs";
import { LEAD_UPLOAD_ACCEPT } from "@/lib/lead-upload-constants";
import { normalizeLead, type Lead } from "@/lib/leads";

export { LEAD_UPLOAD_ACCEPT };

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_LEAD_ROWS = 2000;

const REQUIRED_HEADERS = {
  name: "ime firme",
  owner: "ime vlasnika",
  email: "email vlasnika",
} as const;

type HeaderKey = keyof typeof REQUIRED_HEADERS;

function normalizeHeader(value: string) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function cellText(value: ExcelJS.CellValue): string {
  if (value == null || value === "") {
    return "";
  }

  if (typeof value === "string" || typeof value === "number") {
    return String(value).trim();
  }

  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text || "").join("").trim();
    }

    if ("text" in value && value.text != null) {
      return String(value.text).trim();
    }

    if ("result" in value) {
      return cellText(value.result);
    }

    if ("hyperlink" in value && value.hyperlink) {
      return String(value.hyperlink).replace(/^mailto:/i, "").trim();
    }
  }

  return "";
}

function isXlsxFile(mimeType: string, filename: string) {
  const lowerName = filename.toLowerCase();
  return (
    lowerName.endsWith(".xlsx") ||
    mimeType ===
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
}

export async function parseLeadsXlsx(
  buffer: Buffer,
  mimeType: string,
  filename: string
) {
  if (buffer.byteLength > MAX_FILE_BYTES) {
    throw new Error("Fajl je prevelik. Maksimalna veličina je 5 MB.");
  }

  if (!isXlsxFile(mimeType, filename)) {
    throw new Error("Podržan je samo .xlsx format.");
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);

  const worksheet = workbook.worksheets[0];

  if (!worksheet) {
    throw new Error("Excel fajl nema sheet.");
  }

  const headerRow = worksheet.getRow(1);
  const columns: Partial<Record<HeaderKey, number>> = {};

  headerRow.eachCell((cell, colNumber) => {
    const header = normalizeHeader(cellText(cell.value));

    (Object.keys(REQUIRED_HEADERS) as HeaderKey[]).forEach((key) => {
      if (header === REQUIRED_HEADERS[key]) {
        columns[key] = colNumber;
      }
    });
  });

  const missing = (Object.keys(REQUIRED_HEADERS) as HeaderKey[]).filter(
    (key) => !columns[key]
  );

  if (missing.length > 0) {
    throw new Error(
      "Prvi red mora da ima kolone: rb, ime firme, ime vlasnika, email vlasnika."
    );
  }

  const seenEmails = new Set<string>();
  const leads: Lead[] = [];
  let skippedDuplicates = 0;
  let dataRows = 0;

  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) {
      return;
    }

    const name = cellText(row.getCell(columns.name as number).value);
    const owner = cellText(row.getCell(columns.owner as number).value);
    const email = cellText(row.getCell(columns.email as number).value);

    if (!name && !owner && !email) {
      return;
    }

    dataRows += 1;

    if (dataRows > MAX_LEAD_ROWS) {
      throw new Error(`Maksimalan broj redova je ${MAX_LEAD_ROWS}.`);
    }

    const emailKey = email.toLowerCase();

    if (emailKey) {
      if (seenEmails.has(emailKey)) {
        skippedDuplicates += 1;
        return;
      }

      seenEmails.add(emailKey);
    }

    leads.push(
      normalizeLead({
        uploaded: true,
        name,
        originalName: name,
        owner,
        email,
        address: "",
        googleMapsUrl: "",
        placeId: "",
      })
    );
  });

  if (leads.length === 0) {
    throw new Error("Excel nema leadove za unos.");
  }

  return {
    leads,
    skippedDuplicates,
    filename: filename.split(/[/\\]/).pop() || filename,
  };
}
