/** The parts of a run and of a review this page reads, so this module needs nothing else from the console. */
export interface TaskLike {
  status: string;
  run: { updatedAt: string; storyKeys: string[]; pullRequests: Array<{ url?: string }> };
}
export interface ReviewLike {
  status: string;
  createdAt: string;
  finishedAt?: string;
}

export interface Figures<T extends TaskLike> {
  /** Runs that stopped on a failure or wait for an approval, newest first: the things a person has to act on. */
  needYou: T[];
  running: T[];
  /** Finished, newest first. */
  finished: T[];
  today: { stories: number; pullRequests: number; reviews: number };
}

const when = (task: TaskLike) => Date.parse(task.run.updatedAt) || 0;
const startOfDay = (now: Date) => new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

/** What the home page shows, worked out from the runs and reviews already loaded. "Today" is the reader's own day. */
export function dashboardFigures<T extends TaskLike>(tasks: T[], reviews: ReviewLike[], now = new Date()): Figures<T> {
  const newest = (list: T[]) => [...list].sort((a, b) => when(b) - when(a));
  const midnight = startOfDay(now);
  const finished = newest(tasks.filter((task) => task.status === "completed"));
  const doneToday = finished.filter((task) => when(task) >= midnight);
  return {
    needYou: newest(tasks.filter((task) => task.status === "awaiting" || task.status === "stopped")),
    running: newest(tasks.filter((task) => task.status === "running" || task.status === "starting")),
    finished,
    today: {
      stories: doneToday.reduce((total, task) => total + Math.max(1, task.run.storyKeys.length), 0),
      pullRequests: doneToday.reduce((total, task) => total + task.run.pullRequests.filter((item) => item.url).length, 0),
      reviews: reviews.filter((item) => item.status === "done" && Date.parse(item.finishedAt ?? item.createdAt) >= midnight).length,
    },
  };
}
