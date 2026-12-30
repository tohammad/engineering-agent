// The address of each screen, and the screen an address names. No imports, so it can be tested on its own.

export type View = "home" | "epics" | "story" | "investigate" | "resolve" | "scenarios" | "form" | "review" | "schedule" | "logs" | "tasks" | "task" | "guide" | "usage" | "settings" | "qa" | "refine" | "adhoc" | "data" | "privacy" | "uiaudit" | "uiverify" | "design" | "roadmap" | "about" | "policies" | "labels" | "services" | "deploy" | "commands" | "traces" | "timesheet" | "kafka" | "testkits" | "receipts";

export function viewFromHash(hash: string): View {
  // #roadmap/PROJ-1 opens the Roadmap screen on that epic (the link in the epic's description).
  if (/^#roadmap\//.test(hash)) return "roadmap";
  // #task/PROJ-1 opens that task, so a task has an address of its own and back returns to it.
  if (/^#task\//.test(hash)) return "task";
  // #kafka/<cluster>/topic/<name> opens the Kafka page on that topic.
  if (/^#kafka(\/|$)/.test(hash)) return "kafka";
  // #testkits/<KEY> opens that kit.
  if (/^#testkits(\/|$)/.test(hash)) return "testkits";
  switch (hash) {
    case "#review":
      return "review";
    case "#schedule":
      return "schedule";
    case "#logs":
    case "#investigate":
      return "logs";
    case "#tasks":
    case "#progress":
      return "tasks";
    case "#form":
      return "form";
    case "#guide":
    case "#cli":
      return "guide";
    case "#testdata":
      return "scenarios";
    case "#epics":
      return "epics";
    case "#usage":
      return "usage";
    case "#settings":
      return "settings";
    case "#tests":
      return "qa";
    case "#refine":
      return "refine";
    case "#adhoc":
      return "adhoc";
    case "#data":
      return "data";
    case "#privacy":
      return "privacy";
    case "#uiaudit":
      return "uiaudit";
    case "#uiverify":
      return "uiverify";
    case "#design":
      return "design";
    case "#roadmap":
      return "roadmap";
    case "#about":
      return "about";
    case "#policies":
      return "policies";
    case "#labels":
      return "labels";
    case "#services":
      return "services";
    case "#deploy":
      return "deploy";
    case "#commands":
      return "commands";
    case "#traces":
      return "traces";
    case "#timesheet":
      return "timesheet";
    case "#receipts":
      return "receipts";
    default:
      return "home";
  }
}

/** The task a #task/<id> address names, or "". */
export function taskFromHash(hash: string) {
  const found = /^#task\/(.+)$/.exec(hash);
  try {
    return found ? decodeURIComponent(found[1]) : "";
  } catch {
    return "";
  }
}

/** The address of a screen. A task's address carries its id, so the address alone is enough to come back to it. */
export function hashForView(view: View, selected = "") {
  if (view === "task" && selected) return `#task/${encodeURIComponent(selected)}`;
  return view === "review" ? "#review" : view === "schedule" ? "#schedule" : view === "logs" ? "#logs" : view === "tasks" ? "#tasks" : view === "form" ? "#form" : view === "guide" ? "#guide" : view === "scenarios" ? "#testdata" : view === "epics" ? "#epics" : view === "usage" ? "#usage" : view === "settings" ? "#settings" : view === "qa" ? "#tests" : view === "refine" ? "#refine" : view === "adhoc" ? "#adhoc" : view === "data" ? "#data" : view === "privacy" ? "#privacy" : view === "uiaudit" ? "#uiaudit" : view === "uiverify" ? "#uiverify" : view === "design" ? "#design" : view === "roadmap" ? "#roadmap" : view === "about" ? "#about" : view === "policies" ? "#policies" : view === "labels" ? "#labels" : view === "services" ? "#services" : view === "deploy" ? "#deploy" : view === "commands" ? "#commands" : view === "traces" ? "#traces" : view === "timesheet" ? "#timesheet" : view === "kafka" ? "#kafka" : view === "testkits" ? "#testkits" : view === "receipts" ? "#receipts" : "";
}
