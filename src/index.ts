import { annotate, type ActionsIo } from "./actions-io";
import { run } from "./main";

const io: ActionsIo = { env: process.env, write: (line) => process.stdout.write(`${line}\n`) };

run({ io, fetch: globalThis.fetch, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    annotate(io, "error", `Animark action failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  },
);
