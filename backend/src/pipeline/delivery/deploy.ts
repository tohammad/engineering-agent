import { Jenkins, sleep } from "../../connectors/jenkins/client.js";
import { Application, DeployEnvironment, DeployJob, DeploymentRecord } from "../../types.js";

export function resolveEnvironment(app: Pick<Application, "id" | "delivery">, id: string): DeployEnvironment {
  const found = app.delivery.deploy.environments.find((environment) => environment.id === id);
  if (found) return found;
  const known = app.delivery.deploy.environments.map((environment) => environment.id).join(", ") || "(none configured)";
  throw new Error(`Application ${app.id} has no deploy environment "${id}". Known: ${known}. Add it under delivery.deploy.environments in application.yaml.`);
}

/** A Jenkins build finished without success. Carries the build and its console log, so the failure can be diagnosed. */
export class BuildFailedError extends Error {
  constructor(
    message: string,
    readonly record: DeploymentRecord,
    readonly log: string
  ) {
    super(message);
    this.name = "BuildFailedError";
  }
}

export interface DeployContext {
  branch: string;
  key: string;
  environment: string;
  commit?: string;
}

/** {branch}, {key}, {env}, and {commit} in a parameter value. */
export function fill(template: string, context: DeployContext) {
  return template
    .replaceAll("{branch}", context.branch)
    .replaceAll("{key}", context.key)
    .replaceAll("{env}", context.environment)
    .replaceAll("{commit}", context.commit ?? "");
}

export function jobParameters(job: DeployJob, context: DeployContext) {
  const params: Record<string, string> = {};
  for (const [name, value] of Object.entries(job.params)) params[name] = fill(value, context);
  params[job.branchParam] = fill(job.branchValue, context);
  return params;
}

/** The jobs of an environment that this run needs: a job tied to a repository runs only when that repository changed. */
export function jobsFor(environment: DeployEnvironment, changedRepositories: string[]) {
  return environment.jobs.filter((job) => !job.repository || changedRepositories.includes(job.repository));
}

export interface DeployRun {
  environment: DeployEnvironment;
  context: DeployContext;
  changedRepositories: string[];
  jenkins: Jenkins;
  /** Builds from an earlier attempt of this run. A finished one is not repeated and a running one is followed. */
  previous: DeploymentRecord[];
  record: (deployment: DeploymentRecord) => void;
  log: (message: string) => void;
  pollMs?: number;
}

/** Checks the job accepts every parameter, so a wrong name fails before a build starts. */
export async function checkJob(jenkins: Jenkins, job: DeployJob, params: Record<string, string>) {
  const info = await jenkins.describeJob(job.job);
  if (!info.buildable) throw new Error(`Jenkins job ${info.name} is disabled.`);
  const names = info.parameters.map((parameter) => parameter.name);
  const missing = Object.keys(params).filter((name) => !names.includes(name));
  if (missing.length > 0) {
    throw new Error(
      `Jenkins job ${info.name} has no parameter ${missing.join(", ")}. Its parameters are: ${names.join(", ") || "(none)"}. Set branch_param or params for this job in application.yaml.`
    );
  }
  const branch = info.parameters.find((parameter) => parameter.name === job.branchParam);
  const value = params[job.branchParam];
  if (branch?.choices?.length && !branch.choices.includes(value)) {
    throw new Error(`Jenkins job ${info.name} accepts ${job.branchParam} from a fixed list that does not include ${value}.`);
  }
  return info;
}

/** Runs every job of the environment in order. Throws when a build does not succeed. */
export async function deploy(run: DeployRun): Promise<DeploymentRecord[]> {
  const { environment, context, jenkins, log } = run;
  const jobs = jobsFor(environment, run.changedRepositories);
  if (jobs.length === 0) {
    log(`No ${environment.label} job covers the changed repositories (${run.changedRepositories.join(", ") || "none"}). Nothing to deploy.`);
    return [];
  }
  const results: DeploymentRecord[] = [];
  for (const job of jobs) {
    const params = jobParameters(job, context);
    const earlier = [...run.previous].reverse().find((item) => item.environment === environment.id && item.job === job.job && item.branch === context.branch);
    if (earlier?.result === "SUCCESS") {
      log(`Deploy to ${environment.label}: ${job.job} already succeeded${earlier.url ? ` (${earlier.url})` : ""}.`);
      results.push(earlier);
      continue;
    }
    results.push(await runJob(run, job, params, earlier?.result === "RUNNING" ? earlier : undefined));
  }
  return results;
}

async function runJob(run: DeployRun, job: DeployJob, params: Record<string, string>, resumed?: DeploymentRecord): Promise<DeploymentRecord> {
  const { environment, context, jenkins, log } = run;
  const deadline = Date.now() + environment.timeoutMinutes * 60_000;
  let record: DeploymentRecord;

  if (resumed?.build) {
    log(`Deploy to ${environment.label}: following build #${resumed.build} of ${job.job}.`);
    record = resumed;
  } else {
    const info = await checkJob(jenkins, job, params);
    const shown = Object.entries(params).map(([name, value]) => `${name}=${value}`).join(", ");
    log(`Deploy to ${environment.label}: starting ${info.name}${shown ? ` (${shown})` : ""}.`);
    const queue = await jenkins.trigger(job.job, params);
    const started = await jenkins.waitForStart(queue, Math.min(10 * 60_000, Math.max(30_000, deadline - Date.now())));
    record = {
      environment: environment.id,
      job: job.job,
      repository: job.repository,
      branch: context.branch,
      build: started.number,
      url: started.url,
      result: "RUNNING",
      startedAt: new Date().toISOString(),
      commit: context.commit || undefined,
    };
    run.record(record);
    log(`Jenkins build #${started.number}: ${started.url}`);
  }

  const poll = run.pollMs ?? 10_000;
  let lastNote = Date.now();
  for (;;) {
    const build = await jenkins.getBuild(job.job, record.build!);
    if (!build.building && build.result) {
      record = { ...record, result: build.result, url: build.url, finishedAt: new Date().toISOString() };
      run.record(record);
      if (build.result !== "SUCCESS") {
        const full = (await jenkins.consoleTail(job.job, record.build!, 20_000).catch(() => "")).trim();
        throw new BuildFailedError(
          `Jenkins build #${record.build} for ${environment.label} finished ${build.result}: ${record.url}${full ? `\n--- last lines of the console ---\n${full.split("\n").slice(-25).join("\n")}` : ""}`,
          record,
          full
        );
      }
      log(`Deploy to ${environment.label} succeeded: ${record.url}`);
      return record;
    }
    if (Date.now() > deadline) {
      throw new Error(`Jenkins build #${record.build} for ${environment.label} is still running after ${environment.timeoutMinutes} minutes: ${record.url}. It keeps running in Jenkins. Resume this run to keep waiting.`);
    }
    if (Date.now() - lastNote > 60_000) {
      log(`Build #${record.build} is still running (${Math.round((Date.now() - Date.parse(record.startedAt)) / 60_000)} min).`);
      lastNote = Date.now();
    }
    await sleep(poll);
  }
}
