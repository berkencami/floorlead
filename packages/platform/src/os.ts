export type Os = 'windows' | 'macos' | 'linux';

export function currentOs(platform: NodeJS.Platform = process.platform): Os {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'macos';
  return 'linux';
}
