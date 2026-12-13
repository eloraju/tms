#!/usr/bin/env bun
// Read the chain: print an issue together with its parents, from the top
// of the chain down (saga, arc, chapter, scene), so a session gets the intention
// and the plan in one read.
//
// Usage:
//   chain.ts <issue> [--comments] [--brief]
//                                   the chain; --comments adds the target
//                                   issue's comments; --brief prints the
//                                   saga and the arc as their heading line
//                                   only. For a scene, the chapter's
//                                   questions its Approach rests on follow.
//   chain.ts adrs                   one line per ADR issue (open = proposed,
//                                   closed = accepted)
//   chain.ts requests <issue>       change requests that block or blocked
//                                   the issue
//
// Runs gh against the current repository. The functions are exported and
// take the gh runner as an argument, so other scripts can read the chain as
// data and the tests pass a fake one.

import type { Gh } from "../../skills/tms-harness/shared.ts";
import { isOurs, unmark } from "../../skills/tms-harness/comments/mark.ts";

export type { Gh };

export type Ref = { number: number; state: string; title: string };
export type Issue = {
  number: number;
  title: string;
  body: string;
  state: string;
  stateReason?: string;
  labels: { name: string }[];
  parent: Ref | null;
  blockedBy: { nodes: Ref[] };
  blocking: { nodes: Ref[] };
  subIssues: { nodes: Ref[] };
  comments?: { author: { login: string }; createdAt: string; body: string }[];
};

/** Where the main part writes: one call per line, as console.log does. */
export type Output = { out: (line: string) => void; err: (line: string) => void };

const USAGE = "usage: chain.ts <issue> [--comments] [--brief] | adrs | requests <issue>";

async function view(gh: Gh, number: number, withComments = false): Promise<Issue> {
  const fields =
    "number,title,body,state,stateReason,labels,parent,blockedBy,blocking,subIssues" +
    (withComments ? ",comments" : "");
  const out = await gh(["issue", "view", String(number), "--json", fields]);
  if (out.exitCode !== 0) throw new Error(`cannot read #${number}: ${out.stderr.trim()}`);
  return JSON.parse(out.stdout) as Issue;
}

/** "saga" | "arc" | "chapter" | "scene" | "adr" | "change-request" | "unlabelled" */
export function kind(issue: Issue): string {
  const names = issue.labels.map((l) => l.name);
  return (
    ["saga", "arc", "chapter", "scene", "adr", "change-request"].find((k) => names.includes(k)) ??
    "unlabelled"
  );
}

/** The issue and its parents, top down: saga, arc, chapter, scene. */
export async function chainOf(
  gh: Gh,
  issue: number,
  options: { comments?: boolean } = {},
): Promise<Issue[]> {
  const chain: Issue[] = [];
  let current = await view(gh, issue, options.comments ?? false);
  chain.unshift(current);
  while (current.parent) {
    if (chain.length > 5) throw new Error("parent chain is deeper than expected; stopping");
    current = await view(gh, current.parent.number);
    chain.unshift(current);
  }
  return chain;
}

/**
 * The heading line of an issue in the chain: its kind first, then its other
 * labels in the order GitHub gives them, then its state.
 * `# #12 [scene, ready-for-development; open] Title`
 */
export function heading(issue: Issue): string {
  const level = kind(issue);
  const others = issue.labels.map((l) => l.name).filter((name) => name !== level);
  const labels = level === "unlabelled" && others.length > 0 ? others : [level, ...others];
  return `# #${issue.number} [${labels.join(", ")}; ${issue.state.toLowerCase()}] ${issue.title}`;
}

/** The levels above a chapter, which a brief chain prints as a heading only. */
const ABOVE_CHAPTER = ["saga", "arc"];

/**
 * The numbers of the questions a scene's Approach names: every "Q" followed
 * by a number ("Rests on Q2.", "Q3 and Q6"), each once, in the order named.
 * A fenced code block neither ends the section nor names a question.
 */
export function questionsNamed(body: string): number[] {
  const numbers: number[] = [];
  let inApproach = false;
  let inFence = false;
  for (const line of body.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^#{1,2}\s/.test(line)) {
      inApproach = /^##\s+Approach\s*$/.test(line.trim());
      continue;
    }
    if (inApproach) numbers.push(...[...line.matchAll(/\bQ(\d+)\b/g)].map((m) => Number(m[1])));
  }
  return [...new Set(numbers)];
}

/**
 * The chapter's question comments a scene rests on: for each number, the
 * comment a harness session posted whose first line is `### Q<n>:`, without
 * its mark, or null when there is none.
 */
export async function questionsOf(
  gh: Gh,
  chapter: number,
  numbers: number[],
): Promise<{ number: number; body: string | null }[]> {
  const comments = (await view(gh, chapter, true)).comments ?? [];
  return numbers.map((number) => {
    const found = comments.find(
      (c) => isOurs(c.body) && c.body.trimStart().split("\n")[0]!.startsWith(`### Q${number}:`),
    );
    return { number, body: found ? unmark(found.body).trim() : null };
  });
}

