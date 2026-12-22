/** Whether `disnans dev` is on. The app (Rust) holds the truth; this only mirrors it. */
class DevCli {
  enabled = $state(false);
}

export const devCli = new DevCli();
