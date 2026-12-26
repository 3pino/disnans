// A plugin host whose plugins the test loads by hand
class PluginViews {
  private loaded = $state.raw<Record<string, string[]>>({});

  runtime(id: string): { views: Map<string, unknown> } | null {
    const views = this.loaded[id];
    return views ? { views: new Map(views.map((v) => [v, null])) } : null;
  }

  load(id: string, views: string[]): void {
    this.loaded = { ...this.loaded, [id]: views };
  }

  reset(): void {
    this.loaded = {};
  }
}

export const pluginViews = new PluginViews();
