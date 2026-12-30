import { useEffect, useState, type FormEvent } from "react";

import { loadReceipts, saveBlob, verifyReceipt, type ListedReceipt, type Receipts as ReceiptsData, type Verification } from "../../api";
import { cx, whenText } from "../../shared/lib";
import { BlocksIcon, CheckIcon, Spinner, XIcon } from "../../shared/ui/Icons";

const message = (reason: unknown) => (reason instanceof Error ? reason.message : "That did not work.");
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const passed = (status: string) => /^pass/i.test(status);

/** Runs one check at a time and keeps its answer. */
function useVerify(token: string) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Verification | null>(null);
  const [error, setError] = useState("");
  const verify = async (read: () => Promise<unknown>, topicId: string, network: string) => {
    setBusy(true);
    setResult(null);
    setError("");
    try {
      setResult(await verifyReceipt(token, await read(), topicId, network));
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  };
  const clear = () => { setResult(null); setError(""); };
  return { busy, result, error, verify, clear };
}

function Answer({ result, error }: { result: Verification | null; error: string }) {
  if (error) return <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">{error}</p>;
  if (!result) return null;
  return (
    <div role="status" className={cx("mt-3 rounded-lg border p-3 text-sm", result.verified ? "border-emerald-500/40 bg-emerald-500/10" : "border-red-500/40 bg-red-500/10")}>
      <p className="font-semibold">{result.verified ? "Verified" : "Not verified"}</p>
      <ul className="mt-1 space-y-1">
        {result.checks.map((check) => (
          <li key={check.text} className="flex gap-2">
            {check.ok ? <CheckIcon size={16} className="mt-0.5 shrink-0" /> : <XIcon size={16} className="mt-0.5 shrink-0" />}
            <span className="min-w-0 break-words">{check.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Entry({ token, item, data }: { token: string; item: ListedReceipt; data: ReceiptsData }) {
  const { receipt, published } = item.file;
  const { busy, result, error, verify } = useVerify(token);
  const suites = receipt.tests?.suites ?? [];
  const facts = [
    count(receipt.approvals.length, "approval"),
    suites.length ? `${suites.filter((suite) => passed(suite.status)).length} of ${count(suites.length, "test suite")} passed` : "No test suites recorded",
    receipt.review ? `Review ${receipt.review.passed ? "passed" : "not passed"}` : "No review recorded",
    count(receipt.pullRequests.length, "pull request"),
  ];
  return (
    <li className="relative ps-10">
      <span className={cx("absolute start-0 top-4 z-10 grid size-7 place-items-center rounded-md border bg-surface", published ? "border-brand-600 text-brand-600" : "border-dashed border-line-strong text-faint")}><BlocksIcon size={15} /></span>
      <article className="card p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-semibold">{receipt.stories.map((story) => `${story.key} ${story.summary}`).join(", ")}</h3>
            <p className="text-sm text-muted">{whenText(receipt.createdAt)} · {facts.join(" · ")}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-secondary" onClick={() => saveBlob(new Blob([`${JSON.stringify(item.file, null, 2)}\n`], { type: "application/json" }), item.name)}>Download</button>
            {published && data.topicId ? <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void verify(async () => item.file, data.topicId, data.network)}>{busy ? <Spinner size={14} /> : null}Verify</button> : null}
          </div>
        </div>
        <p className="mt-3 break-all font-mono text-xs text-muted">{item.fingerprint}</p>
        <p className="mt-1 text-xs">
          {published ? (
            <a className="text-brand-600 underline" href={`https://hashscan.io/${encodeURIComponent(published.network)}/topic/${encodeURIComponent(published.topicId)}`} target="_blank" rel="noreferrer">Hedera {published.network}, topic {published.topicId}, message {published.sequenceNumber}</a>
          ) : (
            <span className="text-amber-700 dark:text-amber-400">Not published yet. Run <code className="font-mono">npm run receipt -- publish {item.key}</code></span>
          )}
        </p>
        <Answer result={result} error={error} />
      </article>
    </li>
  );
}

function VerifyFile({ token, network: own }: { token: string; network: string }) {
  const [file, setFile] = useState<File | null>(null);
  const [topic, setTopic] = useState("");
  const [network, setNetwork] = useState(own);
  const { busy, result, error, verify, clear } = useVerify(token);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!file) return;
    void verify(async () => {
      try {
        return JSON.parse(await file.text());
      } catch {
        throw new Error(`${file.name} is not a delivery receipt.`);
      }
    }, topic, network);
  };
  return (
    <form className="card p-4" onSubmit={submit}>
      <h2 className="font-semibold">Verify a receipt you were given</h2>
      <p className="text-sm text-muted">Get the topic from the company that issued it, not from the file. A changed receipt could name a topic of its own.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
        <label className="block"><span className="field-label">Receipt file</span><input type="file" accept=".json" required className="input" onChange={(event) => { setFile(event.target.files?.[0] ?? null); clear(); }} /></label>
        <label className="block"><span className="field-label">Issuer's topic</span><input className="input" required placeholder="0.0.12345" value={topic} onChange={(event) => { setTopic(event.target.value); clear(); }} /></label>
        <label className="block"><span className="field-label">Network</span><select className="input" value={network} onChange={(event) => { setNetwork(event.target.value); clear(); }}><option value="testnet">Testnet</option><option value="mainnet">Mainnet</option></select></label>
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <Spinner size={14} /> : null}Verify</button>
      </div>
      <Answer result={result} error={error} />
    </form>
  );
}

/** Delivery receipts: the ones issued here as a chain, newest first, and a check of any receipt against the public ledger. */
export function Receipts({ token }: { token: string }) {
  const [data, setData] = useState<ReceiptsData | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { loadReceipts(token).then(setData, (reason) => setError(message(reason))); }, [token]);

  if (error) return <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>;
  if (!data) return <div className="grid place-items-center p-10"><Spinner /></div>;
  return (
    <div className="space-y-5">
      <header>
        <h1 className="flex items-center gap-2 text-xl font-semibold"><BlocksIcon size={22} /> Blockchain receipts</h1>
        <p className="text-sm text-muted">When a run finishes, a fingerprint of its record goes to Hedera, a public ledger. Anyone given the record can then check that it was not changed since. The record itself stays private.</p>
        <p className="mt-2 text-sm">{data.enabled ? `On. New receipts go to Hedera ${data.network}, topic ${data.topicId}.` : "Off. Finished runs make no receipt until receipts are turned on in agent.yaml."}</p>
      </header>
      <VerifyFile token={token} network={data.network} />
      <section>
        <h2 className="mb-3 font-semibold">Issued here</h2>
        {data.receipts.length ? (
          <ol className="relative space-y-4 before:absolute before:inset-y-6 before:start-3.5 before:w-px before:bg-line-strong">
            {data.receipts.map((item) => <Entry key={`${item.key}/${item.name}`} token={token} item={item} data={data} />)}
          </ol>
        ) : <p className="text-sm text-muted">No receipts yet.</p>}
      </section>
    </div>
  );
}
