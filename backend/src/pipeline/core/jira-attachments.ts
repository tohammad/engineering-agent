import fs from "node:fs";
import path from "node:path";
import { protectFile } from "../../platform/privacy/files.js";
import { Story } from "../../types.js";
import { maxAttachmentBytes, maxAttachments, safeFileName } from "./run-context.js";

/**
 * Downloads the files attached to a story, so a run reads them with the notes and uploads of the console. Files go under
 * <dir>/jira/<KEY>/ and one that is already there is not downloaded again. A file too large, or one that fails, is
 * left out and logged: the story still runs.
 */
export async function downloadStoryAttachments(
  tracker: { downloadAttachment?: (id: string) => Promise<Buffer> },
  story: Pick<Story, "key" | "attachments">,
  dir: string | undefined,
  log: (message: string) => void,
  /** What to do with a file that cannot be checked for personal data: hand it over and list it, or leave it out. */
  binary?: "warn" | "skip"
): Promise<string[]> {
  if (!dir || !tracker.downloadAttachment || !story.attachments?.length) return [];
  const folder = path.join(dir, "jira", story.key);
  const saved: string[] = [];
  for (const file of story.attachments.slice(0, maxAttachments)) {
    if (file.size > maxAttachmentBytes) {
      log(`${story.key}: attachment ${file.name} is larger than ${maxAttachmentBytes / 1024 / 1024} MB and was not read.`);
      continue;
    }
    const target = path.join(folder, `${file.id}-${safeFileName(file.name)}`);
    try {
      if (!fs.existsSync(target)) {
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(target, await tracker.downloadAttachment(file.id));
      }
      // Every file the agent will read is checked: text is rewritten with stand-ins (also one downloaded before this check existed), the rest is listed as not checked.
      const outcome = protectFile(target, story.key, binary);
      if (outcome === "removed") log(`${story.key}: attachment ${file.name} cannot be checked for personal data, so it was left out (privacy.binary_attachments is skip).`);
      else saved.push(target);
    } catch (error) {
      log(`${story.key}: could not download attachment ${file.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (saved.length) log(`${story.key}: ${saved.length} attached ${saved.length === 1 ? "file" : "files"} from the story will be read by the agent.`);
  return saved;
}
