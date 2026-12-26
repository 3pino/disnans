// What only a mounted component holds (the composer, an inline edit): the component connects itself here, so that it
// can be saved before an update and takes back what was restored (register.svelte.ts).

/** A file that was put aside (stash.ts) */
export type StashedFile = { id: string; name: string; type: string; lastModified: number };

export type ComposerKeep = {
  /** The draft, only when it could not be saved as usual */
  draft?: string;
  /** Files that are not attached yet */
  files?: StashedFile[];
};

export type ComposerSource = {
  /** An upload or a command is in progress */
  readonly busy: boolean;
  /** The files that are not attached yet, and which are written: changes with what `snapshot` returns */
  readonly files: string;
  /**
   * Saves the draft and puts the files that are not attached yet aside. Rejects when a file cannot be put aside: the
   * app must not quit then
   */
  save(): Promise<ComposerKeep>;
  /**
   * What `save` would return, for while the app is in the background: waits for no upload and stops none, and shows
   * nothing. Rejects when a file is not written yet
   */
  snapshot(): Promise<ComposerKeep>;
  /** Stops the uploads; their files stay, to be retried */
  interrupt(): void;
};

/** `copies` are where `files` are written (the composer drops each once attached or removed) */
export type ComposerRestore = { draft: string | null; files: File[]; copies: string[]; taken: () => void };

class ComposerHandoff {
  source = $state.raw<ComposerSource | null>(null);
  /** From before the update, for the composer to take once it can */
  restored = $state.raw<ComposerRestore | null>(null);

  connect(source: ComposerSource): () => void {
    this.source = source;
    return () => {
      if (this.source === source) this.source = null;
    };
  }
}

export const composerHandoff = new ComposerHandoff();

export type EditKeep = { id: string; body: string };

type EditSource = { id: string; body: () => string; typed: number };

class EditHandoff {
  /** The edit that was open at the update; the editor of that message starts from it */
  restored = $state.raw<EditKeep | null>(null);
  private sources = new Set<EditSource>();
  private order = 0;

  /**
   * An editor of message `id`. More than one can be open (the chat and a reply tree), each with its own text: `typed`
   * is to be called as one is typed in
   */
  connect(id: string, body: () => string): { typed: () => void; remove: () => void } {
    const source = { id, body, typed: 0 };
    this.sources.add(source);
    return {
      typed: () => (source.typed = ++this.order),
      remove: () => void this.sources.delete(source),
    };
  }

  /** The text of the edit of message `id`, from the editor typed in last; null when nothing holds it */
  body(id: string): string | null {
    let found: EditSource | undefined;
    for (const source of this.sources) {
      if (source.id === id && (!found || source.typed > found.typed)) found = source;
    }
    if (found) return found.body();
    return this.restored?.id === id ? this.restored.body : null;
  }
}

export const editHandoff = new EditHandoff();
