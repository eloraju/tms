/**
 * What `tms context move` does to a context, for callers that must not end the process: nothing
 * here prints or exits. What the command refuses with a message is thrown as `Refused`, and the
 * caller says it in its own way. Every other error propagates as it is, as it does from the command.
 */
import { type Deps, refuse, usingStore } from "./context-session";

/**
 * Moves the context at `path` under the context at `destination`, or to the top level for null.
 * Throws Refused, with the message to show, for every refusal of the store and for a missing store.
 * Both paths are taken as given: the caller checks them, as `parsePath` does for the command.
 */
export async function moveContextTo(
  path: readonly string[],
  destination: readonly string[] | null,
  deps?: Deps,
): Promise<void> {
  const { moveContext } = await import("./store/contexts");
  // Refused inside usingStore, so the ended members it dropped are kept too.
  const { result } = await usingStore(
    { create: false },
    (db) => {
      const refused = moveContext(db, path, destination, Date.now());
      if (refused) refuse(refused.message);
      return true;
    },
    deps,
  );
  // A missing store holds no contexts, and moving never creates it.
  if (!result) refuse(`no context "${path.join(" / ")}"`);
}
