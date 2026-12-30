// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginInfo } from './protocol/PluginInfo';
import type { DevPlugin } from './plugins/host.svelte';

const client = { me: { id: 'me' } as { id: string } | null };
const prefs = { fromServer: false, customTheme: 'used' as string | null };
vi.mock('./stores/client.svelte', () => ({ client }));
vi.mock('./stores/prefs.svelte', () => ({ prefs }));
vi.mock('./api', () => ({ api: { pluginFile: async (id: string) => `${id}{}` } }));
const platform = { desktop: true };
vi.mock('./platform', () => ({ isDesktopWindowsOrLinuxTauri: () => platform.desktop }));

function theme(id: string, updatedBy: string, type: PluginInfo['type'] = 'theme'): PluginInfo {
  return {
    id,
    type,
    visibility: 'public',
    owner: null,
    name: `name of ${id}`,
    version: '1',
    description: '',
    author: '',
    min_api_version: 1,
    api_version: null,
    icon: null,
    has_icon: false,
    files: ['manifest.json', 'theme.css'],
    hash: id,
    updated_by: updatedBy,
    updated_at: 0,
  };
}

const server = [theme('mine', 'me'), theme('used', 'other'), theme('theirs', 'other'), theme('plugin', 'me', 'plugin')];

const inFolder: DevPlugin = {
  folder: 'used',
  stamp: '1',
  manifest: { id: 'used', name: 'in the folder', version: '1', description: '', author: '', minApiVersion: 1 },
  kind: 'theme',
  manifestText: '{}',
  main: null,
  styles: null,
  theme: 'folder{}',
  icon: null,
  error: null,
};

describe('takeOverThemes', () => {
  // 取り込みは起動のあいだに一度なので、試験ごとに読み直す
  beforeEach(() => {
    vi.resetModules();
    prefs.fromServer = false;
    platform.desktop = true;
  });

  async function load() {
    const { sharedTheme, takeOverThemes } = await import('./sharedTheme');
    return { take: vi.spyOn(sharedTheme, 'importThemes').mockResolvedValue(true), takeOverThemes };
  }

  it('takes the own themes and the one in use, once the server settings are read', async () => {
    const { take, takeOverThemes } = await load();
    await takeOverThemes(server, [], true);
    expect(take).not.toHaveBeenCalled();

    prefs.fromServer = true;
    await takeOverThemes(server, [], true);
    await takeOverThemes(server, [], true);
    expect(take).toHaveBeenCalledTimes(1);
    expect(take).toHaveBeenCalledWith(
      [
        { id: 'mine', name: 'name of mine', css: 'mine{}' },
        { id: 'used', name: 'name of used', css: 'used{}' },
      ],
      'used',
    );
  });

  it('takes nothing over on a phone, which cannot write the files', async () => {
    platform.desktop = false;
    const { take, takeOverThemes } = await load();
    prefs.fromServer = true;
    await takeOverThemes(server, [], true);
    expect(take).not.toHaveBeenCalled();
  });

  it('takes the one in use from the developing folder, once it is read', async () => {
    const { take, takeOverThemes } = await load();
    prefs.fromServer = true;
    await takeOverThemes(server, [], false);
    expect(take).not.toHaveBeenCalled();

    await takeOverThemes(server, [inFolder], true);
    expect(take).toHaveBeenCalledWith(
      [
        { id: 'used', name: 'in the folder', css: 'folder{}' },
        { id: 'mine', name: 'name of mine', css: 'mine{}' },
      ],
      'used',
    );
  });
});
