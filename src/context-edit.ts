/**
 * What `tms context title` and `tms context rename` do to a context, for callers that must not end
 * the process: nothing here prints or exits. Both take values that are already parsed, so a refusal
 * of the text never opens the store. Neither creates the store, and both forget the memberships of
 * sessions that have ended in one transaction with the change, as `usingStore` does.
 */
import { type Deps, refuse, usingStore } from "./context-session";
import type { RenameRefusal } from "./store/contexts";

/**
 * Sets the title of the context at `path`, or removes it for null. Throws `Refused` with
 * `no context "<path>"` when the context or the store is missing.
 */
export async function retitleContext(path: readonly string[], title: string | null, deps?: Deps): Promise<void> {
  const { setTitle } = await import("./store/contexts");
  const missing = `no context "${path.join(" / ")}"`;
  // Refused inside usingStore, so the ended members it dropped are kept too.
  const { result } = await usingStore(
    { create: false },
    (db) => {
      if (!setTitle(db, path, title, Date.now())) refuse(missing);
      return true;
    },
    deps,
  );
  // A missing store holds no contexts, and setting a title never creates it.
  if (!result) refuse(missing);
}

/**
 * Changes the context key of the context at `path`. Returns the store's refusal, or null. A missing
 * store is the refusal `missing`. A refusal leaves the store as it was, the membership of a session
 * that has ended included.
 */
export async function renameContextKey(
  path: readonly string[],
  contextKey: string,
  options: { replaceArchived?: boolean } = {},
  deps?: Deps,
): Promise<RenameRefusal | null> {
  const { renameContext } = await import("./store/contexts");
  try {
    const { result } = await usingStore(
      { create: false },
      (db) => {
        const refusal = renameContext(db, path, contextKey, Date.now(), options);
        // Thrown and not returned: leaving by a throw is what undoes the drop of the ended members.
        if (refusal) throw new StoreRefused(refusal);
        return true;
      },
      deps,
    );
    // A missing store holds no contexts, and renaming never creates it.
    return result ? null : { refused: "missing", message: `no context "${path.join(" / ")}"` };
  } catch (error) {
    if (error instanceof StoreRefused) return error.refusal;
    throw error;
  }
}

/** Carries the store's refusal out of `usingStore`. It never leaves this module. */
class StoreRefused extends Error {
  constructor(readonly refusal: RenameRefusal) {
    super(refusal.message);
  }
}
