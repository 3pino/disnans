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
  readonly uploading: boolean;
  /** Saves the draft and puts the files that are not attached yet aside */
  save(): Promise<ComposerKeep>;
  /** Stops the uploads; their files stay, to be retried */
  interrupt(): void;
};

export type ComposerRestore = { draft: string | null; files: File[]; taken: () => void };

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

class EditHandoff {
  /** The edit that was open at the update; the editor of that message starts from it */
  restored = $state.raw<EditKeep | null>(null);
  private source: { id: string; body: () => string } | null = null;

  connect(id: string, body: () => string): () => void {
    const source = { id, body };
    this.source = source;
    return () => {
      if (this.source === source) this.source = null;
    };
  }

  /** The text of the edit of message `id` as it is now; null when nothing holds it */
  body(id: string): string | null {
    if (this.source?.id === id) return this.source.body();
    return this.restored?.id === id ? this.restored.body : null;
  }
}

export const editHandoff = new EditHandoff();
