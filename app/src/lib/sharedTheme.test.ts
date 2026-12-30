// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { PluginInfo } from './protocol/PluginInfo';

const client = { me: { id: 'me' } as { id: string } | null };
const prefs = { fromServer: false, customTheme: 'used' as string | null };
vi.mock('./stores/client.svelte', () => ({ client }));
vi.mock('./stores/prefs.svelte', () => ({ prefs }));
vi.mock('./api', () => ({ api: { pluginFile: async (id: string) => `${id}{}` } }));

const { sharedTheme, takeOverServerThemes } = await import('./sharedTheme');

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

describe('takeOverServerThemes', () => {
  it('takes the own themes and the one in use, once the server settings are read', async () => {
    const take = vi.spyOn(sharedTheme, 'importThemes').mockResolvedValue(true);
    await takeOverServerThemes(server);
    expect(take).not.toHaveBeenCalled();

    prefs.fromServer = true;
    await takeOverServerThemes(server);
    await takeOverServerThemes(server);
    expect(take).toHaveBeenCalledTimes(1);
    expect(take).toHaveBeenCalledWith(
      [
        { id: 'mine', name: 'name of mine', css: 'mine{}' },
        { id: 'used', name: 'name of used', css: 'used{}' },
      ],
      'used',
    );
  });
});
