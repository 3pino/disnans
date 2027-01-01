// @ts-check
// How to make and check this plugin: run `disnans plugin guide`.
/// <reference path="./disnans.d.ts" />

const { Plugin } = disnans;

export default class extends Plugin {
  onload() {
    // In the command palette, and as /{id} in the composer
    this.addCommand({
      id: 'hello',
      name: '{id}',
      slash: '{id}',
      run: () => disnans.ui.toast(`こんにちは、${this.app.me.display_name} さん`),
    });
  }
}
