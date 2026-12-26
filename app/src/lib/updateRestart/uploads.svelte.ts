// Uploads that plugins run (the bundled file explorer): plugins cannot register work for an update themselves

class Uploads {
  private count = $state(0);

  get active(): boolean {
    return this.count > 0;
  }

  async track<T>(upload: () => Promise<T>): Promise<T> {
    this.count++;
    try {
      return await upload();
    } finally {
      this.count--;
    }
  }
}

export const pluginUploads = new Uploads();