function refLine(ref: Ref): string {
  return `- #${ref.number} [${ref.state.toLowerCase()}] ${ref.title}`;
}

async function printAdrs(gh: Gh, print: (line: string) => void): Promise<void> {
  const out = await gh([
    "issue", "list", "--label", "adr", "--state", "all", "--limit", "200",
    "--json", "number,title,state",
  ]);
  if (out.exitCode !== 0) throw new Error(out.stderr.trim());
  const adrs = JSON.parse(out.stdout) as Ref[];
  if (adrs.length === 0) print("No ADR issues.");
  for (const adr of adrs.sort((a, b) => a.number - b.number)) {
    const status = adr.state === "OPEN" ? "proposed" : "accepted";
    print(`#${adr.number} [${status}] ${adr.title}`);
  }
}

async function printRequests(gh: Gh, number: number, print: (line: string) => void): Promise<void> {
  const issue = await view(gh, number);
  const found: Issue[] = [];
  for (const ref of issue.blockedBy.nodes) {
    const blocker = await view(gh, ref.number, true);
    if (kind(blocker) === "change-request") found.push(blocker);
  }
  if (found.length === 0) print(`No change requests against #${number}.`);
  for (const request of found) {
    const outcome =
      request.state === "OPEN"
        ? "open"
        : request.stateReason === "NOT_PLANNED"
          ? "rejected"
          : "accepted";
    print(`# #${request.number} [change-request, ${outcome}] ${request.title}\n`);
    print(request.body.trim() + "\n");
    for (const c of request.comments ?? []) {
      print(`> ${c.author.login}, ${c.createdAt}:\n${c.body.trim()}\n`);
    }
  }
}

async function printChain(
  gh: Gh,
  target: number,
  options: { comments: boolean; brief: boolean },
  print: (line: string) => void,
): Promise<void> {
  const chain = await chainOf(gh, target, { comments: options.comments });
  const last = chain[chain.length - 1]!;
  for (const issue of chain) {
    print(heading(issue) + "\n");
    if (options.brief && issue !== last && ABOVE_CHAPTER.includes(kind(issue))) continue;
    print((issue.body || "(empty body)").trim() + "\n");
  }

  const numbers = kind(last) === "scene" && last.parent ? questionsNamed(last.body ?? "") : [];
  if (numbers.length > 0) {
    print("## Questions this scene rests on\n");
    for (const question of await questionsOf(gh, last.parent!.number, numbers)) {
      print((question.body ?? `Q${question.number}: not found on #${last.parent!.number}`) + "\n");
    }
  }

  if (last.blockedBy.nodes.length > 0) {
    print(`## Blocked by\n\n${last.blockedBy.nodes.map(refLine).join("\n")}\n`);
  }
  if (last.blocking.nodes.length > 0) {
    print(`## Blocking\n\n${last.blocking.nodes.map(refLine).join("\n")}\n`);
  }
  if (last.subIssues.nodes.length > 0) {
    print(`## Sub-issues\n\n${last.subIssues.nodes.map(refLine).join("\n")}\n`);
  }
  if (options.comments && last.comments && last.comments.length > 0) {
    print(`## Comments on #${last.number}\n`);
    for (const c of last.comments) {
      print(`> ${c.author.login}, ${c.createdAt}:\n${c.body.trim()}\n`);
    }
  }
}

async function run(gh: Gh, args: string[], print: (line: string) => void): Promise<void> {
  const flags = args.filter((a) => a.startsWith("--"));
  const [first] = args.filter((a) => !a.startsWith("--"));
  if (!first) throw new Error(USAGE);

  if (first === "adrs") return printAdrs(gh, print);

  if (first === "requests") {
    const number = Number(args[1]);
    if (!Number.isInteger(number)) throw new Error("requests needs an issue number");
    return printRequests(gh, number, print);
  }

  const target = Number(first);
  if (!Number.isInteger(target)) throw new Error(`"${first}" is not an issue number`);
  return printChain(
    gh,
    target,
    { comments: flags.includes("--comments"), brief: flags.includes("--brief") },
    print,
  );
}

/** The script's main part: runs the command in `args` and returns the exit code. */
export async function main(gh: Gh, args: string[], output: Output): Promise<number> {
  try {
    await run(gh, args, output.out);
    return 0;
  } catch (error) {
    output.err(`chain: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const realGh: Gh = async (args) => {
  const out = await Bun.$`gh ${args}`.quiet().nothrow();
  return { exitCode: out.exitCode, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
};

if (import.meta.main) {
  process.exit(
    await main(realGh, process.argv.slice(2), {
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    }),
  );
}
