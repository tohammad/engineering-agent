import zlib from "node:zlib";

/** The files Teams needs to install a bot: a manifest, and two icons (192 px colour, 32 px outline). */
export function teamsManifest(options: { appId: string; name: string; description: string; websiteUrl?: string }) {
  return {
    $schema: "https://developer.microsoft.com/en-us/json-schemas/teams/v1.17/MicrosoftTeams.schema.json",
    manifestVersion: "1.17",
    version: "1.0.0",
    id: options.appId,
    developer: { name: options.name, websiteUrl: options.websiteUrl || "https://example.com", privacyUrl: options.websiteUrl || "https://example.com", termsOfUseUrl: options.websiteUrl || "https://example.com" },
    name: { short: options.name.slice(0, 30), full: options.name.slice(0, 100) },
    description: { short: options.description.slice(0, 80), full: options.description.slice(0, 4000) },
    icons: { outline: "outline.png", color: "color.png" },
    accentColor: "#0F6E56",
    bots: [{ botId: options.appId, scopes: ["personal"], supportsFiles: false, isNotificationOnly: false, commandLists: [{ scopes: ["personal"], commands: [{ title: "status", description: "What needs me and what is running" }, { title: "usage", description: "Today's quota" }, { title: "help", description: "What I can do" }] }] }],
    permissions: ["identity", "messageTeamMembers"],
    validDomains: [],
  };
}

import { crc32 } from "../image/png.js";

/** A plain square PNG in one colour, with a lighter round dot in the middle for the outline icon style. */
export function solidPng(size: number, rgb: [number, number, number], dot?: [number, number, number]): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y += 1) {
    const row = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x += 1) {
      const inside = dot && (x - size / 2) ** 2 + (y - size / 2) ** 2 < (size * 0.28) ** 2;
      const colour = inside ? dot : rgb;
      row[1 + x * 3] = colour[0];
      row[2 + x * 3] = colour[1];
      row[3 + x * 3] = colour[2];
    }
    rows.push(row);
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

/** A zip with the files stored uncompressed, which is all Teams needs. */
export function zipFiles(files: Array<{ name: string; data: Buffer }>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const crc = crc32(file.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(file.data.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, file.data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(file.data.length, 20);
    entry.writeUInt32LE(file.data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += local.length + name.length + file.data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

export function teamsAppPackage(options: Parameters<typeof teamsManifest>[0]): Buffer {
  return zipFiles([
    { name: "manifest.json", data: Buffer.from(JSON.stringify(teamsManifest(options), null, 2)) },
    { name: "color.png", data: solidPng(192, [15, 110, 86], [255, 255, 255]) },
    { name: "outline.png", data: solidPng(32, [255, 255, 255], [15, 110, 86]) },
  ]);
}
