/**
 * What `tms context move` does to a context, for callers that must not end the process: nothing
 * here prints or exits. What the command refuses with a message is thrown as `Refused`, and the
 * caller says it in its own way. Every other error propagates as it is, as it does from the command.
 */
import { type Deps, Refused, usingStore } from "./context-session";
import type { MoveRefusal } from "./store/contexts";

/**
 * A move that was refused. The message is the command's whole text, and `refused` says which
 * refusal it was, for a caller that words one of them in its own way.
 */
export class MoveRefused extends Refused {
  constructor(
    message: string,
    readonly refused: MoveRefusal["refused"],
  ) {
    super(message);
  }
}

/**
 * Moves the context at `path` under the context at `destination`, or to the top level for null.
 * With `replaceArchived`, an archived context in the way is cleared first, as `moveContext` says.
 * Throws MoveRefused, with the message to show, for every refusal of the store and for a missing
 * store. Both paths are taken as given: the caller checks them, as `parsePath` does for the command.
 */
export async function moveContextTo(
  path: readonly string[],
  destination: readonly string[] | null,
  options: { replaceArchived: boolean },
  deps?: Deps,
): Promise<void> {
  const { moveContext } = await import("./store/contexts");
  // Refused inside usingStore, so the ended members it dropped are kept too.
  const { result } = await usingStore(
    { create: false },
    (db) => {
      const refused = moveContext(db, path, destination, Date.now(), options);
      if (refused) throw new MoveRefused(refused.message, refused.refused);
      return true;
    },
    deps,
  );
  // A missing store holds no contexts, and moving never creates it.
  if (!result) throw new MoveRefused(`no context "${path.join(" / ")}"`, "missing");
}
