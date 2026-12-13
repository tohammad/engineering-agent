import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { excelSerial, type BuiltTimesheet } from "./build.js";

export interface TimesheetWorkbookInput extends BuiltTimesheet {}

/**
 * Sheet XML using the October template's style indexes.
 * Title is Verdana 12 bold on gray. Body is Verdana 8. Dates use d-mmm-yyyy (1-Oct-2026).
 * Weekend rows are gray. Hours use the template's general number format, so 8 stays 8.
 */
export function timesheetSheetXml(sheet: TimesheetWorkbookInput): string {
  const leaveRow = 11 + sheet.days.length;
  const rows = [
    styledRow(5, [text("B", 5, 3, "Monthly Time Sheet"), blank("C", 5, 4), blank("D", 5, 4), blank("E", 5, 5)]),
    styledRow(6, [blank("B", 6, 6), blank("C", 6, 7), blank("D", 6, 7), blank("E", 6, 8)]),
    styledRow(7, [blank("B", 7, 9), blank("C", 7, 10), blank("D", 7, 11), blank("E", 7, 10)]),
    styledRow(8, [text("B", 8, 9, "Name of the Consultant"), blank("C", 8, 10), text("D", 8, 11, sheet.consultant), blank("E", 8, 10)]),
    styledRow(9, [text("B", 9, 9, "Month"), blank("C", 9, 10), text("D", 9, 12, sheet.monthLabel), blank("E", 9, 10)]),
    styledRow(10, [text("B", 10, 13, "Date"), text("C", 10, 13, "Day"), text("D", 10, 13, "Hours worked"), text("E", 10, 13, "Activity")]),
    ...sheet.days.map((day, index) => dayRow(11 + index, day.date, day.weekday, day.hours, day.activity, day.weekday === "Saturday" || day.weekday === "Sunday")),
    styledRow(leaveRow, [blank("B", leaveRow, 25), text("C", leaveRow, 26, "No. of days Leave taken"), blank("D", leaveRow, 10), number("E", leaveRow, 27, String(sheet.leaveDays))]),
  ];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetFormatPr defaultColWidth="12.63" defaultRowHeight="15" customHeight="1"/>
  <cols>
    <col min="1" max="1" width="4.5" customWidth="1"/>
    <col min="2" max="3" width="15.5" customWidth="1"/>
    <col min="4" max="4" width="20.13" customWidth="1"/>
    <col min="5" max="5" width="94.5" customWidth="1"/>
  </cols>
  <sheetData>${rows.join("")}</sheetData>
  <mergeCells count="8">
    <mergeCell ref="B5:E6"/>
    <mergeCell ref="B7:C7"/>
    <mergeCell ref="D7:E7"/>
    <mergeCell ref="B8:C8"/>
    <mergeCell ref="D8:E8"/>
    <mergeCell ref="B9:C9"/>
    <mergeCell ref="D9:E9"/>
    <mergeCell ref="C${leaveRow}:D${leaveRow}"/>
  </mergeCells>
</worksheet>`;
}

function dayRow(line: number, date: string, weekday: string, hours: number | null, activity: string, weekend: boolean) {
  const dayStyle = weekend ? 18 : 15;
  const hoursStyle = weekend ? (hours === null ? 18 : 24) : 16;
  const activityStyle = weekend ? (activity ? 24 : 18) : 17;
  return styledRow(line, [
    number("B", line, 14, String(excelSerial(date))),
    text("C", line, dayStyle, weekday),
    hours === null ? blank("D", line, hoursStyle) : number("D", line, hoursStyle, String(hours)),
    activity ? text("E", line, activityStyle, activity) : blank("E", line, activityStyle),
  ]);
}

function styledRow(index: number, cells: string[]) {
  return `<row r="${index}" ht="16.5" customHeight="1">${cells.join("")}</row>`;
}

function blank(column: string, rowIndex: number, style: number) {
  return `<c r="${column}${rowIndex}" s="${style}"/>`;
}

function text(column: string, rowIndex: number, style: number, value: string) {
  return `<c r="${column}${rowIndex}" s="${style}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`;
}

function number(column: string, rowIndex: number, style: number, value: string) {
  return `<c r="${column}${rowIndex}" s="${style}"><v>${value}</v></c>`;
}

function escapeXml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const templateDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "template");

/** A workbook matching the October timesheet, as xlsx bytes. Styles and theme are copied from that file. */
export function timesheetWorkbook(sheet: TimesheetWorkbookInput): Buffer {
  const sheetXml = timesheetSheetXml(sheet);
  return zipStore([
    { name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
</Types>` },
    { name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>` },
    { name: "xl/workbook.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="${escapeXml(sheet.sheetName)}" sheetId="1" r:id="rId3"/></sheets>
</workbook>` },
    { name: "xl/_rels/workbook.xml.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>` },
    { name: "xl/styles.xml", data: fs.readFileSync(path.join(templateDir, "styles.xml"), "utf8") },
    { name: "xl/theme/theme1.xml", data: fs.readFileSync(path.join(templateDir, "theme1.xml"), "utf8") },
    { name: "xl/worksheets/sheet1.xml", data: sheetXml },
  ]);
}

function zipStore(files: Array<{ name: string; data: string }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const data = Buffer.from(file.data);
    const crc = crc32(data);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    locals.push(local, data);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(data: Buffer) {
  let crc = 0xffffffff;
  for (const byte of data) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
