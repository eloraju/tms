import { version } from "../package.json";
import * as agentCommand from "./commands/agent";
import * as configCommand from "./commands/config";
import * as contextCommand from "./commands/context";
import { setConfigFlag } from "./config";
import * as metaCommand from "./commands/meta";
import * as nextCommand from "./commands/next";

const USAGE = `usage: tms [-C <path>] [command]
  -C, --configuration-path <path>
                              read the config from <path>; $TMS_CONFIG_PATH wins over it
  tms                         open the session picker
  tms --version               print the version
${nextCommand.usage}
${agentCommand.usage}
${metaCommand.usage}
${contextCommand.usage}
${configCommand.usage}`;

async function main(): Promise<void> {
  const { path, rest } = configCommand.takeConfigFlag(process.argv.slice(2));
  if (path) setConfigFlag(path);
  const [command, ...args] = rest;
  switch (command) {
    case undefined:
      // Loaded lazily so `agent status` from hooks doesn't pay for the renderer.
      return (await import("./tui")).runTui();
    case "next":
      return nextCommand.next();
    case "agent":
      if (await agentCommand.agent(args)) return;
      break;
    case "config":
      if (await configCommand.config(args)) return;
      break;
    case "meta":
      if (await metaCommand.meta(args)) return;
      break;
    case "context":
      if (await contextCommand.context(args)) return;
      break;
    case "--version":
    case "-v":
    case "version":
      return void console.log(version);
    case "help":
    case "-h":
    case "--help":
      return void console.log(USAGE);
  }
  console.error(USAGE);
  process.exit(2);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(`tms: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  },
);
